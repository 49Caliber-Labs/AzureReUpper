import type { AiInferenceClient } from '../clients/aiFoundryClient.js';
import type { ArmControlClient } from '../clients/azureArmClient.js';
import type { StorageWorkspaceClient } from '../clients/blobWorkspaceClient.js';
import type { StateStore } from '../clients/storageStateStore.js';
import type { AppConfig } from '../config/env.js';
import {
  WORKFLOW_REGISTRY,
  type CampaignState,
  type DailyStatusReport,
  type EnforcementSummary,
  type UsageIncrement,
  type WorkflowDailyLedger,
  type WorkflowExecutionResult,
  type WorkflowId,
  type WorkflowPersistentState,
} from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';
import {
  applyExecutionToLedger,
  calculateUsageCostUsd,
  createEmptyDailyLedger,
  evaluateDailyBudgetThresholds,
} from './costMeter.js';

export function formatDateUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function computeCampaignDayNumber(startDateUtc: string, currentDateUtc: string): number {
  const startMs = Date.parse(`${startDateUtc}T00:00:00.000Z`);
  const currMs = Date.parse(`${currentDateUtc}T00:00:00.000Z`);
  if (Number.isNaN(startMs) || Number.isNaN(currMs)) {
    return 1;
  }
  const diffDays = Math.floor((currMs - startMs) / 86_400_000);
  return Math.max(1, diffDays + 1);
}

export interface OrchestratorDependencies {
  readonly config: AppConfig;
  readonly stateStore: StateStore;
  readonly arm?: ArmControlClient;
  readonly storage?: StorageWorkspaceClient;
  readonly ai?: AiInferenceClient;
}

export class CampaignOrchestrator {
  private readonly config: AppConfig;
  private readonly stateStore: StateStore;
  private readonly arm?: ArmControlClient;
  private readonly storage?: StorageWorkspaceClient;
  private readonly ai?: AiInferenceClient;

  constructor(deps: OrchestratorDependencies) {
    this.config = deps.config;
    this.stateStore = deps.stateStore;
    this.arm = deps.arm;
    this.storage = deps.storage;
    this.ai = deps.ai;
  }

