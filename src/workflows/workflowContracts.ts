import type { AiInferenceClient } from '../clients/aiFoundryClient.js';
import type { ArmControlClient } from '../clients/azureArmClient.js';
import type { StorageWorkspaceClient } from '../clients/blobWorkspaceClient.js';
import type { AppConfig } from '../config/env.js';
import type {
  UsageIncrement,
  WorkflowDailyLedger,
  WorkflowId,
} from '../types/domain.js';

export interface WorkflowRuntimeContext {
  readonly config: AppConfig;
  readonly dateUtc: string;
  readonly nowUtc: Date;
  readonly dryRun: boolean;
  readonly storage?: StorageWorkspaceClient;
  readonly arm?: ArmControlClient;
  readonly ai?: AiInferenceClient;
  readonly startingLedger: WorkflowDailyLedger;
  canAffordIncrement(usageSoFar: UsageIncrement): boolean;
}

export interface WorkflowHandlerOutput {
  readonly itemsScanned: number;
  readonly itemsOrganized: number;
  readonly bytesProcessed: number;
  readonly summaryActions: string[];
  readonly usage: UsageIncrement;
}

export interface AutonomousWorkflowHandler {
  readonly workflowId: WorkflowId;
  execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput>;
}

export function isSystemManagedBlobPath(blobName: string): boolean {
  return (
    blobName.startsWith('.quarantine-duplicates/') ||
    blobName.startsWith('.archived-staging/') ||
    blobName.startsWith('azurereupper-manifests/') ||
    blobName.startsWith('azurereupper-archives/') ||
    blobName.startsWith('azurereupper-index/')
  );
}
