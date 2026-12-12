import type { UnitPricingTable } from '../config/env.js';
import type {
  UsageIncrement,
  WorkflowDailyLedger,
  WorkflowId,
} from '../types/domain.js';

export interface BudgetThresholdEvaluation {
  readonly shouldStop: boolean;
  readonly reason?: string;
  readonly effectiveSpendUsd: number;
}

export function calculateUsageCostUsd(
  usage: UsageIncrement,
  pricing: UnitPricingTable,
): number {
  const execs = usage.functionExecutions ?? 0;
  const reads = usage.storageReadOps ?? 0;
  const writes = usage.storageWriteOps ?? 0;
  const bytes = usage.storageBytesProcessed ?? 0;
  const totalPromptTokens = usage.aiPromptTokens ?? 0;
  const cachedPromptTokens = Math.min(
    totalPromptTokens,
    usage.aiCachedPromptTokens ?? 0,
  );
  const uncachedPromptTokens = Math.max(0, totalPromptTokens - cachedPromptTokens);
  const completionTokens = usage.aiCompletionTokens ?? 0;

  const execCost = execs * pricing.functionExecFlatUsd;
  const readCost = (reads / 10_000) * pricing.storageReadPer10kOpsUsd;
  const writeCost = (writes / 10_000) * pricing.storageWritePer10kOpsUsd;
  const gbProcessed = bytes / (1024 * 1024 * 1024);
  const dataCost = gbProcessed * pricing.bandwidthOrArchivePerGbUsd;
  const aiPromptCost =
    (uncachedPromptTokens / 1_000) * pricing.aiPromptPer1kTokensUsd +
    (cachedPromptTokens / 1_000) * pricing.aiCachedPromptPer1kTokensUsd;
  const aiCompletionCost = (completionTokens / 1_000) * pricing.aiCompletionPer1kTokensUsd;

  const total =
    execCost + readCost + writeCost + dataCost + aiPromptCost + aiCompletionCost;
  return Number(total.toFixed(6));
}

export function createEmptyDailyLedger(
  workflowId: WorkflowId,
  dateUtc: string,
): WorkflowDailyLedger {
  return {
    workflowId,
    dateUtc,
    status: 'ACTIVE',
    runsCount: 0,
    itemsScanned: 0,
    itemsOrganized: 0,
    bytesReclaimedOrArchived: 0,
    aiPromptTokens: 0,
    aiCachedPromptTokens: 0,
    aiCompletionTokens: 0,
    storageReadOps: 0,
    storageWriteOps: 0,
    armApiCalls: 0,
    estimatedSpendUsd: 0,
    actualReportedSpendUsd: 0,
    effectiveSpendUsd: 0,
    recentActions: [],
  };
}

export function applyExecutionToLedger(
  ledger: WorkflowDailyLedger,
  params: {
    usage: UsageIncrement;
    itemsScanned: number;
    itemsOrganized: number;
    bytesProcessed: number;
    summaryActions: string[];
    pricing: UnitPricingTable;
    nowIsoUtc: string;
  },
): WorkflowDailyLedger {
  const incrementUsd = calculateUsageCostUsd(params.usage, params.pricing);
  const nextEstimated = Number((ledger.estimatedSpendUsd + incrementUsd).toFixed(6));
  const nextEffective = Number(
    Math.max(nextEstimated, ledger.actualReportedSpendUsd).toFixed(6),
  );

  const combinedActions = [...ledger.recentActions, ...params.summaryActions].slice(-12);

  return {
    ...ledger,
    runsCount: ledger.runsCount + (params.usage.functionExecutions ?? 0),
    itemsScanned: ledger.itemsScanned + params.itemsScanned,
    itemsOrganized: ledger.itemsOrganized + params.itemsOrganized,
    bytesReclaimedOrArchived: ledger.bytesReclaimedOrArchived + params.bytesProcessed,
    aiPromptTokens: ledger.aiPromptTokens + (params.usage.aiPromptTokens ?? 0),
    aiCachedPromptTokens:
      (ledger.aiCachedPromptTokens ?? 0) + (params.usage.aiCachedPromptTokens ?? 0),
    aiCompletionTokens: ledger.aiCompletionTokens + (params.usage.aiCompletionTokens ?? 0),
    storageReadOps: ledger.storageReadOps + (params.usage.storageReadOps ?? 0),
    storageWriteOps: ledger.storageWriteOps + (params.usage.storageWriteOps ?? 0),
    armApiCalls:
      ledger.armApiCalls +
      (params.usage.armApiCalls ?? 0) +
      (params.usage.resourceGraphQueries ?? 0),
    estimatedSpendUsd: nextEstimated,
    effectiveSpendUsd: nextEffective,
    lastRunAtUtc: params.nowIsoUtc,
    recentActions: combinedActions,
  };
}

export function evaluateDailyBudgetThresholds(
  ledger: WorkflowDailyLedger,
  dailySoftLimitUsd: number,
  dailyHardLimitUsd: number,
  dailyTargetFloorUsd = 0,
): BudgetThresholdEvaluation {
  const effectiveSpendUsd = Number(
    Math.max(ledger.estimatedSpendUsd, ledger.actualReportedSpendUsd).toFixed(6),
  );

  if (ledger.actualReportedSpendUsd >= dailyHardLimitUsd) {
    return {
      shouldStop: true,
      effectiveSpendUsd,
      reason: `Azure Cost Management actual spend ($${ledger.actualReportedSpendUsd.toFixed(4)}) reached daily hard cap ($${dailyHardLimitUsd.toFixed(2)})`,
    };
  }

  if (ledger.estimatedSpendUsd >= dailyHardLimitUsd) {
    return {
      shouldStop: true,
      effectiveSpendUsd,
      reason: `Real-time metered spend ($${ledger.estimatedSpendUsd.toFixed(4)}) reached daily hard cap ($${dailyHardLimitUsd.toFixed(2)})`,
    };
  }

  if (ledger.estimatedSpendUsd >= dailySoftLimitUsd) {
    return {
      shouldStop: true,
      effectiveSpendUsd,
      reason: `Real-time metered spend ($${ledger.estimatedSpendUsd.toFixed(4)}) reached soft ceiling ($${dailySoftLimitUsd.toFixed(2)}) beneath $${dailyHardLimitUsd.toFixed(2)} cap`,
    };
  }

  if (dailyTargetFloorUsd > 0 && effectiveSpendUsd >= dailyTargetFloorUsd) {
    return {
      shouldStop: true,
      effectiveSpendUsd,
      reason: `Daily [$${dailyTargetFloorUsd.toFixed(2)}, $${dailyHardLimitUsd.toFixed(2)}] usage target achieved ($${effectiveSpendUsd.toFixed(4)}); suspending workflow until 00:05 UTC`,
    };
  }

  return {
    shouldStop: false,
    effectiveSpendUsd,
  };
}
