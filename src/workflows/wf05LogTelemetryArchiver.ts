import path from 'node:path';
import { ConfigurationError } from '../config/env.js';
import {
  isSystemManagedBlobPath,
  type AutonomousWorkflowHandler,
  type WorkflowHandlerOutput,
  type WorkflowRuntimeContext,
} from './workflowContracts.js';

export const wf05LogTelemetryArchiver: AutonomousWorkflowHandler = {
  workflowId: 'wf05-log-telemetry-archiver',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.storage) {
      throw new ConfigurationError(
        'wf05-log-telemetry-archiver requires a configured StorageWorkspaceClient.',
      );
    }

    let storageReadOps = 0;
    let storageWriteOps = 0;
    let bytesCompressedTotal = 0;
    let itemsScanned = 0;
    let itemsOrganized = 0;
    const summaryActions: string[] = [];

    const cutoffMs = ctx.nowUtc.getTime() - 24 * 3600 * 1000;
    const [yyyy, mm, dd] = ctx.dateUtc.split('-');

    for (const container of ctx.config.targetContainers) {
      storageReadOps += 1;
      const blobs = await ctx.storage.listBlobs(container, 150);

      const logFragments = blobs.filter((b) => {
        if (isSystemManagedBlobPath(b.name)) return false;
        const ext = path.extname(b.name).toLowerCase();
        const isLogLike =
          ext === '.log' ||
          ext === '.ndjson' ||
          ext === '.jsonl' ||
          b.name.toLowerCase().startsWith('logs/');
        return (
          isLogLike &&
          ext !== '.gz' &&
          b.contentLength > 0 &&
          b.lastModified.getTime() <= cutoffMs
        );
      });

      itemsScanned += blobs.length;
      if (logFragments.length === 0) continue;

      const batch = logFragments.slice(0, 25);
      const chunks: string[] = [];
      let rawBytesInBatch = 0;

      for (const frag of batch) {
        if (
          !ctx.canAffordIncrement({
            functionExecutions: 1,
            storageReadOps: storageReadOps + 1,
            storageWriteOps: storageWriteOps + 2,
            storageBytesProcessed: bytesCompressedTotal + frag.contentLength,
          })
        ) {
          break;
        }
        storageReadOps += 1;
        const text = await ctx.storage.readBlobText(container, frag.name, 256 * 1024);
        chunks.push(`# --- source: ${frag.name} (${frag.lastModified.toISOString()}) ---\n${text.trimEnd()}`);
        rawBytesInBatch += frag.contentLength;
      }

      if (chunks.length === 0) continue;

      const archivePath = `azurereupper-archives/logs/${yyyy ?? '2026'}/${mm ?? '01'}/${dd ?? '01'}/compact-${ctx.nowUtc.getTime()}.log.gz`;
      const mergedLogText = chunks.join('\n') + '\n';

      if (!ctx.dryRun) {
        const gzBytes = await ctx.storage.writeGzipTextBlob(
          container,
          archivePath,
          mergedLogText,
          {
            workflow: 'wf05-log-telemetry-archiver',
            fragment_count: String(chunks.length),
            raw_bytes: String(rawBytesInBatch),
          },
        );
        storageWriteOps += 1;

        for (const frag of batch.slice(0, chunks.length)) {
          await ctx.storage.relocateBlob(
            container,
            frag.name,
            `.archived-staging/${ctx.dateUtc}/${frag.name.replace(/\//g, '__')}`,
            { compacted_into: archivePath },
          );
          storageWriteOps += 2;
          storageReadOps += 1;
        }

        summaryActions.push(
          `Compacted ${chunks.length} log fragments in '${container}' (${rawBytesInBatch} B -> ${gzBytes} B gzip) at ${archivePath}`,
        );
      } else {
        summaryActions.push(
          `[DRY-RUN] Would compact ${chunks.length} aged log fragments in '${container}' (${rawBytesInBatch} B) into ${archivePath}`,
        );
      }

      itemsOrganized += chunks.length;
      bytesCompressedTotal += rawBytesInBatch;
    }

    if (summaryActions.length === 0) {
      summaryActions.push(
        `Scanned ${itemsScanned} blobs; no uncompacted diagnostic logs older than 24h.`,
      );
    }

    return {
      itemsScanned,
      itemsOrganized,
      bytesProcessed: bytesCompressedTotal,
      summaryActions,
      usage: {
        functionExecutions: 1,
        storageReadOps,
        storageWriteOps,
        storageBytesProcessed: bytesCompressedTotal,
      },
    };
  },
};
