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
        dailyHardLimitUsd: this.config.dailyHardLimitUsd,
        dailySoftLimitUsd: this.config.dailySoftLimitUsd,
        campaignCompleted: false,
        haltedByGlobalCap: false,
        updatedAtUtc: nowIso,
      };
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
   * that were shut down for hitting $1.00 on the PREVIOUS UTC day, maintaining the 60-day streak.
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

    // Check if the 60-day campaign window has concluded (e.g. Day 61)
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
   * Executes a single workflow with pre-run, mid-batch, and post-run $1/day budget circuit breakers.
   */
  public async runWorkflow(
    workflowId: WorkflowId,
    nowUtc = new Date(),
  ): Promise<WorkflowExecutionResult> {
    await this.rearmForNewUtcDay(nowUtc);
    const campaign = await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    const wfState = (await this.stateStore.getWorkflowState(workflowId))!;
    let ledger =
      (await this.stateStore.getDailyLedger(dateUtc, workflowId)) ??
      createEmptyDailyLedger(workflowId, dateUtc);

    // Pre-execution gate: block immediately if campaign halted/completed or daily budget already tripped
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
    );
    if (preCheck.shouldStop) {
      await this.tripDailyCircuitBreaker(
        wfState,
        ledger,
        preCheck.reason ?? 'Daily budget cap reached prior to execution',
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

      const incrementUsd = calculateUsageCostUsd(output.usage, this.config.pricing);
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
        (wfState.totalLifetimeSpendUsd + incrementUsd).toFixed(6),
      );
      wfState.updatedAtUtc = nowIso;

      campaign.cumulativeWorkerSpendUsd = Number(
        (campaign.cumulativeWorkerSpendUsd + incrementUsd).toFixed(6),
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

      // Post-execution gate: immediately trip circuit breaker if this run crossed threshold
      const postCheck = evaluateDailyBudgetThresholds(
        ledger,
        this.config.dailySoftLimitUsd,
        this.config.dailyHardLimitUsd,
      );
      if (postCheck.shouldStop) {
        await this.tripDailyCircuitBreaker(
          wfState,
          ledger,
          postCheck.reason ?? 'Daily budget cap reached post-execution',
          nowIso,
        );
      }

      if (campaign.cumulativeTotalSpendUsd >= this.config.globalCampaignCapUsd) {
        await this.tripGlobalKillSwitch(
          campaign,
          dateUtc,
          nowIso,
          `Global campaign spend ($${campaign.cumulativeTotalSpendUsd.toFixed(2)}) reached cap ($${this.config.globalCampaignCapUsd.toFixed(2)})`,
        );
      }

      return {
        workflowId,
        dateUtc,
        skippedDueToBudget: false,
        itemsScanned: output.itemsScanned,
        itemsOrganized: output.itemsOrganized,
        bytesProcessed: output.bytesProcessed,
        summaryActions: output.summaryActions,
        usage: output.usage,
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
   * Retains stopped states safely if Azure Cost Management API is throttled or delayed.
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
        // State retention policy: never restart stopped services when Cost Management is unreachable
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

      // Reconcile upward with actual Azure Cost Management numbers while preserving higher real-time meters if Cost API lags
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

    // Global <$500 ($450 default) cap check first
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
      );

      if (evaluation.shouldStop) {
        await this.tripDailyCircuitBreaker(
          wfState,
          ledger,
          evaluation.reason ?? 'Exceeded daily $1.00 workflow threshold',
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
      `SHUTDOWN [$1/day Guard]: ${reason}`,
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
