#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/env.js';
import { createDashboardServer } from '../dashboard/server.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import { createRuntimeBundle } from '../runtime/bootstrap.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';

interface ParsedArgs {
  readonly command: string;
  readonly flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'help';
  const flags: Record<string, string | boolean> = {};

  for (let i = command === 'help' && args[0]?.startsWith('-') ? 0 : 1; i < args.length; i++) {
    const token = args[i];
    if (!token || !token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}

interface SavedRemoteEndpoint {
  readonly hudUrl: string;
  readonly origin: string;
  readonly key: string;
}

function readSavedRemoteEndpoint(cwd = process.cwd()): SavedRemoteEndpoint | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(currentDir, '..', '..');
  const candidates = [
    path.resolve(cwd, '.hud-connection.json'),
    path.resolve(repoRoot, '.hud-connection.json'),
  ];

  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { hudUrl?: unknown };
      const hudUrl = typeof parsed.hudUrl === 'string' ? parsed.hudUrl.trim() : '';
      if (!hudUrl || hudUrl.startsWith('file:')) continue;
      const u = new URL(hudUrl);
      const key = u.hash.startsWith('#key=')
        ? decodeURIComponent(u.hash.slice(5).trim())
        : '';
      return {
        hudUrl,
        origin: u.origin,
        key,
      };
    } catch {
      // Ignore malformed local connection cache and check next candidate
    }
  }
  return undefined;
}

