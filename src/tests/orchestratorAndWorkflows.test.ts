import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AiInferenceClient } from '../clients/aiFoundryClient.js';
import type {
  AdvisorRecommendationRecord,
  ArmControlClient,
  CostQueryResult,
  OrphanResourceRecord,
  SecurityFindingRecord,
} from '../clients/azureArmClient.js';
import type {
  BlobArtifactSummary,
  StorageWorkspaceClient,
} from '../clients/blobWorkspaceClient.js';
import { FileBackedStateStore } from '../clients/storageStateStore.js';
import { loadConfig } from '../config/env.js';
import { CampaignOrchestrator } from '../control/orchestrator.js';
import { createDashboardServer } from '../dashboard/server.js';
import { DailyReportDispatcher } from '../reporting/dailyReporter.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';

class InMemoryBlobWorkspace implements StorageWorkspaceClient {
  public readonly blobs = new Map<
    string,
    {
      content: Buffer;
      contentType: string;
      lastModified: Date;
      accessTier: 'Hot' | 'Cool' | 'Archive';
      metadata: Record<string, string>;
    }
  >();

  private key(container: string, name: string): string {
    return `${container}::${name}`;
  }

  public seed(
    container: string,
    name: string,
    text: string,
    ageDays: number,
    metadata: Record<string, string> = {},
  ): void {
    const content = Buffer.from(text, 'utf8');
    const lastModified = new Date(Date.parse('2026-12-12T12:00:00Z') - ageDays * 86_400_000);
    this.blobs.set(this.key(container, name), {
      content,
      contentType: 'text/plain',
      lastModified,
      accessTier: 'Hot',
      metadata: { ...metadata },
    });
  }

  public async ensureContainer(): Promise<void> {}

  public async listBlobs(containerName: string): Promise<BlobArtifactSummary[]> {
    const out: BlobArtifactSummary[] = [];
    const prefix = `${containerName}::`;
    for (const [k, v] of this.blobs.entries()) {
      if (!k.startsWith(prefix)) continue;
      const name = k.slice(prefix.length);
      out.push({
        containerName,
        name,
        contentLength: v.content.byteLength,
        contentType: v.contentType,
        lastModified: v.lastModified,
        accessTier: v.accessTier,
        contentMd5Hex: crypto.createHash('md5').update(v.content).digest('hex'),
        metadata: { ...v.metadata },
      });
    }
    return out;
  }

  public async readBlobText(
    containerName: string,
    blobName: string,
    maxBytes = 65536,
  ): Promise<string> {
    const buf = await this.readBlobBuffer(containerName, blobName, maxBytes);
    return buf.toString('utf8');
  }

  public async readBlobBuffer(
    containerName: string,
    blobName: string,
    maxBytes = 1024 * 1024,
  ): Promise<Buffer> {
    const entry = this.blobs.get(this.key(containerName, blobName));
    if (!entry) return Buffer.alloc(0);
    return entry.content.subarray(0, Math.min(entry.content.byteLength, maxBytes));
  }

  public async computeSha256Hex(containerName: string, blobName: string): Promise<string> {
    const entry = this.blobs.get(this.key(containerName, blobName));
    return crypto
      .createHash('sha256')
      .update(entry?.content ?? Buffer.alloc(0))
      .digest('hex');
  }

  public async setBlobMetadata(
    containerName: string,
    blobName: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    const entry = this.blobs.get(this.key(containerName, blobName));
    if (entry) {
      entry.metadata = { ...entry.metadata, ...metadata };
    }
  }

  public async setBlobAccessTier(
    containerName: string,
    blobName: string,
    tier: 'Hot' | 'Cool' | 'Archive',
  ): Promise<void> {
    const entry = this.blobs.get(this.key(containerName, blobName));
    if (entry) {
      entry.accessTier = tier;
    }
  }

  public async relocateBlob(
    containerName: string,
    sourceName: string,
    destinationName: string,
    extraMetadata: Record<string, string> = {},
  ): Promise<void> {
    const srcKey = this.key(containerName, sourceName);
    const entry = this.blobs.get(srcKey);
    if (!entry) return;
    this.blobs.set(this.key(containerName, destinationName), {
      content: Buffer.from(entry.content),
      contentType: entry.contentType,
      lastModified: new Date(),
      accessTier: entry.accessTier,
      metadata: {
        ...entry.metadata,
        original_blob_path: sourceName,
        ...extraMetadata,
      },
    });
    this.blobs.delete(srcKey);
  }

