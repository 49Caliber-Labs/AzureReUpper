import path from 'node:path';
import { ConfigurationError } from '../config/env.js';
import {
  isSystemManagedBlobPath,
  type AutonomousWorkflowHandler,
  type WorkflowHandlerOutput,
  type WorkflowRuntimeContext,
} from './workflowContracts.js';

function classifyExtension(blobName: string): string {
  const ext = path.extname(blobName).toLowerCase();
  if (['.pdf', '.doc', '.docx', '.md', '.txt', '.rtf'].includes(ext)) return 'documents';
  if (['.csv', '.parquet', '.json', '.jsonl', '.ndjson', '.xml'].includes(ext))
    return 'datasets';
  if (['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mp3', '.wav'].includes(ext)) return 'media';
  if (['.zip', '.tar', '.gz', '.7z', '.tgz'].includes(ext)) return 'archives';
  if (['.ts', '.js', '.py', '.bicep', '.yaml', '.yml', '.sql'].includes(ext))
    return 'engineering';
  return 'general';
}

export const wf01BlobTierOrganizer: AutonomousWorkflowHandler = {
  workflowId: 'wf01-blob-tier-organizer',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.storage) {
      throw new ConfigurationError(
        'wf01-blob-tier-organizer requires a configured StorageWorkspaceClient.',
      );
    }

    let storageReadOps = 0;
    let storageWriteOps = 0;
    let storageBytesProcessed = 0;
    let itemsScanned = 0;
    let itemsOrganized = 0;
    const summaryActions: string[] = [];

    const nowMs = ctx.nowUtc.getTime();
    const dayMs = 86_400_000;

    for (const container of ctx.config.targetContainers) {
      if (
        !ctx.canAffordIncrement({
          functionExecutions: 1,
          storageReadOps,
          storageWriteOps,
          storageBytesProcessed,
        })
      ) {
        summaryActions.push(`Paused mid-scan before container '${container}' to respect daily soft cap.`);
        break;
      }

      storageReadOps += 1;
      const blobs = await ctx.storage.listBlobs(container, 120);

      for (const blob of blobs) {
        if (isSystemManagedBlobPath(blob.name)) continue;
        itemsScanned += 1;

        const ageDays = Math.floor((nowMs - blob.lastModified.getTime()) / dayMs);
        const taxonomyClass = classifyExtension(blob.name);
        const needsMetadata = !blob.metadata['reupper_class'];

        let targetTier: 'Cool' | 'Archive' | null = null;
        if (ageDays >= 90 && blob.accessTier !== 'Archive' && blob.contentLength >= 65_536) {
          targetTier = 'Archive';
        } else if (
          ageDays >= 30 &&
          blob.accessTier === 'Hot' &&
          blob.contentLength >= 32_768
        ) {
          targetTier = 'Cool';
        }

        if (!needsMetadata && !targetTier) {
          continue;
        }

        if (!ctx.dryRun) {
          if (needsMetadata) {
            await ctx.storage.setBlobMetadata(container, blob.name, {
              reupper_class: taxonomyClass,
              reupper_indexed_date: ctx.dateUtc,
            });
            storageWriteOps += 1;
          }
          if (targetTier) {
            await ctx.storage.setBlobAccessTier(container, blob.name, targetTier);
            storageWriteOps += 1;
          }
        }

        itemsOrganized += 1;
        storageBytesProcessed += blob.contentLength;

        if (summaryActions.length < 6) {
          const modePrefix = ctx.dryRun ? '[DRY-RUN] Would organize' : 'Organized';
          const tierDesc = targetTier ? ` -> ${targetTier} tier (${ageDays}d old)` : '';
          summaryActions.push(
            `${modePrefix} ${container}/${blob.name} [${taxonomyClass}]${tierDesc}`,
          );
        }

        if (
          !ctx.canAffordIncrement({
            functionExecutions: 1,
            storageReadOps,
            storageWriteOps,
            storageBytesProcessed,
          })
        ) {
          summaryActions.push('Halted batch cleanly at real-time daily budget boundary.');
          break;
        }
      }
    }

    if (summaryActions.length === 0) {
      summaryActions.push(
        `Scanned ${itemsScanned} blobs across ${ctx.config.targetContainers.length} containers; all tiers and taxonomy tags up to date.`,
      );
    }

    return {
      itemsScanned,
      itemsOrganized,
      bytesProcessed: storageBytesProcessed,
      summaryActions,
      usage: {
        functionExecutions: 1,
        storageReadOps,
        storageWriteOps,
        storageBytesProcessed,
      },
    };
  },
};