async function callRemoteControlPlane<T>(
  endpoint: SavedRemoteEndpoint,
  subPath: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (endpoint.key.length > 0) {
    headers['x-functions-key'] = endpoint.key;
    headers['Authorization'] = `Bearer ${endpoint.key}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${endpoint.origin}/api/control${subPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `Remote Control Plane returned HTTP ${res.status}: ${text || res.statusText}`,
    );
  }
  return JSON.parse(text) as T;
}

function launchDesktopHud(compact: boolean): void {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(currentDir, '..', '..');

  if (process.platform === 'win32') {
    const psScript = path.join(repoRoot, 'Launch-AzureReUpper-HUD.ps1');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript];
    if (compact) args.push('-Compact');
    const child = spawn('powershell.exe', args, {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    console.log('Launched AzureReUpper Windows Control Deck.');
    return;
  }

  if (process.platform === 'darwin') {
    const macScript = path.join(repoRoot, 'Launch-AzureReUpper-HUD.command');
    const args = compact ? [macScript, '--compact'] : [macScript];
    const child = spawn('bash', args, {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    console.log('Launched AzureReUpper macOS Control Deck.');
    return;
  }

  const saved = readSavedRemoteEndpoint(repoRoot);
  console.log(
    `Open Control Deck in browser: ${saved ? saved.hudUrl : 'http://127.0.0.1:4960'}`,
  );
}

function printHelp(): void {
  console.log(`
AzureReUpper v1.3.2 — Autonomous 60-Day Multi-Workflow Azure FinOps & Hygiene Agent
===================================================================================

Commands:
  app [--compact]                          Launch Desktop FinOps Control Deck & Floating HUD
  on | start                               Turn System ON (wake selected Azure workflows)
  off | stop                               Turn System OFF (pause all 7 Azure workflows)
  dashboard [--local-ledger] [--port N]    Launch local Control Plane HTTP dashboard (:4960)
  status [--local-ledger]                  Inspect 60-day campaign state & 7-workflow daily spend
  enforce [--local-ledger]                 Poll Cost Management + meter & stop workflows >= $1.00/day
  rearm [--local-ledger]                   Run 00:05 UTC daily re-arm check for next billing day
  run --workflow <wf01..wf07|all>          Execute one or all 7 autonomous cleaning workflows
  report [--local-ledger]                  Generate and dispatch daily report across configured channels
  list-workflows                           Print all 7 Azure workflows, schedules, and Azure meters
  deploy-guide                             Print exact Azure Bicep & Function deployment commands

Common Flags:
  --local-ledger                           Persist state in ./.azurereupper-local (for local runs/previews)
  --dry-run                                Force reversible read/audit dry-run mode for this command
`);
}

async function main(): Promise<void> {
  const { command, flags } = parseCliArgs(process.argv);
  let useLocalLedger = Boolean(flags['local-ledger']);
  const envOverrides: Partial<Record<string, string>> = {};
  if (flags['dry-run'] === true) {
    envOverrides['AZUREREUPPER_DRY_RUN'] = 'true';
  }
  if (typeof flags['port'] === 'string') {
    envOverrides['AZUREREUPPER_DASHBOARD_PORT'] = flags['port'];
  }

  if (command === 'help' || flags['help']) {
    printHelp();
    return;
  }

  if (command === 'app' || command === 'hud' || command === 'launch') {
    launchDesktopHud(Boolean(flags['compact']));
    return;
  }

  if (command === 'list-workflows') {
    console.log('\n7 Isolated Azure & AI Workflows (1 Dedicated Resource Group Each):\n');
    for (const wf of WORKFLOW_REGISTRY) {
      console.log(`  [${wf.shortCode.toUpperCase()}] ${wf.displayName} (${wf.id})`);
      console.log(`         Service Meter : ${wf.azureServiceCategory}`);
      console.log(`         Schedule      : ${wf.scheduleCron}`);
      console.log(`         Safety Policy : ${wf.reversibleMode}\n`);
    }
    return;
  }

  if (command === 'deploy-guide') {
    console.log(`
Azure Subscription Provisioning (8 Isolated Resource Groups: 1 Control Plane + 7 Workers)
-----------------------------------------------------------------------------------------
1. Authenticate Azure CLI:
   az login
   az account set --subscription "<YOUR_SUBSCRIPTION_ID>"

2. Provision Control Plane + 7 Isolated Worker Function Apps + Azure AI Foundry + RBAC:
   az deployment sub create \\
     --name azurereupper-60d-rollout \\
     --location eastus2 \\
     --template-file ./infra/main.bicep \\
     --parameters prefix=azurereupper location=eastus2 reportEmailTo="you@domain.com"

3. Build & Package Single Multi-Role Artifact:
   npm run build
   Compress-Archive -Path host.json,package.json,package-lock.json,node_modules,dist -DestinationPath deploy.zip -Force

4. Deploy Artifact to Control Plane & All 7 Worker Function Apps:
   powershell -ExecutionPolicy Bypass -File ./infra/scripts/deploy-functions.ps1 -Prefix azurereupper -ZipPath ./deploy.zip
`);
    return;
  }

  const preflightCfg = loadConfig(envOverrides);
  const hasConfiguredStorage =
    preflightCfg.storageConnectionString.length > 0 ||
    preflightCfg.storageAccountName.length > 0 ||
    preflightCfg.localStateDir.length > 0;

  if (!useLocalLedger && !hasConfiguredStorage) {
    if (command === 'dashboard') {
      useLocalLedger = true;
      console.log(
        '[AzureReUpper] No Azure Storage env vars set locally — starting dashboard in local-ledger mode (./.azurereupper-local).',
      );
    } else if (
      command === 'status' ||
      command === 'enforce' ||
      command === 'rearm' ||
      command === 'report' ||
      command === 'on' ||
      command === 'start' ||
      command === 'off' ||
      command === 'stop'
    ) {
      const remote = readSavedRemoteEndpoint();
      if (remote) {
        if (command === 'on' || command === 'start') {
          await callRemoteControlPlane<unknown>(remote, '/power-all', 'POST', {
            mode: 'start_selected',
          });
          await callRemoteControlPlane<unknown>(remote, '/boost-all', 'POST').catch(
            () => undefined,
          );
          console.log('AzureReUpper System ONLINE — active workflows started and triggered.');
          return;
        }
        if (command === 'off' || command === 'stop') {
          await callRemoteControlPlane<unknown>(remote, '/power-all', 'POST', {
            mode: 'pause_all',
          });
          console.log('AzureReUpper System PAUSED (OFF) — all 7 worker runners stopped.');
          return;
        }
        if (command === 'status') {
          const resp = await callRemoteControlPlane<{
            markdown?: string;
            report?: Parameters<typeof renderDailyReportMarkdown>[0];
          }>(remote, '/status', 'GET');
          if (typeof resp.markdown === 'string' && resp.markdown.length > 0) {
            console.log(resp.markdown);
          } else if (resp.report) {
            console.log(renderDailyReportMarkdown(resp.report));
          } else {
            console.log(JSON.stringify(resp, null, 2));
          }
          return;
        }
        if (command === 'enforce') {
          const summary = await callRemoteControlPlane<unknown>(remote, '/enforce', 'POST');
          console.log(JSON.stringify(summary, null, 2));
          return;
        }
        if (command === 'rearm') {
          const res = await callRemoteControlPlane<unknown>(remote, '/rearm', 'POST');
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (command === 'report') {
          const resp = await callRemoteControlPlane<{
            outcome?: {
              markdown: string;
              artifactLocation: string;
              channelsDelivered: string[];
              channelErrors: string[];
            };
          }>(remote, '/report', 'POST');
          if (resp.outcome) {
            console.log(resp.outcome.markdown);
            console.log(
              `\nReport persisted to: ${resp.outcome.artifactLocation}\nDelivered channels: ${resp.outcome.channelsDelivered.join(', ')}`,
            );
            if (resp.outcome.channelErrors.length > 0) {
              console.error('Channel delivery warnings:', resp.outcome.channelErrors);
            }
          } else {
            console.log(JSON.stringify(resp, null, 2));
          }
          return;
        }
      }
    }
  }

  const bundle = createRuntimeBundle({ useLocalLedger, envOverrides });

  if (command === 'on' || command === 'start') {
    await bundle.orchestrator.setAllWorkflowsPower('start_selected');
    console.log('System ONLINE (local ledger).');
    return;
  }

  if (command === 'off' || command === 'stop') {
    await bundle.orchestrator.setAllWorkflowsPower('pause_all');
    console.log('System PAUSED / OFF (local ledger).');
    return;
  }

  if (command === 'status') {
    const report = await bundle.orchestrator.buildDailyStatusReport();
    console.log(renderDailyReportMarkdown(report));
    return;
  }

  if (command === 'enforce') {
    const summary = await bundle.orchestrator.enforceBudgets();
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (command === 'rearm') {
    const res = await bundle.orchestrator.rearmForNewUtcDay();
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'report') {
    const report = await bundle.orchestrator.buildDailyStatusReport();
    const outcome = await bundle.reporter.dispatch(report);
    console.log(outcome.markdown);
    console.log(
      `\nReport persisted to: ${outcome.artifactLocation}\nDelivered channels: ${outcome.channelsDelivered.join(', ')}`,
    );
    if (outcome.channelErrors.length > 0) {
      console.error('Channel delivery warnings:', outcome.channelErrors);
    }
    return;
  }

  if (command === 'run') {
    const target = typeof flags['workflow'] === 'string' ? flags['workflow'] : 'all';
    const targets =
      target === 'all'
        ? WORKFLOW_REGISTRY.map((w) => w.id)
        : [resolveWorkflowHandler(target).workflowId];

    for (const wfId of targets) {
      try {
        const result = await bundle.orchestrator.runWorkflow(wfId);
        console.log(
          `[${wfId}] scanned=${result.itemsScanned} organized=${result.itemsOrganized} skippedBudget=${result.skippedDueToBudget} effectiveSpend=$${result.postRunLedger.effectiveSpendUsd.toFixed(4)}`,
        );
        for (const line of result.summaryActions) {
          console.log(`   -> ${line}`);
        }
      } catch (err) {
        console.error(
          `[${wfId}] FAILED: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (targets.length === 1) {
          process.exitCode = 1;
        }
      }
    }
    return;
  }

  if (command === 'dashboard') {
    await bundle.orchestrator.ensureInitialized();
    const server = createDashboardServer(bundle);
    const port = bundle.config.dashboardPort;
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : 0;
      console.log(
        `AzureReUpper Control Plane Dashboard listening on http://127.0.0.1:${boundPort} (storageMode=${bundle.storageMode})`,
      );
    });
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