  public async writeBufferBlob(
    containerName: string,
    blobName: string,
    content: Buffer,
    contentType: string,
    metadata: Record<string, string> = {},
  ): Promise<void> {
    this.blobs.set(this.key(containerName, blobName), {
      content: Buffer.from(content),
      contentType,
      lastModified: new Date(),
      accessTier: 'Hot',
      metadata: { ...metadata },
    });
  }

  public async writeGzipTextBlob(
    containerName: string,
    blobName: string,
    plainText: string,
    metadata: Record<string, string> = {},
  ): Promise<number> {
    const buf = Buffer.from(plainText, 'utf8');
    await this.writeBufferBlob(containerName, blobName, buf, 'application/gzip', metadata);
    return buf.byteLength;
  }
}

class FakeArmControl implements ArmControlClient {
  public readonly stoppedApps: string[] = [];
  public readonly startedApps: string[] = [];
  public readonly mergedTags = new Map<string, Record<string, string>>();
  public rgDailyCostUsd = new Map<string, number>();
  public rgLifetimeCostUsd = new Map<string, number>();
  public throwOnCostQuery = false;

  public async stopFunctionApp(rg: string, appName: string): Promise<void> {
    this.stoppedApps.push(`${rg}/${appName}`);
  }

  public async startFunctionApp(rg: string, appName: string): Promise<void> {
    this.startedApps.push(`${rg}/${appName}`);
  }

  public async getFunctionAppState(): Promise<string> {
    return 'Running';
  }

  public async queryResourceGroupCostUsd(rg: string): Promise<CostQueryResult> {
    if (this.throwOnCostQuery) {
      throw new Error('429 Cost Management Throttled');
    }
    return {
      scope: rg,
      totalCostUsd: this.rgDailyCostUsd.get(rg.toLowerCase()) ?? 0,
      currency: 'USD',
      rowsCount: 1,
    };
  }

  public async querySubscriptionCostByResourceGroupUsd(
    fromIsoUtc: string,
    toIsoUtc: string,
  ): Promise<Map<string, number>> {
    if (this.throwOnCostQuery) {
      throw new Error('429 Cost Management Throttled');
    }
    const fromDate = fromIsoUtc.slice(0, 10);
    const toDate = toIsoUtc.slice(0, 10);
    if (fromDate === toDate) {
      return new Map(this.rgDailyCostUsd);
    }
    return new Map(this.rgLifetimeCostUsd);
  }

  public async queryOrphanedResources(): Promise<OrphanResourceRecord[]> {
    return [
      {
        id: '/subscriptions/sub-1/resourceGroups/rg-compute/providers/Microsoft.Compute/disks/orphan-disk-01',
        name: 'orphan-disk-01',
        type: 'Microsoft.Compute/disks',
        resourceGroup: 'rg-compute',
        location: 'eastus2',
        tags: {},
        orphanReason: 'UnattachedManagedDisk',
      },
    ];
  }

  public async listAdvisorRecommendations(): Promise<AdvisorRecommendationRecord[]> {
    return [
      {
        id: '/subscriptions/sub-1/providers/Microsoft.Advisor/recommendations/rec-1',
        name: 'rec-1',
        category: 'Cost',
        impact: 'Medium',
        impactedField: 'Microsoft.Storage/storageAccounts',
        impactedValue: 'stlegacy01',
        problem: 'Lifecycle management policy missing on general purpose storage',
        solution: 'Enable Cool/Archive lifecycle transition rule',
      },
    ];
  }

  public async auditSecurityPosture(): Promise<SecurityFindingRecord[]> {
    return [
      {
        resourceId:
          '/subscriptions/sub-1/resourceGroups/rg-data/providers/Microsoft.Storage/storageAccounts/stpublic01',
        resourceName: 'stpublic01',
        resourceType: 'Microsoft.Storage/storageAccounts',
        severity: 'HIGH',
        findingCode: 'STORAGE_PUBLIC_BLOB_ACCESS',
        description: 'Storage account permits public blob access.',
      },
    ];
  }

