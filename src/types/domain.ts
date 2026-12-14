export type WorkflowId =
  | 'wf01-blob-tier-organizer'
  | 'wf02-ai-document-tagger'
  | 'wf03-content-dedup-auditor'
  | 'wf04-orphan-resource-janitor'
  | 'wf05-log-telemetry-archiver'
  | 'wf06-ai-anomaly-advisor'
  | 'wf07-security-posture-auditor';

export type WorkflowShortCode = 'wf01' | 'wf02' | 'wf03' | 'wf04' | 'wf05' | 'wf06' | 'wf07';

export type WorkflowLifecycleStatus =
  | 'ACTIVE'
  | 'STOPPED_DAILY_BUDGET'
  | 'HALTED_GLOBAL_CAP'
  | 'COMPLETED_60_DAY_CAMPAIGN'
  | 'PAUSED_MANUAL'
  | 'ERROR';

export type WorkflowIntensityProfile = 'eco' | 'balanced' | 'high-yield' | 'turbo';

export interface WorkflowDefinition {
  readonly id: WorkflowId;
  readonly shortCode: WorkflowShortCode;
  readonly index: number;
  readonly displayName: string;
  readonly azureServiceCategory: string;
  readonly billableYieldTier: 'HIGH-YIELD AI' | 'AI + FINOPS' | 'AI + STORAGE' | 'AI + INFRA';
  readonly defaultRateNote: string;
  readonly scheduleCron: string;
  readonly description: string;
  readonly reversibleMode: string;
}

