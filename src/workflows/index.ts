import type { WorkflowId, WorkflowShortCode } from '../types/domain.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';
import type { AutonomousWorkflowHandler } from './workflowContracts.js';
import { wf01BlobTierOrganizer } from './wf01BlobTierOrganizer.js';
import { wf02AiDocumentTagger } from './wf02AiDocumentTagger.js';
import { wf03ContentDedupAuditor } from './wf03ContentDedupAuditor.js';
import { wf04OrphanResourceJanitor } from './wf04OrphanResourceJanitor.js';
import { wf05LogTelemetryArchiver } from './wf05LogTelemetryArchiver.js';
import { wf06AiAnomalyAdvisor } from './wf06AiAnomalyAdvisor.js';
import { wf07SecurityPostureAuditor } from './wf07SecurityPostureAuditor.js';

export const WORKFLOW_HANDLERS: Record<WorkflowId, AutonomousWorkflowHandler> = {
  'wf01-blob-tier-organizer': wf01BlobTierOrganizer,
  'wf02-ai-document-tagger': wf02AiDocumentTagger,
  'wf03-content-dedup-auditor': wf03ContentDedupAuditor,
  'wf04-orphan-resource-janitor': wf04OrphanResourceJanitor,
  'wf05-log-telemetry-archiver': wf05LogTelemetryArchiver,
  'wf06-ai-anomaly-advisor': wf06AiAnomalyAdvisor,
  'wf07-security-posture-auditor': wf07SecurityPostureAuditor,
};

export function resolveWorkflowHandler(
  idOrShortCode: WorkflowId | WorkflowShortCode | string,
): AutonomousWorkflowHandler {
  const def = WORKFLOW_REGISTRY.find(
    (w) => w.id === idOrShortCode || w.shortCode === idOrShortCode,
  );
  if (!def) {
    throw new Error(
      `Unknown workflow '${idOrShortCode}'. Expected one of: ${WORKFLOW_REGISTRY.map((w) => w.shortCode).join(', ')}`,
    );
  }
  return WORKFLOW_HANDLERS[def.id];
}