  public async mergeResourceTags(
    resourceId: string,
    tagsToMerge: Record<string, string>,
  ): Promise<void> {
    const prev = this.mergedTags.get(resourceId) ?? {};
    this.mergedTags.set(resourceId, { ...prev, ...tagsToMerge });
  }
}

class DeterministicAiClient implements AiInferenceClient {
  public async classifyDocumentSample() {
    return {
      category: 'architecture-spec',
      project: 'azurereupper',
      retentionClass: 'cool-90d' as const,
      summary: 'System specification document for cloud FinOps automation.',
      usage: {
        promptTokens: 220,
        cachedPromptTokens: 0,
        completionTokens: 65,
        totalTokens: 285,
      },
    };
  }

  public async synthesizeAdvisorPlaybook() {
    return {
      prioritizedActions: [
        {
          rank: 1,
          category: 'Cost',
          target: 'stlegacy01',
          action: 'Attach Cool/Archive tiering rule to blobs idle > 30 days',
          estimatedMonthlySavingsIndicator: '$12-$25/mo',
        },
      ],
      executiveSummary: 'Apply reversible storage tiering on stlegacy01.',
      usage: {
        promptTokens: 310,
        cachedPromptTokens: 0,
        completionTokens: 110,
        totalTokens: 420,
      },
    };
  }

  public async synthesizeDeepGovernanceDossier(params: {
    workflowId: string;
    displayName: string;
    dateUtc: string;
    passNumber: number;
  }) {
    return {
      auditBatchId: `${params.workflowId}-${params.dateUtc}-${params.passNumber}`,
      executiveSummary: `Governance dossier pass ${params.passNumber} for ${params.displayName}.`,
      controls: [
        {
          controlId: 'CTRL-01',
          domain: 'FinOps',
          riskVector: 'Untiered storage blobs',
          diagnosticCheck: 'Inspect lastModified > 30d',
          reversibleRemediation: 'Set Cool tier',
          verificationQuery: 'Resources | count',
        },
      ],
      usage: {
        promptTokens: 2_000,
        cachedPromptTokens: 0,
        completionTokens: 12_000, // ~$0.061/pass on gpt-5.4-mini DataZoneStandard -> 17 passes = $1.038 inside [$1.03, $1.10]
        totalTokens: 14_000,
      },
    };
  }
}

function makeTempStateDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'azurereupper-test-'));
}