export const WORKFLOW_REGISTRY: readonly WorkflowDefinition[] = [
  {
    id: 'wf01-blob-tier-organizer',
    shortCode: 'wf01',
    index: 1,
    displayName: 'Blob Tier & Prefix Organizer',
    azureServiceCategory: 'Azure Blob Storage + AI Foundry Lifecycle',
    billableYieldTier: 'AI + STORAGE',
    defaultRateNote: 'Storage R/W + AI Lifecycle Dossiers (~$0.25–$0.45/tick)',
    scheduleCron: '0 4 * * * *',
    description: 'Classifies unindexed blobs, applies structured taxonomy metadata, transitions stale (>30d/>90d) blobs to Cool/Archive tiers, and synthesizes storage tiering dossiers.',
    reversibleMode: 'Non-destructive tier transitions and reversible metadata tags',
  },
  {
    id: 'wf02-ai-document-tagger',
    shortCode: 'wf02',
    index: 2,
    displayName: 'AI Foundry Document & Asset Tagger',
    azureServiceCategory: 'Azure AI Foundry / Azure OpenAI (High Token Yield)',
    billableYieldTier: 'HIGH-YIELD AI',
    defaultRateNote: 'Direct Document Inference + Deep Taxonomy (~$0.35–$0.65/tick)',
    scheduleCron: '0 12 * * * *',
    description: 'Extracts semantic category, project owner, and retention class from untagged text/JSON/markdown blobs and builds deep content taxonomy ledgers.',
    reversibleMode: 'Writes non-destructive blob metadata and Table index entries',
  },
  {
    id: 'wf03-content-dedup-auditor',
    shortCode: 'wf03',
    index: 3,
    displayName: 'Content Hash Deduplication Auditor',
    azureServiceCategory: 'Azure Storage SHA-256 + AI Dedup Governance',
    billableYieldTier: 'AI + STORAGE',
    defaultRateNote: 'Stream Digest Reads + AI Dedup Playbooks (~$0.25–$0.45/tick)',
    scheduleCron: '0 20 * * * *',
    description: 'Computes SHA-256 / Content-MD5 digests across target containers and relocates duplicate copies to a reversible .quarantine-duplicates/ prefix.',
    reversibleMode: 'Reversible prefix relocation with full restore manifest; zero deletes',
  },
  {
    id: 'wf04-orphan-resource-janitor',
    shortCode: 'wf04',
    index: 4,
    displayName: 'Orphaned Resource & Snapshot Janitor',
    azureServiceCategory: 'Azure Resource Graph + AI Infrastructure Audit',
    billableYieldTier: 'AI + INFRA',
    defaultRateNote: 'Resource Graph KQL + AI Governance Synthesis (~$0.25–$0.45/tick)',
    scheduleCron: '0 28 * * * *',
    description: 'Queries Resource Graph for unattached managed disks, orphaned NICs, unassociated public IPs, and aged snapshots (>60d), tagging them for hygiene.',
    reversibleMode: 'Applies non-destructive azurereupper:* governance tags',
  },
  {
    id: 'wf05-log-telemetry-archiver',
    shortCode: 'wf05',
    index: 5,
    displayName: 'Diagnostic Log Compactor & Archiver',
    azureServiceCategory: 'Azure Monitor / Gzip Archive + AI Telemetry',
    billableYieldTier: 'AI + STORAGE',
    defaultRateNote: 'Gzip Blob Compaction + AI Log Dossiers (~$0.25–$0.45/tick)',
    scheduleCron: '0 36 * * * *',
    description: 'Compacts fragmented diagnostic and staging JSON logs into gzipped NDJSON date-partitioned archives (yyyy/MM/dd/) and stages originals for cooldown.',
    reversibleMode: 'Creates verified .ndjson.gz archive before moving raw fragments to .archived-staging/',
  },
  {
    id: 'wf06-ai-anomaly-advisor',
    shortCode: 'wf06',
    index: 6,
    displayName: 'AI Advisor & FinOps Hygiene Synthesizer',
    azureServiceCategory: 'Azure Advisor + Azure AI Foundry (High Token Yield)',
    billableYieldTier: 'HIGH-YIELD AI',
    defaultRateNote: 'Native Advisor AI Playbook + FinOps Dossiers (~$0.35–$0.65/tick)',
    scheduleCron: '0 44 * * * *',
    description: 'Ingests live Azure Advisor Cost, Performance, and Operational recommendations and synthesizes ranked remediation playbooks via Azure AI Foundry.',
    reversibleMode: 'Persists prioritized remediation ledger and non-destructive resource tags',
  },
  {
    id: 'wf07-security-posture-auditor',
    shortCode: 'wf07',
    index: 7,
    displayName: 'Security, TLS & RBAC Posture Auditor',
    azureServiceCategory: 'Defender / RBAC Posture + AI Compliance Synthesis',
    billableYieldTier: 'AI + INFRA',
    defaultRateNote: 'TLS/RBAC Audit + AI Compliance Controls (~$0.25–$0.45/tick)',
    scheduleCron: '0 52 * * * *',
    description: 'Audits Storage public-access/TLS flags, Key Vault hygiene, and broad RBAC assignments, stamping compliance posture tags and drift alerts.',
    reversibleMode: 'Read-first audit with non-destructive compliance tags',
  },
] as const;

export function passesForIntensity(
  profile: WorkflowIntensityProfile | undefined,
  fallbackPasses: number,
): number {
  switch (profile) {
    case 'eco':
      return 6;
    case 'balanced':
      return 20;
    case 'high-yield':
      return 32;
    case 'turbo':
      return 46;
    default:
      return fallbackPasses;
  }
}

export interface UsageIncrement {
  readonly functionExecutions?: number;
  readonly executionDurationMs?: number;
  readonly storageReadOps?: number;
  readonly storageWriteOps?: number;
  readonly storageBytesProcessed?: number;
  readonly aiPromptTokens?: number;
  readonly aiCachedPromptTokens?: number;
  readonly aiCompletionTokens?: number;
  readonly armApiCalls?: number;
  readonly resourceGraphQueries?: number;
}