  public async ensureInitialized(nowUtc = new Date()): Promise<CampaignState> {
    await this.stateStore.initialize();
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    let campaign = await this.stateStore.getCampaignState();
    if (!campaign) {
      campaign = {
        campaignId: `${this.config.resourcePrefix}-${this.config.campaignStartDateUtc}`,
        startDateUtc: this.config.campaignStartDateUtc,
        targetDays: this.config.campaignDays,
        currentDayNumber: computeCampaignDayNumber(this.config.campaignStartDateUtc, dateUtc),
        activeStreakDays: 1,
        lastEvaluatedDateUtc: dateUtc,
        cumulativeWorkerSpendUsd: 0,
        cumulativeControlPlaneSpendUsd: 0,
        cumulativeTotalSpendUsd: 0,
        globalCapUsd: this.config.globalCampaignCapUsd,
        dailyTargetFloorUsd: this.config.dailyTargetFloorUsd,
        dailyHardLimitUsd: this.config.dailyHardLimitUsd,
        dailySoftLimitUsd: this.config.dailySoftLimitUsd,
        campaignCompleted: false,
        haltedByGlobalCap: false,
        updatedAtUtc: nowIso,
      };
      await this.stateStore.saveCampaignState(campaign);
    } else if (
      campaign.dailyTargetFloorUsd !== this.config.dailyTargetFloorUsd ||
      campaign.dailyHardLimitUsd !== this.config.dailyHardLimitUsd ||
      campaign.dailySoftLimitUsd !== this.config.dailySoftLimitUsd ||
      campaign.globalCapUsd !== this.config.globalCampaignCapUsd
    ) {
      // Keep persisted campaign thresholds synchronized when operator updates min/max settings
      campaign.dailyTargetFloorUsd = this.config.dailyTargetFloorUsd;
      campaign.dailyHardLimitUsd = this.config.dailyHardLimitUsd;
      campaign.dailySoftLimitUsd = this.config.dailySoftLimitUsd;
      campaign.globalCapUsd = this.config.globalCampaignCapUsd;
      campaign.updatedAtUtc = nowIso;
      await this.stateStore.saveCampaignState(campaign);
    }

    for (const def of WORKFLOW_REGISTRY) {
      const existing = await this.stateStore.getWorkflowState(def.id);
      if (!existing) {
        const wfState: WorkflowPersistentState = {
          workflowId: def.id,
          resourceGroupName: this.config.workerResourceGroup(def.id),
          functionAppName: this.config.workerFunctionAppName(def.id),
          status: 'ACTIVE',
          lastStartedDateUtc: dateUtc,
          consecutiveDaysActive: 1,
          totalLifetimeRuns: 0,
          totalLifetimeItemsOrganized: 0,
          totalLifetimeSpendUsd: 0,
          updatedAtUtc: nowIso,
        };
        await this.stateStore.saveWorkflowState(wfState);
      }

      const ledger = await this.stateStore.getDailyLedger(dateUtc, def.id);
      if (!ledger) {
        const currentState =
          existing ?? (await this.stateStore.getWorkflowState(def.id))!;
        const freshLedger = createEmptyDailyLedger(def.id, dateUtc);
        if (
          currentState.status === 'HALTED_GLOBAL_CAP' ||
          currentState.status === 'COMPLETED_60_DAY_CAMPAIGN' ||
          currentState.status === 'PAUSED_MANUAL'
        ) {
          freshLedger.status = currentState.status;
        } else if (
          currentState.status === 'STOPPED_DAILY_BUDGET' &&
          currentState.lastStoppedDateUtc === dateUtc
        ) {
          freshLedger.status = 'STOPPED_DAILY_BUDGET';
        }
        await this.stateStore.saveDailyLedger(freshLedger);
      }
    }

    return campaign;
  }