test('All 7 autonomous workflows execute non-destructively and record metered spend', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_TARGET_CONTAINERS: 'incoming,logs-staging',
      AZUREREUPPER_DRY_RUN: 'false',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const storage = new InMemoryBlobWorkspace();
    const arm = new FakeArmControl();
    const ai = new DeterministicAiClient();

    // Seed aged blob (>95 days, >64KB) for WF01 tiering + untagged markdown for WF02 + duplicate pair for WF03 + aged logs for WF05
    storage.seed('incoming', 'specs/design.md', '# Spec\n'.repeat(12_000), 95);
    storage.seed('incoming', 'dup-a.txt', 'identical-payload-content', 10);
    storage.seed('incoming', 'dup-b.txt', 'identical-payload-content', 2);
    storage.seed('logs-staging', 'logs/app-01.log', '{"level":"info","msg":"boot"}\n', 3);
    storage.seed('logs-staging', 'logs/app-02.log', '{"level":"info","msg":"tick"}\n', 3);

    const orchestrator = new CampaignOrchestrator({
      config,
      stateStore,
      arm,
      storage,
      ai,
    });

    const now = new Date('2026-12-12T14:00:00Z');
    for (const def of WORKFLOW_REGISTRY) {
      const res = await orchestrator.runWorkflow(def.id, now);
      assert.equal(res.skippedDueToBudget, false, `${def.id} should execute`);
      assert.ok(
        res.postRunLedger.effectiveSpendUsd >= 1.03 &&
          res.postRunLedger.effectiveSpendUsd <= 1.1,
        `${def.id} should pace daily spend into [$1.03, $1.10] (got $${res.postRunLedger.effectiveSpendUsd})`,
      );
      assert.equal(
        res.postRunLedger.status,
        'STOPPED_DAILY_BUDGET',
        `${def.id} should suspend for remainder of UTC day once [$1.03, $1.10] target is reached`,
      );
    }

    // Verify WF01 transitioned aged >90d blob to Archive tier
    const incomingBlobs = await storage.listBlobs('incoming');
    const designBlob = incomingBlobs.find((b) => b.name === 'specs/design.md');
    assert.ok(designBlob);
    assert.equal(designBlob.accessTier, 'Archive');
    assert.equal(designBlob.metadata['ai_taxonomy_category'], 'architecture-spec');

    // Verify WF03 retained oldest canonical dup-a.txt and quarantined newer dup-b.txt
    assert.ok(incomingBlobs.some((b) => b.name === 'dup-a.txt'));
    assert.ok(!incomingBlobs.some((b) => b.name === 'dup-b.txt'));
    assert.ok(
      incomingBlobs.some((b) => b.name.startsWith('.quarantine-duplicates/2026-12-12/')),
    );

    // Verify WF04 & WF07 merged non-destructive governance tags
    assert.equal(arm.mergedTags.size, 2);

    // Verify WF05 created gzipped archive and staged raw log fragments
    const logBlobs = await storage.listBlobs('logs-staging');
    assert.ok(
      logBlobs.some((b) =>
        b.name.startsWith('azurereupper-archives/logs/2026/12/12/compact-'),
      ),
    );
    assert.ok(logBlobs.some((b) => b.name.startsWith('.archived-staging/2026-12-12/')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Per-workflow $1/day circuit breaker isolates single over-budget workflow, retains state during Cost API outage, re-arms at 00:05 UTC next day, and completes after Day 60', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_CAMPAIGN_DAYS: '60',
      AZUREREUPPER_DAILY_TARGET_FLOOR_USD: '1.03',
      AZUREREUPPER_DAILY_SOFT_LIMIT_USD: '1.06',
      AZUREREUPPER_DAILY_HARD_LIMIT_USD: '1.10',
      AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD: '480.00',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const arm = new FakeArmControl();
    const orchestrator = new CampaignOrchestrator({ config, stateStore, arm });

    // Day 1: WF02 hits $1.11 in Azure Cost Management while WF01..WF07 others are at $0.42
    arm.rgDailyCostUsd.set('rg-reup-wf02', 1.11);
    arm.rgDailyCostUsd.set('rg-reup-wf01', 0.42);
    arm.rgLifetimeCostUsd.set('rg-reup-wf02', 1.11);
    arm.rgLifetimeCostUsd.set('rg-reup-wf01', 0.42);

    const day1Summary = await orchestrator.enforceBudgets(
      new Date('2026-12-12T16:15:00Z'),
    );
    assert.deepEqual(day1Summary.workflowsStoppedNow, ['wf02-ai-document-tagger']);
    assert.equal(day1Summary.workflowsActive.length, 6);
    assert.deepEqual(arm.stoppedApps, ['rg-reup-wf02/func-reup-wf02']);

    // Simulate Azure Cost Management 429 outage 15 minutes later on Day 1: WF02 MUST stay stopped
    arm.throwOnCostQuery = true;
    const outageSummary = await orchestrator.enforceBudgets(
      new Date('2026-12-12T16:30:00Z'),
    );
    assert.equal(outageSummary.costApiAvailable, false);
    assert.ok(outageSummary.workflowsAlreadyStopped.includes('wf02-ai-document-tagger'));
    assert.equal(arm.startedApps.length, 0);

    // Attempting to run WF02 on Day 1 is blocked immediately by the daily circuit breaker
    const blockedRun = await orchestrator.runWorkflow(
      'wf02-ai-document-tagger',
      new Date('2026-12-12T18:00:00Z'),
    );
    assert.equal(blockedRun.skippedDueToBudget, true);

    // Day 2 at 00:05 UTC: Dawn Re-Arm automatically restarts WF02 for the new billing day!
    arm.throwOnCostQuery = false;
    arm.rgDailyCostUsd.clear();
    const day2Rearm = await orchestrator.rearmForNewUtcDay(
      new Date('2026-12-13T00:05:00Z'),
    );
    assert.equal(day2Rearm.campaignDay, 2);
    assert.deepEqual(day2Rearm.rearmedWorkflows, ['wf02-ai-document-tagger']);
    assert.deepEqual(arm.startedApps, ['rg-reup-wf02/func-reup-wf02']);

    // Day 61 (60 days elapsed from 2026-12-12 -> 2027-02-10): Campaign completes and shuts down all 7 workers cleanly
    arm.stoppedApps.length = 0;
    const day61 = await orchestrator.rearmForNewUtcDay(new Date('2027-02-10T00:05:00Z'));
    assert.equal(day61.campaignCompletedNow, true);
    assert.equal(arm.stoppedApps.length, 7);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Global <$500 ($450) kill-switch halts all 7 workflows permanently if cumulative spend reaches cap', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD: '450.00',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const arm = new FakeArmControl();
    arm.rgLifetimeCostUsd.set('rg-reup-wf01', 250.0);
    arm.rgLifetimeCostUsd.set('rg-reup-wf02', 201.5);

    const orchestrator = new CampaignOrchestrator({ config, stateStore, arm });
    const summary = await orchestrator.enforceBudgets(new Date('2026-12-30T12:00:00Z'));

    assert.equal(summary.globalCapTripped, true);
    assert.equal(arm.stoppedApps.length, 7);

    // Verify next day's Dawn Re-Arm refuses to restart once global cap has tripped
    const nextDay = await orchestrator.rearmForNewUtcDay(new Date('2026-12-31T00:05:00Z'));
    assert.deepEqual(nextDay.rearmedWorkflows, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Multi-channel DailyReportDispatcher formats Discord webhook + persists report, and Dashboard HTTP API serves status', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const webhookPayloads: unknown[] = [];
    const config = loadConfig({
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_REPORT_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/abc',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const arm = new FakeArmControl();
    const orchestrator = new CampaignOrchestrator({ config, stateStore, arm });

    const report = await orchestrator.buildDailyStatusReport(
      new Date('2026-12-12T23:50:00Z'),
    );

    const reporter = new DailyReportDispatcher({
      config,
      stateStore,
      transport: async (opts) => {
        webhookPayloads.push(opts.body);
        return { status: 204, headers: {}, data: {} as never };
      },
    });

    const outcome = await reporter.dispatch(report);
    assert.deepEqual(outcome.channelsDelivered, ['ledger-artifact', 'webhook']);
    assert.equal(webhookPayloads.length, 1);
    assert.ok(fs.existsSync(outcome.artifactLocation));

    // Probe Dashboard HTTP server inside the same test process
    const server = createDashboardServer({
      config,
      stateStore,
      arm,
      orchestrator,
      reporter,
      storageMode: 'local-file',
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const statusRes = await fetch(`http://127.0.0.1:${addr.port}/api/status`);
      assert.equal(statusRes.status, 200);
      const body = (await statusRes.json()) as {
        report: { workflows: unknown[] };
      };
      assert.equal(body.report.workflows.length, 7);

      const hudRes = await fetch(`http://127.0.0.1:${addr.port}/api/hud`);
      assert.equal(hudRes.status, 200);
      const hudHtml = await hudRes.text();
      assert.ok(hudHtml.includes('Tactical FinOps Control Deck'));
      assert.ok(hudHtml.includes('state-active'));
      assert.ok(hudHtml.includes('state-stopped'));
      assert.ok(hudHtml.includes('state-error'));
      assert.ok(hudHtml.includes('daily-usd-plate'));
      assert.ok(hudHtml.includes('kpi-daily-hc'));

      // Verify CORS preflight and PWA manifest/icon endpoints
      const corsRes = await fetch(`http://127.0.0.1:${addr.port}/api/control/status`, {
        method: 'OPTIONS',
      });
      assert.equal(corsRes.status, 204);
      assert.equal(corsRes.headers.get('access-control-allow-origin'), '*');

      const manifestRes = await fetch(
        `http://127.0.0.1:${addr.port}/api/hud/manifest.webmanifest`,
      );
      assert.equal(manifestRes.status, 200);
      const manifestJson = (await manifestRes.json()) as { display: string };
      assert.equal(manifestJson.display, 'standalone');

      const iconRes = await fetch(`http://127.0.0.1:${addr.port}/api/hud/icon-192.png`);
      assert.equal(iconRes.status, 200);
      const iconBytes = Buffer.from(await iconRes.arrayBuffer());
      assert.equal(iconBytes[0], 0x89);
      assert.equal(iconBytes[1], 0x50); // PNG magic header

      const policyRes = await fetch(
        `http://127.0.0.1:${addr.port}/api/control/workflow/wf02/policy`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customDailyFloorUsd: 1.35,
            customDailyCapUsd: 1.45,
            intensityProfile: 'turbo',
          }),
        },
      );
      assert.equal(policyRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Multi-day compiled spend persists permanently across UTC midnight rollover and respects manual workflow pause', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_DAILY_TARGET_FLOOR_USD: '1.03',
      AZUREREUPPER_DAILY_HARD_LIMIT_USD: '1.10',
      AZUREREUPPER_DRY_RUN: 'false',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const storage = new InMemoryBlobWorkspace();
    const arm = new FakeArmControl();
    const ai = new DeterministicAiClient();
    const orchestrator = new CampaignOrchestrator({
      config,
      stateStore,
      arm,
      storage,
      ai,
    });

    // Day 1: Run wf01 (~$1.04) and manually pause wf04
    const day1Run = await orchestrator.runWorkflow(
      'wf01-blob-tier-organizer',
      new Date('2026-12-12T22:00:00Z'),
    );
    const day1Spend = day1Run.postRunLedger.effectiveSpendUsd;
    assert.ok(day1Spend >= 1.03);

    await orchestrator.setWorkflowPower(
      'wf04-orphan-resource-janitor',
      'pause',
      new Date('2026-12-12T22:05:00Z'),
    );

    // Day 2 (00:10 UTC rollover): Today's spend starts at $0, while cumulativeTotalSpendUsd preserves Day 1!
    const day2MorningReport = await orchestrator.buildDailyStatusReport(
      new Date('2026-12-13T00:10:00Z'),
    );
    assert.equal(day2MorningReport.totalDailySpendUsd, 0);
    assert.equal(
      Number(day2MorningReport.cumulativeTotalSpendUsd.toFixed(4)),
      Number(day1Spend.toFixed(4)),
    );

    // Verify wf04 stayed PAUSED_MANUAL across Dawn Re-Arm while wf01 re-armed to ACTIVE
    const wf04Day2 = day2MorningReport.workflows.find(
      (w) => w.workflowId === 'wf04-orphan-resource-janitor',
    );
    const wf01Day2 = day2MorningReport.workflows.find(
      (w) => w.workflowId === 'wf01-blob-tier-organizer',
    );
    assert.equal(wf04Day2?.status, 'PAUSED_MANUAL');
    assert.equal(wf01Day2?.status, 'ACTIVE');

    // Run wf01 on Day 2 -> cumulativeTotalSpendUsd compiles Day 1 + Day 2!
    const day2Run = await orchestrator.runWorkflow(
      'wf01-blob-tier-organizer',
      new Date('2026-12-13T02:00:00Z'),
    );
    const afterDay2Report = await orchestrator.buildDailyStatusReport(
      new Date('2026-12-13T02:05:00Z'),
    );
    const expectedSum = Number(
      (day1Spend + day2Run.postRunLedger.effectiveSpendUsd).toFixed(4),
    );
    assert.equal(
      Number(afterDay2Report.cumulativeTotalSpendUsd.toFixed(4)),
      expectedSum,
    );
    assert.equal(afterDay2Report.dailyHistory?.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Workflow transitions to ERROR state on transient failure and recovers to ACTIVE on clean retry', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_DAILY_TARGET_FLOOR_USD: '0',
      AZUREREUPPER_DAILY_HARD_LIMIT_USD: '1.10',
      AZUREREUPPER_DRY_RUN: 'false',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    let failNextScan = true;
    const flakyArm = new FakeArmControl();
    flakyArm.queryOrphanedResources = async () => {
      if (failNextScan) {
        throw new Error('Simulated Resource Graph 503 Unavailable');
      }
      return [];
    };

    const orchestrator = new CampaignOrchestrator({
      config,
      stateStore,
      arm: flakyArm,
    });

    await assert.rejects(
      () =>
        orchestrator.runWorkflow(
          'wf04-orphan-resource-janitor',
          new Date('2026-12-12T10:00:00Z'),
        ),
      /Simulated Resource Graph 503 Unavailable/,
    );

    const errReport = await orchestrator.buildDailyStatusReport(
      new Date('2026-12-12T10:01:00Z'),
    );
    const wfErr = errReport.workflows.find(
      (w) => w.workflowId === 'wf04-orphan-resource-janitor',
    );
    assert.equal(wfErr?.status, 'ERROR');
    assert.match(wfErr?.lastError ?? '', /503 Unavailable/);

    // Now allow next tick to succeed and verify status returns to ACTIVE and lastError clears
    failNextScan = false;
    const recovered = await orchestrator.runWorkflow(
      'wf04-orphan-resource-janitor',
      new Date('2026-12-12T10:05:00Z'),
    );
    assert.equal(recovered.postRunLedger.status, 'ACTIVE');
    assert.equal(recovered.postRunLedger.lastError, undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Master System OFF (pause_all) preserves Include-in-60d selection, turns back ON cleanly, and self-heals legacy all-disabled state', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_DAILY_TARGET_FLOOR_USD: '1.03',
      AZUREREUPPER_DAILY_HARD_LIMIT_USD: '1.10',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const arm = new FakeArmControl();
    const orchestrator = new CampaignOrchestrator({ config, stateStore, arm });

    // User excludes WF07 explicitly, leaves WF01..WF06 included
    await orchestrator.updateWorkflowPolicy(
      'wf07-security-posture-auditor',
      { enabled: false },
      new Date('2026-12-12T08:00:00Z'),
    );

    // Turn System OFF (pause_all) -> all 7 workflows pause, WF01..WF06 keep enabled=true
    const pausedStates = await orchestrator.setAllWorkflowsPower(
      'pause_all',
      new Date('2026-12-12T08:05:00Z'),
    );
    assert.ok(pausedStates.every((s) => s.status === 'PAUSED_MANUAL'));
    const wf01Paused = await stateStore.getWorkflowState('wf01-blob-tier-organizer');
    const wf07Paused = await stateStore.getWorkflowState('wf07-security-posture-auditor');
    assert.equal(wf01Paused?.enabled, true);
    assert.equal(wf07Paused?.enabled, false);

    // Opening status report while System OFF must NOT auto-start paused workflows
    const offReport = await orchestrator.buildDailyStatusReport(
      new Date('2026-12-12T08:10:00Z'),
      { syncCostApi: false },
    );
    assert.equal(offReport.systemPaused, true);
    assert.ok(offReport.workflows.every((w) => w.status === 'PAUSED_MANUAL'));

    // Turn System ON (start_selected) -> WF01..WF06 come right back ACTIVE, WF07 stays excluded
    arm.startedApps.length = 0;
    const resumedStates = await orchestrator.setAllWorkflowsPower(
      'start_selected',
      new Date('2026-12-12T08:15:00Z'),
    );
    const activeAfterResume = resumedStates.filter((s) => s.status === 'ACTIVE');
    assert.equal(activeAfterResume.length, 6);
    assert.equal(arm.startedApps.length, 6);

    // Simulate legacy v1.2.0 bug where all 7 workflows had enabled=false, then click Turn System ON
    for (const def of WORKFLOW_REGISTRY) {
      const st = (await stateStore.getWorkflowState(def.id))!;
      st.enabled = false;
      st.status = 'PAUSED_MANUAL';
      await stateStore.saveWorkflowState(st);
    }
    const healedStates = await orchestrator.setAllWorkflowsPower(
      'start_selected',
      new Date('2026-12-12T08:20:00Z'),
    );
    assert.equal(healedStates.filter((s) => s.status === 'ACTIVE').length, 7);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Worker role persists STOPPED_DAILY_BUDGET without throwing ARM 403 on self-stop', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const workerConfig = loadConfig({
      AZUREREUPPER_ROLE: 'worker',
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_DAILY_TARGET_FLOOR_USD: '1.03',
      AZUREREUPPER_DAILY_HARD_LIMIT_USD: '1.10',
      AZUREREUPPER_DRY_RUN: 'false',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const storage = new InMemoryBlobWorkspace();
    const forbiddenArm = new FakeArmControl();
    forbiddenArm.stopFunctionApp = async () => {
      throw new Error('HTTP 403 Forbidden: Worker lacks Website Contributor');
    };
    const ai = new DeterministicAiClient();

    const workerOrchestrator = new CampaignOrchestrator({
      config: workerConfig,
      stateStore,
      arm: forbiddenArm,
      storage,
      ai,
    });

    const res = await workerOrchestrator.runWorkflow(
      'wf01-blob-tier-organizer',
      new Date('2026-12-12T15:00:00Z'),
    );
    assert.equal(res.postRunLedger.status, 'STOPPED_DAILY_BUDGET');
    assert.equal(res.postRunLedger.lastError, undefined);
    assert.ok(res.postRunLedger.effectiveSpendUsd >= 1.03);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Atomic workflow lease blocks duplicate concurrent ticks and hard run-count fuse prevents runaway loops', async () => {
  const tmpDir = makeTempStateDir();
  try {
    const config = loadConfig({
      AZUREREUPPER_RESOURCE_PREFIX: 'reup',
      AZUREREUPPER_CAMPAIGN_START_DATE: '2026-12-12',
      AZUREREUPPER_DAILY_TARGET_FLOOR_USD: '1.03',
      AZUREREUPPER_DAILY_HARD_LIMIT_USD: '1.10',
      AZUREREUPPER_DRY_RUN: 'false',
    });

    const stateStore = new FileBackedStateStore(tmpDir);
    const storage = new InMemoryBlobWorkspace();
    const arm = new FakeArmControl();
    const slowAi = new DeterministicAiClient();
    const origDossier = slowAi.synthesizeDeepGovernanceDossier.bind(slowAi);
    slowAi.synthesizeDeepGovernanceDossier = async (params) => {
      await new Promise<void>((r) => setTimeout(r, 25));
      return origDossier(params);
    };

    const orchestrator = new CampaignOrchestrator({
      config,
      stateStore,
      arm,
      storage,
      ai: slowAi,
    });

    // Fire 3 overlapping ticks simultaneously — only 1 may execute; 2 must immediately skip!
    const now = new Date('2026-12-12T10:00:00Z');
    const [r1, r2, r3] = await Promise.all([
      orchestrator.runWorkflow('wf01-blob-tier-organizer', now),
      orchestrator.runWorkflow('wf01-blob-tier-organizer', now),
      orchestrator.runWorkflow('wf01-blob-tier-organizer', now),
    ]);

    const executed = [r1, r2, r3].filter((r) => !r.skippedDueToBudget);
    const skipped = [r1, r2, r3].filter((r) => r.skippedDueToBudget);
    assert.equal(executed.length, 1, 'Exactly 1 concurrent tick should acquire lease');
    assert.equal(skipped.length, 2, 'Duplicate concurrent ticks must be blocked by lease');
    assert.ok(
      executed[0]!.postRunLedger.effectiveSpendUsd <= 1.1,
      `Spend must stay <= $1.10 (got $${executed[0]!.postRunLedger.effectiveSpendUsd})`,
    );

    // Verify hard run-count fuse stops workflow even if token spend is $0
    const wf02Ledger = (await stateStore.getDailyLedger(
      '2026-12-12',
      'wf02-ai-document-tagger',
    ))!;
    wf02Ledger.runsCount = 14;
    wf02Ledger.estimatedSpendUsd = 0.1;
    wf02Ledger.effectiveSpendUsd = 0.1;
    await stateStore.saveDailyLedger(wf02Ledger);

    const fuseResult = await orchestrator.runWorkflow(
      'wf02-ai-document-tagger',
      new Date('2026-12-12T11:00:00Z'),
    );
    assert.equal(fuseResult.skippedDueToBudget, true);
    assert.equal(fuseResult.postRunLedger.status, 'STOPPED_DAILY_BUDGET');
    assert.match(fuseResult.summaryActions[0] ?? '', /run-count fuse/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