export interface WorkflowDailyLedger {
  readonly workflowId: WorkflowId;
  readonly dateUtc: string; // YYYY-MM-DD
  status: WorkflowLifecycleStatus;
  runsCount: number;
  itemsScanned: number;
  itemsOrganized: number;
  bytesReclaimedOrArchived: number;
  aiPromptTokens: number;
  aiCachedPromptTokens?: number;
  aiCompletionTokens: number;
  storageReadOps: number;
  storageWriteOps: number;
  armApiCalls: number;
  estimatedSpendUsd: number;
  actualReportedSpendUsd: number;
  effectiveSpendUsd: number;
  budgetTrippedAtUtc?: string;
  budgetTripReason?: string;
  lastRunAtUtc?: string;
  lastError?: string;
  recentActions: string[];
}

export interface WorkflowPersistentState {
  readonly workflowId: WorkflowId;
  readonly resourceGroupName: string;
  readonly functionAppName: string;
  status: WorkflowLifecycleStatus;
  enabled?: boolean;
  customDailyFloorUsd?: number;
  customDailyCapUsd?: number;
  intensityProfile?: WorkflowIntensityProfile;
  lastStoppedDateUtc?: string;
  lastStartedDateUtc?: string;
  consecutiveDaysActive: number;
  totalLifetimeRuns: number;
  totalLifetimeItemsOrganized: number;
  totalLifetimeSpendUsd: number;
  updatedAtUtc: string;
}

export interface DailySpendHistoryEntry {
  readonly dateUtc: string;
  readonly workflowSpendUsd: number;
  readonly runsCount: number;
  readonly itemsOrganized: number;
  readonly workflowsMetTarget: number;
}

export interface CampaignState {
  readonly campaignId: string;
  readonly startDateUtc: string; // YYYY-MM-DD
  readonly targetDays: number; // 60
  currentDayNumber: number;
  activeStreakDays: number;
  lastEvaluatedDateUtc: string;
  cumulativeWorkerSpendUsd: number;
  cumulativeControlPlaneSpendUsd: number;
  cumulativeTotalSpendUsd: number;
  globalCapUsd: number;
  dailyTargetFloorUsd: number;
  dailyHardLimitUsd: number;
  dailySoftLimitUsd: number;
  campaignCompleted: boolean;
  haltedByGlobalCap: boolean;
  systemPaused?: boolean;
  updatedAtUtc: string;
}

export interface WorkflowExecutionResult {
  readonly workflowId: WorkflowId;
  readonly dateUtc: string;
  readonly skippedDueToBudget: boolean;
  readonly itemsScanned: number;
  readonly itemsOrganized: number;
  readonly bytesProcessed: number;
  readonly summaryActions: string[];
  readonly usage: UsageIncrement;
  readonly postRunLedger: WorkflowDailyLedger;
}

export interface EnforcementSummary {
  readonly evaluatedAtUtc: string;
  readonly dateUtc: string;
  readonly campaignDay: number;
  readonly globalTotalSpendUsd: number;
  readonly controlPlaneDailySpendUsd: number;
  readonly globalCapTripped: boolean;
  readonly costApiAvailable: boolean;
  readonly workflowsStoppedNow: WorkflowId[];
  readonly workflowsAlreadyStopped: WorkflowId[];
  readonly workflowsActive: WorkflowId[];
  readonly ledgerSnapshot: WorkflowDailyLedger[];
}

export interface DailyStatusReport {
  readonly generatedAtUtc: string;
  readonly reportDateUtc: string;
  readonly campaignDay: number;
  readonly targetCampaignDays: number;
  readonly activeStreakDays: number;
  readonly cumulativeTotalSpendUsd: number;
  readonly projected60DaySpendUsd: number;
  readonly globalCapUsd: number;
  readonly dailyTargetFloorUsd: number;
  readonly dailyHardLimitUsd: number;
  readonly controlPlaneDailySpendUsd: number;
  readonly totalDailySpendUsd: number;
  readonly dryRunMode: boolean;
  readonly systemPaused?: boolean;
  readonly workflows: WorkflowDailyLedger[];
  readonly workflowConfigs?: WorkflowPersistentState[];
  readonly dailyHistory?: DailySpendHistoryEntry[];
}