  /**
   * Runs at 00:05 UTC daily (or automatically on day transition) to re-enable workflows
   * that completed their [$1.03, $1.10] daily window on the PREVIOUS UTC day.
   */
  public async rearmForNewUtcDay(nowUtc = new Date()): Promise<{
    rearmedWorkflows: WorkflowId[];
    campaignCompletedNow: boolean;
    campaignDay: number;
  }> {
    const campaign = await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();
    const campaignDay = computeCampaignDayNumber(campaign.startDateUtc, dateUtc);

    if (campaign.haltedByGlobalCap || campaign.campaignCompleted) {
      return {
        rearmedWorkflows: [],
        campaignCompletedNow: false,
        campaignDay,
      };
    }

    if (campaignDay > campaign.targetDays) {
      for (const def of WORKFLOW_REGISTRY) {
        const wfState = await this.stateStore.getWorkflowState(def.id);
        if (wfState && wfState.status !== 'COMPLETED_60_DAY_CAMPAIGN') {
          if (this.arm) {
            await this.arm.stopFunctionApp(
              wfState.resourceGroupName,
              wfState.functionAppName,
            );
          }
          wfState.status = 'COMPLETED_60_DAY_CAMPAIGN';
          wfState.lastStoppedDateUtc = dateUtc;
          wfState.updatedAtUtc = nowIso;
          await this.stateStore.saveWorkflowState(wfState);
        }
        const ledger =
          (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
          createEmptyDailyLedger(def.id, dateUtc);
        ledger.status = 'COMPLETED_60_DAY_CAMPAIGN';
        await this.stateStore.saveDailyLedger(ledger);
      }

      campaign.currentDayNumber = campaign.targetDays;
      campaign.campaignCompleted = true;
      campaign.lastEvaluatedDateUtc = dateUtc;
      campaign.updatedAtUtc = nowIso;
      await this.stateStore.saveCampaignState(campaign);

      return {
        rearmedWorkflows: [],
        campaignCompletedNow: true,
        campaignDay: campaign.targetDays,
      };
    }

    const isNewEvaluatedDay = campaign.lastEvaluatedDateUtc !== dateUtc;
    const rearmedWorkflows: WorkflowId[] = [];

    for (const def of WORKFLOW_REGISTRY) {
      const wfState = await this.stateStore.getWorkflowState(def.id);
      if (!wfState) continue;

      if (
        wfState.status === 'STOPPED_DAILY_BUDGET' &&
        wfState.lastStoppedDateUtc !== dateUtc
      ) {
        if (this.arm) {
          await this.arm.startFunctionApp(
            wfState.resourceGroupName,
            wfState.functionAppName,
          );
        }
        wfState.status = 'ACTIVE';
        wfState.lastStartedDateUtc = dateUtc;
        wfState.consecutiveDaysActive += 1;
        wfState.updatedAtUtc = nowIso;
        await this.stateStore.saveWorkflowState(wfState);

        const ledger =
          (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
          createEmptyDailyLedger(def.id, dateUtc);
        ledger.status = 'ACTIVE';
        ledger.recentActions.push(
          `Re-armed at ${nowIso} for Campaign Day ${campaignDay}/${campaign.targetDays}.`,
        );
        await this.stateStore.saveDailyLedger(ledger);
        rearmedWorkflows.push(def.id);
      } else if (isNewEvaluatedDay && wfState.status === 'ACTIVE') {
        wfState.consecutiveDaysActive += 1;
        wfState.updatedAtUtc = nowIso;
        await this.stateStore.saveWorkflowState(wfState);
      }
    }

    if (isNewEvaluatedDay) {
      campaign.activeStreakDays += 1;
      campaign.lastEvaluatedDateUtc = dateUtc;
    }
    campaign.currentDayNumber = campaignDay;
    campaign.updatedAtUtc = nowIso;
    await this.stateStore.saveCampaignState(campaign);

    return {
      rearmedWorkflows,
      campaignCompletedNow: false,
      campaignDay,
    };
  }

  /**
   * Executes a single workflow's primary cleaning pass AND, if dailyTargetFloorUsd > 0,
   * runs bounded AI Foundry governance dossier synthesis passes in this workflow's isolated RG
   * until daily spend lands cleanly inside [$1.03 floor, $1.10 hard cap], then stops for the UTC day.
   */
  public async runWorkflow(
    workflowId: WorkflowId,
    nowUtc = new Date(),
  ): Promise<WorkflowExecutionResult> {
    const tickWallStartMs = Date.now();
    await this.rearmForNewUtcDay(nowUtc);
    const campaign = await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    const wfState = (await this.stateStore.getWorkflowState(workflowId))!;
    let ledger =
      (await this.stateStore.getDailyLedger(dateUtc, workflowId)) ??
      createEmptyDailyLedger(workflowId, dateUtc);

    if (
      campaign.haltedByGlobalCap ||
      campaign.campaignCompleted ||
      wfState.status !== 'ACTIVE' ||
      ledger.status !== 'ACTIVE'
    ) {
      return {
        workflowId,
        dateUtc,
        skippedDueToBudget: true,
        itemsScanned: 0,
        itemsOrganized: 0,
        bytesProcessed: 0,
        summaryActions: [
          `Skipped execution: workflow status is ${wfState.status} (daily effective spend $${ledger.effectiveSpendUsd.toFixed(4)}).`,
        ],
        usage: {},
        postRunLedger: ledger,
      };
    }

    const preCheck = evaluateDailyBudgetThresholds(
      ledger,
      this.config.dailySoftLimitUsd,
      this.config.dailyHardLimitUsd,
      this.config.dailyTargetFloorUsd,
    );
    if (preCheck.shouldStop) {
      await this.tripDailyCircuitBreaker(
        wfState,
        ledger,
        preCheck.reason ?? 'Daily budget target reached prior to execution',
        nowIso,
      );
      return {
        workflowId,
        dateUtc,
        skippedDueToBudget: true,
        itemsScanned: 0,
        itemsOrganized: 0,
        bytesProcessed: 0,
        summaryActions: [preCheck.reason ?? 'Stopped prior to run'],
        usage: {},
        postRunLedger: ledger,
      };
    }

    const handler = resolveWorkflowHandler(workflowId);
    const definition = WORKFLOW_REGISTRY.find((d) => d.id === workflowId)!;

    try {
      const output = await handler.execute({
        config: this.config,
        dateUtc,
        nowUtc,
        dryRun: this.config.dryRun,
        storage: this.storage,
        arm: this.arm,
        ai: this.ai,
        startingLedger: ledger,
        canAffordIncrement: (usageSoFar: UsageIncrement) => {
          const delta = calculateUsageCostUsd(usageSoFar, this.config.pricing);
          const projected = ledger.estimatedSpendUsd + delta;
          return (
            projected < this.config.dailySoftLimitUsd &&
            Math.max(projected, ledger.actualReportedSpendUsd) <
              this.config.dailyHardLimitUsd
          );
        },
      });

      let totalItemsScanned = output.itemsScanned;
      let totalItemsOrganized = output.itemsOrganized;
      let totalBytesProcessed = output.bytesProcessed;
      const combinedSummaryActions = [...output.summaryActions];

      let accumulatedUsage: UsageIncrement = { ...output.usage };
      const primaryCostUsd = calculateUsageCostUsd(output.usage, this.config.pricing);

      ledger = applyExecutionToLedger(ledger, {
        usage: output.usage,
        itemsScanned: output.itemsScanned,
        itemsOrganized: output.itemsOrganized,
        bytesProcessed: output.bytesProcessed,
        summaryActions: output.summaryActions,
        pricing: this.config.pricing,
        nowIsoUtc: nowIso,
      });

      wfState.totalLifetimeRuns += 1;
      wfState.totalLifetimeItemsOrganized += output.itemsOrganized;
      wfState.totalLifetimeSpendUsd = Number(
        (wfState.totalLifetimeSpendUsd + primaryCostUsd).toFixed(6),
      );
      wfState.updatedAtUtc = nowIso;

      campaign.cumulativeWorkerSpendUsd = Number(
        (campaign.cumulativeWorkerSpendUsd + primaryCostUsd).toFixed(6),
      );
      campaign.cumulativeTotalSpendUsd = Number(
        (
          campaign.cumulativeWorkerSpendUsd + campaign.cumulativeControlPlaneSpendUsd
        ).toFixed(6),
      );
      campaign.updatedAtUtc = nowIso;

      await this.stateStore.saveDailyLedger(ledger);
      await this.stateStore.saveWorkflowState(wfState);
      await this.stateStore.saveCampaignState(campaign);

      // Active Floor-to-Ceiling Pacing Loop:
      // Drives dedicated RG Azure AI Foundry synthesis until daily spend clears dailyTargetFloorUsd ($1.03)
      // while strictly guarding beneath dailySoftLimitUsd ($1.06) and dailyHardLimitUsd ($1.10).
      if (
        !this.config.dryRun &&
        this.ai &&
        this.config.dailyTargetFloorUsd > 0 &&
        this.config.maxPacingPassesPerTick > 0 &&
        ledger.effectiveSpendUsd < this.config.dailyTargetFloorUsd &&
        campaign.cumulativeTotalSpendUsd < this.config.globalCampaignCapUsd
      ) {
        let pacingPasses = 0;
        let totalControlsGenerated = 0;
        let lastDossierJson = '';

        // Stay well within the 9.5m Function timeout (max 5.5m wall-clock per tick)
        const maxTickWallMs = 330_000;

        while (
          pacingPasses < this.config.maxPacingPassesPerTick &&
          ledger.effectiveSpendUsd < this.config.dailyTargetFloorUsd &&
          ledger.estimatedSpendUsd < this.config.dailySoftLimitUsd &&
          campaign.cumulativeTotalSpendUsd < this.config.globalCampaignCapUsd &&
          Date.now() - tickWallStartMs < maxTickWallMs
        ) {
          pacingPasses += 1;
          const dossier = await this.ai.synthesizeDeepGovernanceDossier({
            workflowId,
            displayName: definition.displayName,
            dateUtc,
            passNumber: ledger.runsCount * 100 + pacingPasses,
            telemetrySnapshot: JSON.stringify({
              workflowId,
              dateUtc,
              itemsScanned: totalItemsScanned,
              itemsOrganized: totalItemsOrganized,
              recentActions: combinedSummaryActions.slice(-4),
              currentDailySpendUsd: ledger.effectiveSpendUsd,
              targetFloorUsd: this.config.dailyTargetFloorUsd,
            }),
          });

          const passUsage: UsageIncrement = {
            functionExecutions: 0,
            aiPromptTokens: dossier.usage.promptTokens,
            aiCachedPromptTokens: dossier.usage.cachedPromptTokens,
            aiCompletionTokens: dossier.usage.completionTokens,
            storageWriteOps: 0,
          };

          const passCostUsd = calculateUsageCostUsd(passUsage, this.config.pricing);
          const controlsCount = dossier.controls.length;
          totalControlsGenerated += controlsCount;
          totalItemsOrganized += controlsCount;
          lastDossierJson = JSON.stringify(dossier, null, 2);

          ledger = applyExecutionToLedger(ledger, {
            usage: passUsage,
            itemsScanned: controlsCount,
            itemsOrganized: controlsCount,
            bytesProcessed: Buffer.byteLength(lastDossierJson, 'utf8'),
            summaryActions: [],
            pricing: this.config.pricing,
            nowIsoUtc: new Date().toISOString(),
          });

          accumulatedUsage = {
            ...accumulatedUsage,
            aiPromptTokens:
              (accumulatedUsage.aiPromptTokens ?? 0) + dossier.usage.promptTokens,
            aiCachedPromptTokens:
              (accumulatedUsage.aiCachedPromptTokens ?? 0) +
              dossier.usage.cachedPromptTokens,
            aiCompletionTokens:
              (accumulatedUsage.aiCompletionTokens ?? 0) +
              dossier.usage.completionTokens,
          };

          wfState.totalLifetimeItemsOrganized += controlsCount;
          wfState.totalLifetimeSpendUsd = Number(
            (wfState.totalLifetimeSpendUsd + passCostUsd).toFixed(6),
          );
          campaign.cumulativeWorkerSpendUsd = Number(
            (campaign.cumulativeWorkerSpendUsd + passCostUsd).toFixed(6),
          );
          campaign.cumulativeTotalSpendUsd = Number(
            (
              campaign.cumulativeWorkerSpendUsd +
              campaign.cumulativeControlPlaneSpendUsd
            ).toFixed(6),
          );

          // Persist after every pass so real-time meter is crash-proof
          await this.stateStore.saveDailyLedger(ledger);
          await this.stateStore.saveWorkflowState(wfState);
          await this.stateStore.saveCampaignState(campaign);
        }

        if (pacingPasses > 0) {
          if (this.storage && lastDossierJson.length > 0) {
            const container = this.config.targetContainers[0] ?? 'exports';
            const dossierPath = `azurereupper-manifests/dossiers/${dateUtc}/${workflowId}-latest.json`;
            await this.storage.writeBufferBlob(
              container,
              dossierPath,
              Buffer.from(lastDossierJson, 'utf8'),
              'application/json',
              {
                workflow: workflowId,
                passes: String(pacingPasses),
                controls: String(totalControlsGenerated),
              },
            );
          }
          const pacingLine = `Synthesized ${pacingPasses} AI governance dossiers (${totalControlsGenerated} controls); daily spend now $${ledger.effectiveSpendUsd.toFixed(4)} / [$${this.config.dailyTargetFloorUsd.toFixed(2)}-$${this.config.dailyHardLimitUsd.toFixed(2)}].`;
          combinedSummaryActions.push(pacingLine);
          ledger.recentActions = [...ledger.recentActions, pacingLine].slice(-12);
          await this.stateStore.saveDailyLedger(ledger);
        }
      }

      const postCheck = evaluateDailyBudgetThresholds(
        ledger,
        this.config.dailySoftLimitUsd,
        this.config.dailyHardLimitUsd,
        this.config.dailyTargetFloorUsd,
      );
      if (postCheck.shouldStop) {
        await this.tripDailyCircuitBreaker(
          wfState,
          ledger,
          postCheck.reason ?? 'Daily [$1.03, $1.10] target reached',
          new Date().toISOString(),
        );
      }

      if (campaign.cumulativeTotalSpendUsd >= this.config.globalCampaignCapUsd) {
        await this.tripGlobalKillSwitch(
          campaign,
          dateUtc,
          new Date().toISOString(),
          `Global campaign spend ($${campaign.cumulativeTotalSpendUsd.toFixed(2)}) reached cap ($${this.config.globalCampaignCapUsd.toFixed(2)})`,
        );
      }

      return {
        workflowId,
        dateUtc,
        skippedDueToBudget: false,
        itemsScanned: totalItemsScanned,
        itemsOrganized: totalItemsOrganized,
        bytesProcessed: totalBytesProcessed,
        summaryActions: combinedSummaryActions,
        usage: accumulatedUsage,
        postRunLedger: ledger,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ledger.lastError = msg;
      ledger.recentActions = [...ledger.recentActions, `ERROR: ${msg}`].slice(-12);
      await this.stateStore.saveDailyLedger(ledger);
      throw err;
    }
  }

  /**
   * 15-minute Cost Management actual-spend reconciliation & individual Function App shutdown engine.
   */
  public async enforceBudgets(nowUtc = new Date()): Promise<EnforcementSummary> {
    await this.rearmForNewUtcDay(nowUtc);
    const campaign = await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    const dayStartIso = `${dateUtc}T00:00:00Z`;
    const dayEndIso = `${dateUtc}T23:59:59Z`;
    const campaignStartIso = `${campaign.startDateUtc}T00:00:00Z`;

    let costApiAvailable = false;
    let dailyRgCosts = new Map<string, number>();
    let lifetimeRgCosts = new Map<string, number>();

    if (this.arm) {
      try {
        dailyRgCosts = await this.arm.querySubscriptionCostByResourceGroupUsd(
          dayStartIso,
          dayEndIso,
        );
        lifetimeRgCosts = await this.arm.querySubscriptionCostByResourceGroupUsd(
          campaignStartIso,
          dayEndIso,
        );
        costApiAvailable = true;
      } catch {
        costApiAvailable = false;
      }
    }

    const ctrlRgLower = this.config.controlPlaneResourceGroup.toLowerCase();
    const controlPlaneDailySpendUsd = Number(
      (dailyRgCosts.get(ctrlRgLower) ?? 0).toFixed(6),
    );

    if (costApiAvailable) {
      let actualWorkerLifetimeSum = 0;
      for (const def of WORKFLOW_REGISTRY) {
        const rgLower = this.config.workerResourceGroup(def.id).toLowerCase();
        actualWorkerLifetimeSum += lifetimeRgCosts.get(rgLower) ?? 0;
      }
      const actualCtrlLifetime = lifetimeRgCosts.get(ctrlRgLower) ?? 0;

      campaign.cumulativeWorkerSpendUsd = Number(
        Math.max(campaign.cumulativeWorkerSpendUsd, actualWorkerLifetimeSum).toFixed(6),
      );
      campaign.cumulativeControlPlaneSpendUsd = Number(
        Math.max(campaign.cumulativeControlPlaneSpendUsd, actualCtrlLifetime).toFixed(6),
      );
      campaign.cumulativeTotalSpendUsd = Number(
        (
          campaign.cumulativeWorkerSpendUsd + campaign.cumulativeControlPlaneSpendUsd
        ).toFixed(6),
      );
      campaign.updatedAtUtc = nowIso;
      await this.stateStore.saveCampaignState(campaign);
    }

    const workflowsStoppedNow: WorkflowId[] = [];
    const workflowsAlreadyStopped: WorkflowId[] = [];
    const workflowsActive: WorkflowId[] = [];
    const ledgerSnapshot: WorkflowDailyLedger[] = [];

    if (
      !campaign.haltedByGlobalCap &&
      campaign.cumulativeTotalSpendUsd >= this.config.globalCampaignCapUsd
    ) {
      await this.tripGlobalKillSwitch(
        campaign,
        dateUtc,
        nowIso,
        `Cumulative 60-day spend ($${campaign.cumulativeTotalSpendUsd.toFixed(2)}) reached global ceiling ($${this.config.globalCampaignCapUsd.toFixed(2)})`,
      );
    }

    for (const def of WORKFLOW_REGISTRY) {
      const wfState = (await this.stateStore.getWorkflowState(def.id))!;
      const ledger =
        (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
        createEmptyDailyLedger(def.id, dateUtc);

      const rgLower = wfState.resourceGroupName.toLowerCase();
      if (costApiAvailable && dailyRgCosts.has(rgLower)) {
        const reportedUsd = Number((dailyRgCosts.get(rgLower) ?? 0).toFixed(6));
        ledger.actualReportedSpendUsd = Math.max(
          ledger.actualReportedSpendUsd,
          reportedUsd,
        );
      }
      ledger.effectiveSpendUsd = Number(
        Math.max(ledger.estimatedSpendUsd, ledger.actualReportedSpendUsd).toFixed(6),
      );

      if (
        wfState.status === 'STOPPED_DAILY_BUDGET' ||
        wfState.status === 'HALTED_GLOBAL_CAP' ||
        wfState.status === 'COMPLETED_60_DAY_CAMPAIGN' ||
        wfState.status === 'PAUSED_MANUAL'
      ) {
        ledger.status = wfState.status;
        await this.stateStore.saveDailyLedger(ledger);
        workflowsAlreadyStopped.push(def.id);
        ledgerSnapshot.push(ledger);
        continue;
      }

      const evaluation = evaluateDailyBudgetThresholds(
        ledger,
        this.config.dailySoftLimitUsd,
        this.config.dailyHardLimitUsd,
        this.config.dailyTargetFloorUsd,
      );

      if (evaluation.shouldStop) {
        await this.tripDailyCircuitBreaker(
          wfState,
          ledger,
          evaluation.reason ?? 'Reached daily workflow target/cap',
          nowIso,
        );
        workflowsStoppedNow.push(def.id);
      } else {
        await this.stateStore.saveDailyLedger(ledger);
        workflowsActive.push(def.id);
      }

      ledgerSnapshot.push(ledger);
    }

    return {
      evaluatedAtUtc: nowIso,
      dateUtc,
      campaignDay: campaign.currentDayNumber,
      globalTotalSpendUsd: campaign.cumulativeTotalSpendUsd,
      controlPlaneDailySpendUsd,
      globalCapTripped: campaign.haltedByGlobalCap,
      costApiAvailable,
      workflowsStoppedNow,
      workflowsAlreadyStopped,
      workflowsActive,
      ledgerSnapshot,
    };
  }

  public async buildDailyStatusReport(nowUtc = new Date()): Promise<DailyStatusReport> {
    const enforcement = await this.enforceBudgets(nowUtc);
    const campaign = (await this.stateStore.getCampaignState())!;

    const workerDailySum = enforcement.ledgerSnapshot.reduce(
      (acc, l) => acc + l.effectiveSpendUsd,
      0,
    );
    const totalDailySpendUsd = Number(
      (workerDailySum + enforcement.controlPlaneDailySpendUsd).toFixed(6),
    );

    const avgDailySoFar =
      campaign.currentDayNumber > 0
        ? Math.max(campaign.cumulativeTotalSpendUsd, totalDailySpendUsd) /
          campaign.currentDayNumber
        : totalDailySpendUsd;
    const projected60DaySpendUsd = Number(
      (avgDailySoFar * campaign.targetDays).toFixed(2),
    );

    return {
      generatedAtUtc: nowUtc.toISOString(),
      reportDateUtc: enforcement.dateUtc,
      campaignDay: campaign.currentDayNumber,
      targetCampaignDays: campaign.targetDays,
      activeStreakDays: campaign.activeStreakDays,
      cumulativeTotalSpendUsd: campaign.cumulativeTotalSpendUsd,
      projected60DaySpendUsd,
      globalCapUsd: campaign.globalCapUsd,
      dailyTargetFloorUsd: campaign.dailyTargetFloorUsd,
      dailyHardLimitUsd: campaign.dailyHardLimitUsd,
      controlPlaneDailySpendUsd: enforcement.controlPlaneDailySpendUsd,
      totalDailySpendUsd,
      dryRunMode: this.config.dryRun,
      workflows: enforcement.ledgerSnapshot,
    };
  }

  private async tripDailyCircuitBreaker(
    wfState: WorkflowPersistentState,
    ledger: WorkflowDailyLedger,
    reason: string,
    nowIso: string,
  ): Promise<void> {
    if (this.arm) {
      await this.arm.stopFunctionApp(wfState.resourceGroupName, wfState.functionAppName);
    }
    wfState.status = 'STOPPED_DAILY_BUDGET';
    wfState.lastStoppedDateUtc = ledger.dateUtc;
    wfState.updatedAtUtc = nowIso;

    ledger.status = 'STOPPED_DAILY_BUDGET';
    ledger.budgetTrippedAtUtc = nowIso;
    ledger.budgetTripReason = reason;
    ledger.recentActions = [
      ...ledger.recentActions,
      `SHUTDOWN [Daily Band Guard]: ${reason}`,
    ].slice(-12);

    await this.stateStore.saveWorkflowState(wfState);
    await this.stateStore.saveDailyLedger(ledger);
  }

  private async tripGlobalKillSwitch(
    campaign: CampaignState,
    dateUtc: string,
    nowIso: string,
    reason: string,
  ): Promise<void> {
    campaign.haltedByGlobalCap = true;
    campaign.updatedAtUtc = nowIso;
    await this.stateStore.saveCampaignState(campaign);

    for (const def of WORKFLOW_REGISTRY) {
      const wfState = await this.stateStore.getWorkflowState(def.id);
      if (wfState) {
        if (this.arm) {
          await this.arm.stopFunctionApp(
            wfState.resourceGroupName,
            wfState.functionAppName,
          );
        }
        wfState.status = 'HALTED_GLOBAL_CAP';
        wfState.lastStoppedDateUtc = dateUtc;
        wfState.updatedAtUtc = nowIso;
        await this.stateStore.saveWorkflowState(wfState);
      }

      const ledger =
        (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
        createEmptyDailyLedger(def.id, dateUtc);
      ledger.status = 'HALTED_GLOBAL_CAP';
      ledger.budgetTrippedAtUtc = nowIso;
      ledger.budgetTripReason = reason;
      await this.stateStore.saveDailyLedger(ledger);
    }
  }
}
