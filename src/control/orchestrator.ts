import crypto from 'node:crypto';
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

function summarizeErrorMessage(raw: string): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  return compact.length > 260 ? `${compact.slice(0, 257)}...` : compact;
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

  /**
   * Only the Control Plane Managed Identity holds Website Contributor to start/stop Function Apps.
   * Worker Function Apps only hold Reader + Tag Contributor and must never call ARM start/stop on themselves.
   */
  private canManageComputeApps(): boolean {
    return Boolean(this.arm && this.config.role !== 'worker');
  }

  private async safeStopApp(rg: string, appName: string): Promise<void> {
    if (!this.canManageComputeApps() || !this.arm) return;
    try {
      await this.arm.stopFunctionApp(rg, appName);
    } catch {
      // Non-fatal: Table Storage circuit breaker state already blocks further execution
    }
  }

  private async safeStartApp(rg: string, appName: string): Promise<void> {
    if (!this.canManageComputeApps() || !this.arm) return;
    await this.arm.startFunctionApp(rg, appName);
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
        systemPaused: false,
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
          campaign.systemPaused === true ||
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
      } else if (ledger.status !== 'ERROR' && ledger.lastError) {
        // Self-heal stale historical errors left over on recovered or target-met rows
        delete ledger.lastError;
        await this.stateStore.saveDailyLedger(ledger);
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
   * IMPORTANT: 'pause' pauses execution WITHOUT clearing `enabled` ("Include in 60d"),
   * so clicking Master System ON ('start_selected') brings paused workflows right back online.
   */
  public async setWorkflowPower(
    workflowId: WorkflowId,
    action: 'start' | 'pause' | 'stop_today',
    nowUtc = new Date(),
    options?: { dispatchTickOnStart?: boolean; skipCampaignUpdate?: boolean },
  ): Promise<WorkflowPersistentState> {
    const campaign = await this.ensureInitialized(nowUtc);
    const dateUtc = formatDateUtc(nowUtc);
    const nowIso = nowUtc.toISOString();

    const wfState = (await this.stateStore.getWorkflowState(workflowId))!;
    const ledger =
      (await this.stateStore.getDailyLedger(dateUtc, workflowId)) ??
      createEmptyDailyLedger(workflowId, dateUtc);

    if (action === 'pause') {
      wfState.status = 'PAUSED_MANUAL';
      wfState.lastStoppedDateUtc = dateUtc;
      wfState.updatedAtUtc = nowIso;

      ledger.status = 'PAUSED_MANUAL';
      delete ledger.lastError;
      ledger.recentActions = [
        ...ledger.recentActions,
        `Manually PAUSED via Control Deck at ${nowIso}.`,
      ].slice(-12);

      await this.stateStore.saveWorkflowState(wfState);
      await this.stateStore.saveDailyLedger(ledger);
      await this.safeStopApp(wfState.resourceGroupName, wfState.functionAppName);
      return wfState;
    }

    if (action === 'stop_today') {
      wfState.status = 'STOPPED_DAILY_BUDGET';
      wfState.lastStoppedDateUtc = dateUtc;
      wfState.updatedAtUtc = nowIso;

      ledger.status = 'STOPPED_DAILY_BUDGET';
      delete ledger.lastError;
      ledger.budgetTrippedAtUtc = nowIso;
      ledger.budgetTripReason =
        'Operator finished runner for current UTC day (auto-restarts at 00:05 UTC)';
      ledger.recentActions = [
        ...ledger.recentActions,
        `Finished for today via Control Deck at ${nowIso}; auto-restarts 00:05 UTC.`,
      ].slice(-12);

      await this.stateStore.saveWorkflowState(wfState);
      await this.stateStore.saveDailyLedger(ledger);
      await this.safeStopApp(wfState.resourceGroupName, wfState.functionAppName);
      return wfState;
    }

    // action === 'start'
    wfState.enabled = true;
    if (!options?.skipCampaignUpdate && campaign.systemPaused) {
      campaign.systemPaused = false;
      campaign.updatedAtUtc = nowIso;
      await this.stateStore.saveCampaignState(campaign);
    }

    const bounds = this.resolveWorkflowBounds(wfState);
    const alreadyMetToday =
      (bounds.floorUsd > 0 && ledger.effectiveSpendUsd >= bounds.floorUsd) ||
      ledger.effectiveSpendUsd >= bounds.capUsd;

    if (alreadyMetToday) {
      wfState.status = 'STOPPED_DAILY_BUDGET';
      wfState.lastStoppedDateUtc = dateUtc;
      wfState.updatedAtUtc = nowIso;

      ledger.status = 'STOPPED_DAILY_BUDGET';
      delete ledger.lastError;
      ledger.budgetTripReason =
        ledger.budgetTripReason ??
        `Daily target ($${ledger.effectiveSpendUsd.toFixed(4)}) already achieved today; armed for 00:05 UTC next day`;
      ledger.recentActions = [
        ...ledger.recentActions,
        `Armed for 60d rotation at ${nowIso} (today's $${ledger.effectiveSpendUsd.toFixed(4)} target already complete; resets 00:05 UTC).`,
      ].slice(-12);

      await this.stateStore.saveWorkflowState(wfState);
      await this.stateStore.saveDailyLedger(ledger);
      return wfState;
    }

    wfState.status = 'ACTIVE';
    wfState.lastStartedDateUtc = dateUtc;
    wfState.updatedAtUtc = nowIso;

    ledger.status = 'ACTIVE';
    delete ledger.lastError;
    ledger.recentActions = [
      ...ledger.recentActions,
      `Started / Online via Control Deck at ${nowIso}.`,
    ].slice(-12);

    await this.stateStore.saveWorkflowState(wfState);
    await this.stateStore.saveDailyLedger(ledger);

    if (this.canManageComputeApps() && this.arm) {
      await this.safeStartApp(wfState.resourceGroupName, wfState.functionAppName);
      if (options?.dispatchTickOnStart && this.arm.triggerFunctionAppTickAsync) {
        await this.arm
          .triggerFunctionAppTickAsync(wfState.resourceGroupName, wfState.functionAppName)
          .catch(() => undefined);
      }
    }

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
    const campaign = await this.ensureInitialized(nowUtc);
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
        wfState.status = 'PAUSED_MANUAL';
        wfState.lastStoppedDateUtc = dateUtc;
        ledger.status = 'PAUSED_MANUAL';
        delete ledger.lastError;
        await this.stateStore.saveWorkflowState(wfState);
        await this.stateStore.saveDailyLedger(ledger);
        await this.safeStopApp(wfState.resourceGroupName, wfState.functionAppName);
        return wfState;
      }

      if (wfState.status === 'PAUSED_MANUAL' && !campaign.systemPaused) {
        const boundsAfterEnable = this.resolveWorkflowBounds(wfState);
        const metToday =
          (boundsAfterEnable.floorUsd > 0 &&
            ledger.effectiveSpendUsd >= boundsAfterEnable.floorUsd) ||
          ledger.effectiveSpendUsd >= boundsAfterEnable.capUsd;
        if (metToday) {
          wfState.status = 'STOPPED_DAILY_BUDGET';
          ledger.status = 'STOPPED_DAILY_BUDGET';
        } else {
          wfState.status = 'ACTIVE';
          wfState.lastStartedDateUtc = dateUtc;
          ledger.status = 'ACTIVE';
          await this.safeStartApp(wfState.resourceGroupName, wfState.functionAppName);
        }
      }
    } else if (
      wfState.enabled !== false &&
      !campaign.systemPaused &&
      wfState.status === 'STOPPED_DAILY_BUDGET'
    ) {
      // If operator raised today's floor/cap above current spend, wake the workflow back up
      const nextBounds = this.resolveWorkflowBounds(wfState);
      const stillMet =
        (nextBounds.floorUsd > 0 && ledger.effectiveSpendUsd >= nextBounds.floorUsd) ||
        ledger.effectiveSpendUsd >= nextBounds.capUsd;
      if (!stillMet) {
        wfState.status = 'ACTIVE';
        wfState.lastStartedDateUtc = dateUtc;
        ledger.status = 'ACTIVE';
        delete ledger.lastError;
        await this.safeStartApp(wfState.resourceGroupName, wfState.functionAppName);
      }
    }

    wfState.updatedAtUtc = nowIso;
    await this.stateStore.saveWorkflowState(wfState);
    await this.stateStore.saveDailyLedger(ledger);
    return wfState;
  }

  /**
   * Master System Power Switch:
   * - 'start_selected': Turns System ON, wakes all included workflows in parallel, and dispatches live ticks.
   *   Self-heals if a legacy v1.2.0 pause_all previously set `enabled: false` on all 7 workflows.
   * - 'pause_all': Turns System OFF, pauses all 7 workflows in parallel while preserving `enabled` selections.
   */
  public async setAllWorkflowsPower(
    mode: 'start_selected' | 'pause_all',
    nowUtc = new Date(),
    options?: { dispatchTickOnStart?: boolean },
  ): Promise<WorkflowPersistentState[]> {
    const campaign = await this.ensureInitialized(nowUtc);
    const nowIso = nowUtc.toISOString();

    if (mode === 'pause_all') {
      campaign.systemPaused = true;
      campaign.updatedAtUtc = nowIso;
      await this.stateStore.saveCampaignState(campaign);

      return await Promise.all(
        WORKFLOW_REGISTRY.map((def) =>
          this.setWorkflowPower(def.id, 'pause', nowUtc, { skipCampaignUpdate: true }),
        ),
      );
    }

    campaign.systemPaused = false;
    campaign.updatedAtUtc = nowIso;
    await this.stateStore.saveCampaignState(campaign);

    const existingStates = await Promise.all(
      WORKFLOW_REGISTRY.map(async (def) => (await this.stateStore.getWorkflowState(def.id))!),
    );

    // Self-heal if all 7 workflows had `enabled = false` from the v1.2.0 pause_all bug
    const anyEnabled = existingStates.some((s) => s.enabled !== false);
    if (!anyEnabled) {
      for (const st of existingStates) {
        st.enabled = true;
        st.updatedAtUtc = nowIso;
        await this.stateStore.saveWorkflowState(st);
      }
    }

    return await Promise.all(
      existingStates.map(async (st) => {
        if (!anyEnabled || st.enabled !== false) {
          return await this.setWorkflowPower(st.workflowId, 'start', nowUtc, {
            dispatchTickOnStart: options?.dispatchTickOnStart,
            skipCampaignUpdate: true,
          });
        }
        return st;
      }),
    );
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
    if (
      wfState.status === 'PAUSED_MANUAL' ||
      wfState.status === 'ERROR' ||
      wfState.enabled === false
    ) {
      await this.setWorkflowPower(workflowId, 'start', nowUtc);
    }

    if (this.canManageComputeApps() && this.arm?.triggerFunctionAppTickAsync) {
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
      await Promise.all(
        WORKFLOW_REGISTRY.map(async (def) => {
          const wfState = await this.stateStore.getWorkflowState(def.id);
          if (wfState && wfState.status !== 'COMPLETED_60_DAY_CAMPAIGN') {
            wfState.status = 'COMPLETED_60_DAY_CAMPAIGN';
            wfState.lastStoppedDateUtc = dateUtc;
            wfState.updatedAtUtc = nowIso;
            await this.stateStore.saveWorkflowState(wfState);
            await this.safeStopApp(wfState.resourceGroupName, wfState.functionAppName);
          }
          const ledger =
            (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
            createEmptyDailyLedger(def.id, dateUtc);
          ledger.status = 'COMPLETED_60_DAY_CAMPAIGN';
          await this.stateStore.saveDailyLedger(ledger);
        }),
      );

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

    // If Master System is manually paused (OFF), advance day counter & keep runners paused
    if (campaign.systemPaused) {
      if (isNewEvaluatedDay) {
        campaign.lastEvaluatedDateUtc = dateUtc;
      }
      campaign.currentDayNumber = campaignDay;
      campaign.updatedAtUtc = nowIso;
      await this.stateStore.saveCampaignState(campaign);
      return {
        rearmedWorkflows: [],
        campaignCompletedNow: false,
        campaignDay,
      };
    }

    for (const def of WORKFLOW_REGISTRY) {
      const wfState = await this.stateStore.getWorkflowState(def.id);
      if (!wfState) continue;

      // Respect manually paused or deselected workflows across day boundaries
      if (wfState.enabled === false || wfState.status === 'PAUSED_MANUAL') {
        continue;
      }

      if (
        (wfState.status === 'STOPPED_DAILY_BUDGET' &&
          wfState.lastStoppedDateUtc !== dateUtc) ||
        (isNewEvaluatedDay && wfState.status === 'ERROR')
      ) {
        wfState.status = 'ACTIVE';
        wfState.lastStartedDateUtc = dateUtc;
        wfState.consecutiveDaysActive += 1;
        wfState.updatedAtUtc = nowIso;
        await this.stateStore.saveWorkflowState(wfState);

        const ledger =
          (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
          createEmptyDailyLedger(def.id, dateUtc);
        ledger.status = 'ACTIVE';
        delete ledger.lastError;
        ledger.recentActions = [
          ...ledger.recentActions,
          `Re-armed at ${nowIso} for Campaign Day ${campaignDay}/${campaign.targetDays} (daily counter reset to $0.00).`,
        ].slice(-12);
        await this.stateStore.saveDailyLedger(ledger);
        await this.safeStartApp(wfState.resourceGroupName, wfState.functionAppName);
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
    const leaseOwnerId = crypto.randomUUID();
    const leaseTtlMs = 270_000;
    const acquiredLease = await this.stateStore.tryAcquireWorkflowLease(
      workflowId,
      leaseOwnerId,
      leaseTtlMs,
    );

    if (!acquiredLease) {
      const dateUtcBusy = formatDateUtc(nowUtc);
      const existingLedger =
        (await this.stateStore.getDailyLedger(dateUtcBusy, workflowId)) ??
        createEmptyDailyLedger(workflowId, dateUtcBusy);
      return {
        workflowId,
        dateUtc: dateUtcBusy,
        skippedDueToBudget: true,
        itemsScanned: 0,
        itemsOrganized: 0,
        bytesProcessed: 0,
        summaryActions: [
          'Skipped duplicate concurrent tick: another execution lease is already active for this workflow.',
        ],
        usage: {},
        postRunLedger: existingLedger,
      };
    }

    try {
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
        campaign.systemPaused ||
        !bounds.enabled ||
        campaign.haltedByGlobalCap ||
        campaign.campaignCompleted ||
        (wfState.status !== 'ACTIVE' && wfState.status !== 'ERROR') ||
        (ledger.status !== 'ACTIVE' && ledger.status !== 'ERROR')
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

      // Hard Daily Run-Count Fuse: physically prevents runaway retry loops regardless of token reporting
      const maxDailyRunsFuse = Math.max(10, Math.ceil(bounds.capUsd * 12));
      if (ledger.runsCount >= maxDailyRunsFuse) {
        const fuseReason = `Hard daily run-count fuse (${ledger.runsCount}/${maxDailyRunsFuse} runs) reached; suspending workflow until 00:05 UTC`;
        await this.tripDailyCircuitBreaker(wfState, ledger, fuseReason, nowIso);
        return {
          workflowId,
          dateUtc,
          skippedDueToBudget: true,
          itemsScanned: 0,
          itemsOrganized: 0,
          bytesProcessed: 0,
          summaryActions: [fuseReason],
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
      const isFirstRunOfDay = ledger.runsCount === 0;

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

        const totalItemsScanned = output.itemsScanned;
        let totalItemsOrganized = output.itemsOrganized;
        const totalBytesProcessed = output.bytesProcessed;
        const combinedSummaryActions = [...output.summaryActions];

        // Include fixed daily worker RG host Storage Account baseline (~$0.033) on Run #1 so metered spend matches Azure Cost Management actuals
        const dailyHostStorageBaselineOps =
          !this.config.dryRun && isFirstRunOfDay && bounds.floorUsd > 0 ? 6_000 : 0;
        const initialUsageWithBaseline: UsageIncrement = {
          ...output.usage,
          storageWriteOps:
            (output.usage.storageWriteOps ?? 0) + dailyHostStorageBaselineOps,
        };

        let accumulatedUsage: UsageIncrement = { ...initialUsageWithBaseline };
        const primaryCostUsd = calculateUsageCostUsd(
          initialUsageWithBaseline,
          this.config.pricing,
        );

        ledger = applyExecutionToLedger(ledger, {
          usage: initialUsageWithBaseline,
          itemsScanned: output.itemsScanned,
          itemsOrganized: output.itemsOrganized,
          bytesProcessed: output.bytesProcessed,
          summaryActions: output.summaryActions,
          pricing: this.config.pricing,
          nowIsoUtc: nowIso,
        });
        ledger.status = 'ACTIVE';
        delete ledger.lastError;

        wfState.status = 'ACTIVE';
        wfState.totalLifetimeRuns += 1;
        wfState.totalLifetimeItemsOrganized += output.itemsOrganized;
        wfState.totalLifetimeSpendUsd = Number(
          (wfState.totalLifetimeSpendUsd + primaryCostUsd).toFixed(6),
        );
        wfState.updatedAtUtc = nowIso;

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
          let pacingSpendUsd = 0;
          let totalControlsGenerated = 0;
          let lastDossierJson = '';
          const maxTickWallMs = 210_000;

          while (
            pacingPasses < bounds.maxPassesPerTick &&
            ledger.effectiveSpendUsd < bounds.floorUsd &&
            ledger.estimatedSpendUsd < bounds.softUsd &&
            Date.now() - tickWallStartMs < maxTickWallMs
          ) {
            // Re-read live ledger before every pass in case Controller synced Cost Management actuals or operator clicked Stop
            const liveLedger = await this.stateStore.getDailyLedger(dateUtc, workflowId);
            if (liveLedger) {
              ledger.actualReportedSpendUsd = Math.max(
                ledger.actualReportedSpendUsd,
                liveLedger.actualReportedSpendUsd,
              );
              ledger.effectiveSpendUsd = Number(
                Math.max(ledger.estimatedSpendUsd, ledger.actualReportedSpendUsd).toFixed(
                  6,
                ),
              );
              if (
                liveLedger.status === 'PAUSED_MANUAL' ||
                liveLedger.status === 'STOPPED_DAILY_BUDGET' ||
                liveLedger.status === 'HALTED_GLOBAL_CAP'
              ) {
                ledger.status = liveLedger.status;
                break;
              }
            }

            // Pre-flight headroom guard: never launch another pass if its projected cost would breach bounds.capUsd
            const estNextPassUsd =
              pacingPasses > 0 ? pacingSpendUsd / pacingPasses : 0.025;
            if (
              ledger.effectiveSpendUsd >= bounds.floorUsd ||
              ledger.effectiveSpendUsd + estNextPassUsd > bounds.capUsd
            ) {
              break;
            }

            pacingPasses += 1;
            let dossier;
            try {
              dossier = await this.ai.synthesizeDeepGovernanceDossier({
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
            } catch (aiErr) {
              // Safety debit (~$0.035) if OpenAI HTTP timed out or failed mid-flight so failed calls never execute unbilled
              const safetyUsage: UsageIncrement = {
                functionExecutions: 0,
                aiCompletionTokens: 7_000,
              };
              ledger = applyExecutionToLedger(ledger, {
                usage: safetyUsage,
                itemsScanned: 0,
                itemsOrganized: 0,
                bytesProcessed: 0,
                summaryActions: [
                  'Applied $0.035 safety meter reserve on interrupted AI inference call.',
                ],
                pricing: this.config.pricing,
                nowIsoUtc: new Date().toISOString(),
              });
              await this.stateStore.saveDailyLedger(ledger);
              throw aiErr;
            }

            const passUsage: UsageIncrement = {
              functionExecutions: 0,
              aiPromptTokens: dossier.usage.promptTokens,
              aiCachedPromptTokens: dossier.usage.cachedPromptTokens,
              aiCompletionTokens: dossier.usage.completionTokens,
              storageWriteOps: 2,
            };

            const passCostUsd = calculateUsageCostUsd(passUsage, this.config.pricing);
            pacingSpendUsd += passCostUsd;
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
        const rawMsg = err instanceof Error ? err.message : String(err);
        const conciseMsg = summarizeErrorMessage(rawMsg);

        const errCheck = evaluateDailyBudgetThresholds(
          ledger,
          bounds.softUsd,
          bounds.capUsd,
          bounds.floorUsd,
        );
        if (errCheck.shouldStop) {
          await this.tripDailyCircuitBreaker(
            wfState,
            ledger,
            errCheck.reason ?? 'Daily target reached',
            new Date().toISOString(),
          );
        } else {
          ledger.status = 'ERROR';
          ledger.lastError = conciseMsg;
          ledger.recentActions = [...ledger.recentActions, `ERROR: ${conciseMsg}`].slice(
            -12,
          );
          wfState.status = 'ERROR';
          wfState.updatedAtUtc = new Date().toISOString();
          await this.stateStore.saveDailyLedger(ledger);
          await this.stateStore.saveWorkflowState(wfState);
        }
        throw err;
      }
    } finally {
      await this.stateStore.releaseWorkflowLease(workflowId, leaseOwnerId);
    }
  }

  public async enforceBudgets(
    nowUtc = new Date(),
    options?: { skipCostManagementApi?: boolean },
  ): Promise<EnforcementSummary> {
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

    if (this.arm && !options?.skipCostManagementApi) {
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

    // Update today's ledgers with any Azure Cost Management actuals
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
        campaign.systemPaused ||
        !bounds.enabled ||
        wfState.status === 'STOPPED_DAILY_BUDGET' ||
        wfState.status === 'HALTED_GLOBAL_CAP' ||
        wfState.status === 'COMPLETED_60_DAY_CAMPAIGN' ||
        wfState.status === 'PAUSED_MANUAL'
      ) {
        ledger.status =
          campaign.systemPaused || !bounds.enabled ? 'PAUSED_MANUAL' : wfState.status;
        if (ledger.status !== 'ERROR') {
          delete ledger.lastError;
        }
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
        if (ledger.status !== 'ERROR') {
          delete ledger.lastError;
        }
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

  public async buildDailyStatusReport(
    nowUtc = new Date(),
    options?: { syncCostApi?: boolean },
  ): Promise<DailyStatusReport> {
    const enforcement = await this.enforceBudgets(nowUtc, {
      skipCostManagementApi: options?.syncCostApi === false,
    });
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

    const configuredDailyRunRate = workflowConfigs.reduce((acc, st) => {
      const b = this.resolveWorkflowBounds(st);
      return b.enabled ? acc + (b.floorUsd > 0 ? b.floorUsd : b.capUsd * 0.5) : acc;
    }, 0);

    const remainingTodayTarget = Math.max(0, configuredDailyRunRate - totalDailySpendUsd);
    const futureDays = Math.max(0, campaign.targetDays - campaign.currentDayNumber);
    const projected60DaySpendUsd = Number(
      (
        campaign.cumulativeTotalSpendUsd +
        remainingTodayTarget +
        futureDays * configuredDailyRunRate
      ).toFixed(2),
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
      systemPaused: Boolean(campaign.systemPaused),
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
    // Persist circuit-breaker state FIRST so worker self-stop or transient ARM blips never lose state
    wfState.status = 'STOPPED_DAILY_BUDGET';
    wfState.lastStoppedDateUtc = ledger.dateUtc;
    wfState.updatedAtUtc = nowIso;

    ledger.status = 'STOPPED_DAILY_BUDGET';
    delete ledger.lastError;
    ledger.budgetTrippedAtUtc = nowIso;
    ledger.budgetTripReason = reason;
    ledger.recentActions = [
      ...ledger.recentActions,
      `SHUTDOWN [Daily Band Guard]: ${reason}`,
    ].slice(-12);

    await this.stateStore.saveWorkflowState(wfState);
    await this.stateStore.saveDailyLedger(ledger);
    await this.safeStopApp(wfState.resourceGroupName, wfState.functionAppName);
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

    await Promise.all(
      WORKFLOW_REGISTRY.map(async (def) => {
        const wfState = await this.stateStore.getWorkflowState(def.id);
        if (wfState) {
          wfState.status = 'HALTED_GLOBAL_CAP';
          wfState.lastStoppedDateUtc = dateUtc;
          wfState.updatedAtUtc = nowIso;
          await this.stateStore.saveWorkflowState(wfState);
          await this.safeStopApp(wfState.resourceGroupName, wfState.functionAppName);
        }

        const ledger =
          (await this.stateStore.getDailyLedger(dateUtc, def.id)) ??
          createEmptyDailyLedger(def.id, dateUtc);
        ledger.status = 'HALTED_GLOBAL_CAP';
        delete ledger.lastError;
        ledger.budgetTrippedAtUtc = nowIso;
        ledger.budgetTripReason = reason;
        await this.stateStore.saveDailyLedger(ledger);
      }),
    );
  }
}
