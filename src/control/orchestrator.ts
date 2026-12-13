import type { AiInferenceClient } from '../clients/aiFoundryClient.js';
import type { ArmControlClient } from '../clients/azureArmClient.js';
import type { StorageWorkspaceClient } from '../clients/blobWorkspaceClient.js';
import type { StateStore } from '../clients/storageStateStore.js';
import type { AppConfig } from '../config/env.js';
import {
  WORKFLOW_REGISTRY,
  passesForIntensity,
  type CampaignState,
  type DailySpendHistoryEntry,
  type DailyStatusReport,
  type EnforcementSummary,
  type UsageIncrement,
  type WorkflowDailyLedger,
  type WorkflowExecutionResult,
  type WorkflowId,
  type WorkflowIntensityProfile,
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

export interface WorkflowEffectiveBounds {
  readonly enabled: boolean;
  readonly floorUsd: number;
  readonly softUsd: number;
  readonly capUsd: number;
  readonly maxPassesPerTick: number;
  readonly intensityProfile: WorkflowIntensityProfile;
}

export interface WorkflowPolicyPatch {
  readonly enabled?: boolean;
  readonly customDailyFloorUsd?: number;
  readonly customDailyCapUsd?: number;
  readonly intensityProfile?: WorkflowIntensityProfile;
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

  public resolveWorkflowBounds(wfState: WorkflowPersistentState): WorkflowEffectiveBounds {
    const enabled = wfState.enabled !== false;
    const capUsd =
      typeof wfState.customDailyCapUsd === 'number' && wfState.customDailyCapUsd > 0
        ? wfState.customDailyCapUsd
        : this.config.dailyHardLimitUsd;
    const rawFloor =
      typeof wfState.customDailyFloorUsd === 'number' && wfState.customDailyFloorUsd >= 0
        ? wfState.customDailyFloorUsd
        : this.config.dailyTargetFloorUsd;
    const floorUsd = Math.min(rawFloor, capUsd);
    const softUsd =
      floorUsd > 0
        ? Math.min(capUsd, Number(((floorUsd + capUsd) / 2).toFixed(4)))
        : Math.min(capUsd, this.config.dailySoftLimitUsd);
    const intensityProfile: WorkflowIntensityProfile =
      wfState.intensityProfile ?? 'balanced';
    const maxPassesPerTick = passesForIntensity(
      intensityProfile,
      this.config.maxPacingPassesPerTick,
    );

    return {
      enabled,
      floorUsd,
      softUsd,
      capUsd,
      maxPassesPerTick,
      intensityProfile,
    };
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
        const defaultProfile: WorkflowIntensityProfile =
          def.billableYieldTier === 'HIGH-YIELD AI' ? 'high-yield' : 'balanced';
        const wfState: WorkflowPersistentState = {
          workflowId: def.id,
          resourceGroupName: this.config.workerResourceGroup(def.id),
          functionAppName: this.config.workerFunctionAppName(def.id),
          status: 'ACTIVE',
          enabled: true,
          customDailyFloorUsd: this.config.dailyTargetFloorUsd,
          customDailyCapUsd: this.config.dailyHardLimitUsd,
          intensityProfile: defaultProfile,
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
          currentState.enabled === false ||
          currentState.status === 'PAUSED_MANUAL'
        ) {
          freshLedger.status = 'PAUSED_MANUAL';
        } else if (
          currentState.status === 'HALTED_GLOBAL_CAP' ||
          currentState.status === 'COMPLETED_60_DAY_CAMPAIGN'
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
   * Compiles permanent, race-free multi-day totals directly from all rows in AzureReUpperDailyLedger.
   */
  public async compileAllTimeLedgerHistory(): Promise<{
    compiledWorkerTotalUsd: number;
    historyByDate: DailySpendHistoryEntry[];
    perWorkflowTotals: Map<
      WorkflowId,
      { spendUsd: number; runs: number; organized: number }
    >;
  }> {
    const allLedgers = await this.stateStore.listAllDailyLedgers();
    const byDate = new Map<
      string,
      { spend: number; runs: number; org: number; met: number }
    >();
    const perWf = new Map<
      WorkflowId,
      { spendUsd: number; runs: number; organized: number }
    >();
    let compiledWorkerTotalUsd = 0;

    for (const row of allLedgers) {
      const eff = Math.max(
        row.effectiveSpendUsd ?? 0,
        row.estimatedSpendUsd ?? 0,
        row.actualReportedSpendUsd ?? 0,
      );
      compiledWorkerTotalUsd += eff;

      const dBucket = byDate.get(row.dateUtc) ?? {
        spend: 0,
        runs: 0,
        org: 0,
        met: 0,
      };
      dBucket.spend += eff;
      dBucket.runs += row.runsCount ?? 0;
      dBucket.org += row.itemsOrganized ?? 0;
      if (row.status === 'STOPPED_DAILY_BUDGET' || eff >= 1.0) {
        dBucket.met += 1;
      }
      byDate.set(row.dateUtc, dBucket);

      const wBucket = perWf.get(row.workflowId) ?? {
        spendUsd: 0,
        runs: 0,
        organized: 0,
      };
      wBucket.spendUsd += eff;
      wBucket.runs += row.runsCount ?? 0;
      wBucket.organized += row.itemsOrganized ?? 0;
      perWf.set(row.workflowId, wBucket);
    }

    const historyByDate: DailySpendHistoryEntry[] = Array.from(byDate.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([dateUtc, v]) => ({
        dateUtc,
        workflowSpendUsd: Number(v.spend.toFixed(4)),
        runsCount: v.runs,
        itemsOrganized: v.org,
        workflowsMetTarget: v.met,
      }));

    return {
      compiledWorkerTotalUsd: Number(compiledWorkerTotalUsd.toFixed(6)),
      historyByDate,
      perWorkflowTotals: perWf,
    };
  }

  /**
   * Interactive operator power control for an individual workflow ('start', 'pause', 'stop_today').
   */
  public async setWorkflowPower(
    workflowId: WorkflowId,
    action: 'start' | 'pause' | 'stop_today',
    nowUtc = new Date(),
  ): Promise<WorkflowPersistentState> {
    await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    const wfState = (await this.stateStore.getWorkflowState(workflowId))!;
    const ledger =
      (await this.stateStore.getDailyLedger(dateUtc, workflowId)) ??
      createEmptyDailyLedger(workflowId, dateUtc);

    if (action === 'pause') {
      if (this.arm) {
        await this.arm.stopFunctionApp(wfState.resourceGroupName, wfState.functionAppName);
      }
      wfState.enabled = false;
      wfState.status = 'PAUSED_MANUAL';
      wfState.lastStoppedDateUtc = dateUtc;
      wfState.updatedAtUtc = nowIso;

      ledger.status = 'PAUSED_MANUAL';
      ledger.recentActions = [
        ...ledger.recentActions,
        `Manually PAUSED via Control Panel at ${nowIso}.`,
      ].slice(-12);
    } else if (action === 'stop_today') {
      if (this.arm) {
        await this.arm.stopFunctionApp(wfState.resourceGroupName, wfState.functionAppName);
      }
      wfState.status = 'STOPPED_DAILY_BUDGET';
      wfState.lastStoppedDateUtc = dateUtc;
      wfState.updatedAtUtc = nowIso;

      ledger.status = 'STOPPED_DAILY_BUDGET';
      ledger.budgetTrippedAtUtc = nowIso;
      ledger.budgetTripReason = 'Operator stopped runner for remainder of current UTC day (will re-arm at 00:05 UTC)';
      ledger.recentActions = [
        ...ledger.recentActions,
        `Stopped for today via Control Panel at ${nowIso}; auto-resumes 00:05 UTC.`,
      ].slice(-12);
    } else {
      // 'start'
      if (this.arm) {
        await this.arm.startFunctionApp(wfState.resourceGroupName, wfState.functionAppName);
      }
      wfState.enabled = true;
      wfState.status = 'ACTIVE';
      wfState.lastStartedDateUtc = dateUtc;
      wfState.updatedAtUtc = nowIso;

      ledger.status = 'ACTIVE';
      ledger.recentActions = [
        ...ledger.recentActions,
        `Started / Resumed via Control Panel at ${nowIso}.`,
      ].slice(-12);
    }

    await this.stateStore.saveWorkflowState(wfState);
    await this.stateStore.saveDailyLedger(ledger);
    return wfState;
  }

  /**
   * Updates per-workflow selection, daily min/max target band, and burn-rate intensity profile.
   */
  public async updateWorkflowPolicy(
    workflowId: WorkflowId,
    patch: WorkflowPolicyPatch,
    nowUtc = new Date(),
  ): Promise<WorkflowPersistentState> {
    await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    const wfState = (await this.stateStore.getWorkflowState(workflowId))!;
    const ledger =
      (await this.stateStore.getDailyLedger(dateUtc, workflowId)) ??
      createEmptyDailyLedger(workflowId, dateUtc);

    if (typeof patch.customDailyCapUsd === 'number') {
      if (patch.customDailyCapUsd <= 0 || patch.customDailyCapUsd > 20) {
        throw new Error('customDailyCapUsd must be between $0.05 and $20.00');
      }
      wfState.customDailyCapUsd = Number(patch.customDailyCapUsd.toFixed(2));
    }

    if (typeof patch.customDailyFloorUsd === 'number') {
      if (patch.customDailyFloorUsd < 0 || patch.customDailyFloorUsd > 20) {
        throw new Error('customDailyFloorUsd must be between $0.00 and $20.00');
      }
      wfState.customDailyFloorUsd = Number(patch.customDailyFloorUsd.toFixed(2));
    }

    const capCheck = wfState.customDailyCapUsd ?? this.config.dailyHardLimitUsd;
    const floorCheck = wfState.customDailyFloorUsd ?? this.config.dailyTargetFloorUsd;
    if (floorCheck > capCheck) {
      wfState.customDailyFloorUsd = capCheck;
    }

    if (patch.intensityProfile) {
      wfState.intensityProfile = patch.intensityProfile;
    }

    if (typeof patch.enabled === 'boolean') {
      wfState.enabled = patch.enabled;
      if (!patch.enabled) {
        if (this.arm) {
          await this.arm.stopFunctionApp(
            wfState.resourceGroupName,
            wfState.functionAppName,
          );
        }
        wfState.status = 'PAUSED_MANUAL';
        wfState.lastStoppedDateUtc = dateUtc;
        ledger.status = 'PAUSED_MANUAL';
      } else if (wfState.status === 'PAUSED_MANUAL') {
        if (this.arm) {
          await this.arm.startFunctionApp(
            wfState.resourceGroupName,
            wfState.functionAppName,
          );
        }
        wfState.status = 'ACTIVE';
        wfState.lastStartedDateUtc = dateUtc;
        ledger.status = 'ACTIVE';
      }
    }

    wfState.updatedAtUtc = nowIso;
    await this.stateStore.saveWorkflowState(wfState);
    await this.stateStore.saveDailyLedger(ledger);
    return wfState;
  }

  /**
   * Master power switch: 'start_selected' wakes all enabled workflows; 'pause_all' stops all 7 runners.
   */
  public async setAllWorkflowsPower(
    mode: 'start_selected' | 'pause_all',
    nowUtc = new Date(),
  ): Promise<WorkflowPersistentState[]> {
    await this.ensureInitialized(nowUtc);
    const out: WorkflowPersistentState[] = [];
    for (const def of WORKFLOW_REGISTRY) {
      const st = (await this.stateStore.getWorkflowState(def.id))!;
      if (mode === 'pause_all') {
        out.push(await this.setWorkflowPower(def.id, 'pause', nowUtc));
      } else if (st.enabled !== false) {
        out.push(await this.setWorkflowPower(def.id, 'start', nowUtc));
      } else {
        out.push(st);
      }
    }
    return out;
  }

  /**
   * Triggers an immediate execution tick on a specific workflow (remote Function App in Azure, or direct locally).
   */
  public async triggerWorkflowTick(
    workflowId: WorkflowId,
    nowUtc = new Date(),
  ): Promise<{ mode: 'remote-async' | 'local-sync'; detail: unknown }> {
    await this.ensureInitialized(nowUtc);
    const wfState = (await this.stateStore.getWorkflowState(workflowId))!;
    if (wfState.status === 'PAUSED_MANUAL' || wfState.enabled === false) {
      await this.setWorkflowPower(workflowId, 'start', nowUtc);
    }

    if (this.arm?.triggerFunctionAppTickAsync) {
      const dispatch = await this.arm.triggerFunctionAppTickAsync(
        wfState.resourceGroupName,
        wfState.functionAppName,
      );
      return { mode: 'remote-async', detail: dispatch };
    }

    const res = await this.runWorkflow(workflowId, nowUtc);
    return { mode: 'local-sync', detail: res };
  }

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

      // Respect manually paused / deselected workflows across day boundaries
      if (wfState.enabled === false || wfState.status === 'PAUSED_MANUAL') {
        continue;
      }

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
    const bounds = this.resolveWorkflowBounds(wfState);
    let ledger =
      (await this.stateStore.getDailyLedger(dateUtc, workflowId)) ??
      createEmptyDailyLedger(workflowId, dateUtc);

    if (
      !bounds.enabled ||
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
      bounds.softUsd,
      bounds.capUsd,
      bounds.floorUsd,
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
            projected < bounds.softUsd &&
            Math.max(projected, ledger.actualReportedSpendUsd) < bounds.capUsd
          );
        },
      });

      let totalItemsScanned = output.itemsScanned;
      let totalItemsOrganized = output.itemsOrganized;
      const totalBytesProcessed = output.bytesProcessed;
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

      // Save ONLY this workflow's isolated rows (eliminating cross-worker campaign overwrite races)
      await this.stateStore.saveDailyLedger(ledger);
      await this.stateStore.saveWorkflowState(wfState);

      if (
        !this.config.dryRun &&
        this.ai &&
        bounds.floorUsd > 0 &&
        bounds.maxPassesPerTick > 0 &&
        ledger.effectiveSpendUsd < bounds.floorUsd
      ) {
        let pacingPasses = 0;
        let totalControlsGenerated = 0;
        let lastDossierJson = '';
        const maxTickWallMs = 330_000;

        while (
          pacingPasses < bounds.maxPassesPerTick &&
          ledger.effectiveSpendUsd < bounds.floorUsd &&
          ledger.estimatedSpendUsd < bounds.softUsd &&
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
              intensityProfile: bounds.intensityProfile,
              itemsScanned: totalItemsScanned,
              itemsOrganized: totalItemsOrganized,
              recentActions: combinedSummaryActions.slice(-4),
              currentDailySpendUsd: ledger.effectiveSpendUsd,
              targetFloorUsd: bounds.floorUsd,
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
          wfState.updatedAtUtc = new Date().toISOString();

          await this.stateStore.saveDailyLedger(ledger);
          await this.stateStore.saveWorkflowState(wfState);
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
          const pacingLine = `Synthesized ${pacingPasses} AI dossiers (${totalControlsGenerated} controls, ${bounds.intensityProfile}); daily spend $${ledger.effectiveSpendUsd.toFixed(4)} / [$${bounds.floorUsd.toFixed(2)}-$${bounds.capUsd.toFixed(2)}].`;
          combinedSummaryActions.push(pacingLine);
          ledger.recentActions = [...ledger.recentActions, pacingLine].slice(-12);
          await this.stateStore.saveDailyLedger(ledger);
        }
      }

      const postCheck = evaluateDailyBudgetThresholds(
        ledger,
        bounds.softUsd,
        bounds.capUsd,
        bounds.floorUsd,
      );
      if (postCheck.shouldStop) {
        await this.tripDailyCircuitBreaker(
          wfState,
          ledger,
          postCheck.reason ?? 'Daily workflow target reached',
          new Date().toISOString(),
        );
      }

      // Recompile race-free all-time spend from all daily ledger rows
      const compiled = await this.compileAllTimeLedgerHistory();
      const latestCampaign = (await this.stateStore.getCampaignState()) ?? campaign;
      latestCampaign.cumulativeWorkerSpendUsd = Math.max(
        latestCampaign.cumulativeWorkerSpendUsd,
        compiled.compiledWorkerTotalUsd,
      );
      latestCampaign.cumulativeTotalSpendUsd = Number(
        (
          latestCampaign.cumulativeWorkerSpendUsd +
          latestCampaign.cumulativeControlPlaneSpendUsd
        ).toFixed(6),
      );
      latestCampaign.updatedAtUtc = new Date().toISOString();
      await this.stateStore.saveCampaignState(latestCampaign);

      if (latestCampaign.cumulativeTotalSpendUsd >= this.config.globalCampaignCapUsd) {
        await this.tripGlobalKillSwitch(
          latestCampaign,
          dateUtc,
          new Date().toISOString(),
          `Global campaign spend ($${latestCampaign.cumulativeTotalSpendUsd.toFixed(2)}) reached cap ($${this.config.globalCampaignCapUsd.toFixed(2)})`,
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

    const workflowsStoppedNow: WorkflowId[] = [];
    const workflowsAlreadyStopped: WorkflowId[] = [];
    const workflowsActive: WorkflowId[] = [];
    const ledgerSnapshot: WorkflowDailyLedger[] = [];

    // First update today's ledgers with any Azure Cost Management actuals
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
      await this.stateStore.saveDailyLedger(ledger);
    }

    // Recompile permanent multi-day total across ALL stored daily ledgers + Azure Cost Management lifetime actuals
    const compiled = await this.compileAllTimeLedgerHistory();
    let actualWorkerLifetimeSum = 0;
    if (costApiAvailable) {
      for (const def of WORKFLOW_REGISTRY) {
        const rgLower = this.config.workerResourceGroup(def.id).toLowerCase();
        actualWorkerLifetimeSum += lifetimeRgCosts.get(rgLower) ?? 0;
      }
      const actualCtrlLifetime = lifetimeRgCosts.get(ctrlRgLower) ?? 0;
      campaign.cumulativeControlPlaneSpendUsd = Number(
        Math.max(campaign.cumulativeControlPlaneSpendUsd, actualCtrlLifetime).toFixed(6),
      );
    }

    campaign.cumulativeWorkerSpendUsd = Number(
      Math.max(compiled.compiledWorkerTotalUsd, actualWorkerLifetimeSum).toFixed(6),
    );
    campaign.cumulativeTotalSpendUsd = Number(
      (
        campaign.cumulativeWorkerSpendUsd + campaign.cumulativeControlPlaneSpendUsd
      ).toFixed(6),
    );
    campaign.updatedAtUtc = nowIso;
    await this.stateStore.saveCampaignState(campaign);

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
      const bounds = this.resolveWorkflowBounds(wfState);
      const ledger =
        (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
        createEmptyDailyLedger(def.id, dateUtc);

      // Sync compiled lifetime metrics onto wfState for UI accuracy
      const wfCompiled = compiled.perWorkflowTotals.get(def.id);
      if (wfCompiled) {
        wfState.totalLifetimeSpendUsd = Number(
          Math.max(wfState.totalLifetimeSpendUsd, wfCompiled.spendUsd).toFixed(6),
        );
        wfState.totalLifetimeRuns = Math.max(wfState.totalLifetimeRuns, wfCompiled.runs);
        wfState.totalLifetimeItemsOrganized = Math.max(
          wfState.totalLifetimeItemsOrganized,
          wfCompiled.organized,
        );
        await this.stateStore.saveWorkflowState(wfState);
      }

      if (
        !bounds.enabled ||
        wfState.status === 'STOPPED_DAILY_BUDGET' ||
        wfState.status === 'HALTED_GLOBAL_CAP' ||
        wfState.status === 'COMPLETED_60_DAY_CAMPAIGN' ||
        wfState.status === 'PAUSED_MANUAL'
      ) {
        ledger.status = !bounds.enabled ? 'PAUSED_MANUAL' : wfState.status;
        await this.stateStore.saveDailyLedger(ledger);
        workflowsAlreadyStopped.push(def.id);
        ledgerSnapshot.push(ledger);
        continue;
      }

      const evaluation = evaluateDailyBudgetThresholds(
        ledger,
        bounds.softUsd,
        bounds.capUsd,
        bounds.floorUsd,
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
    const compiled = await this.compileAllTimeLedgerHistory();
    const workflowConfigs: WorkflowPersistentState[] = [];
    for (const def of WORKFLOW_REGISTRY) {
      const st = await this.stateStore.getWorkflowState(def.id);
      if (st) workflowConfigs.push(st);
    }

    const workerDailySum = enforcement.ledgerSnapshot.reduce(
      (acc, l) => acc + l.effectiveSpendUsd,
      0,
    );
    const totalDailySpendUsd = Number(
      (workerDailySum + enforcement.controlPlaneDailySpendUsd).toFixed(6),
    );

    // Project 60-day spend from enabled workflows' configured daily floor/target when Day 1 is still ramping
    const configuredDailyRunRate = workflowConfigs.reduce((acc, st) => {
      const b = this.resolveWorkflowBounds(st);
      return b.enabled ? acc + (b.floorUsd > 0 ? b.floorUsd : b.capUsd * 0.5) : acc;
    }, 0);

    const observedDailyAvg =
      campaign.currentDayNumber > 0
        ? Math.max(campaign.cumulativeTotalSpendUsd, totalDailySpendUsd) /
          campaign.currentDayNumber
        : totalDailySpendUsd;

    const effectiveDailyRate = Math.max(observedDailyAvg, configuredDailyRunRate);
    const projected60DaySpendUsd = Number(
      (effectiveDailyRate * campaign.targetDays).toFixed(2),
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
      workflowConfigs,
      dailyHistory: compiled.historyByDate,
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
