import { ConfigurationError } from '../config/env.js';
import type { BlobArtifactSummary } from '../clients/blobWorkspaceClient.js';
import {
  isSystemManagedBlobPath,
  type AutonomousWorkflowHandler,
  type WorkflowHandlerOutput,
  type WorkflowRuntimeContext,
} from './workflowContracts.js';

export const wf03ContentDedupAuditor: AutonomousWorkflowHandler = {
  workflowId: 'wf03-content-dedup-auditor',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.storage) {
      throw new ConfigurationError(
        'wf03-content-dedup-auditor requires a configured StorageWorkspaceClient.',
      );
    }

    let storageReadOps = 0;
    let storageWriteOps = 0;
    let bytesReclaimed = 0;
    let itemsScanned = 0;
    let itemsOrganized = 0;
    const summaryActions: string[] = [];
    const manifestEntries: Array<Record<string, unknown>> = [];

    for (const container of ctx.config.targetContainers) {
      storageReadOps += 1;
      const blobs = await ctx.storage.listBlobs(container, 200);
      const candidates = blobs.filter(
        (b) => !isSystemManagedBlobPath(b.name) && b.contentLength > 0,
      );
      itemsScanned += candidates.length;

      // Fast-path: group by exact byte size so unique-length files never incur stream reads
      const bySize = new Map<number, BlobArtifactSummary[]>();
      for (const blob of candidates) {
        const list = bySize.get(blob.contentLength) ?? [];
        list.push(blob);
        bySize.set(blob.contentLength, list);
      }

      for (const [, sameSizeGroup] of bySize) {
        if (sameSizeGroup.length < 2) continue;

        const byHash = new Map<string, BlobArtifactSummary[]>();
        for (const blob of sameSizeGroup) {
          if (
            !ctx.canAffordIncrement({
              functionExecutions: 1,
              storageReadOps: storageReadOps + 1,
              storageWriteOps,
              storageBytesProcessed: bytesReclaimed,
            })
          ) {
            break;
          }

          let digest = blob.contentMd5Hex;
          if (!digest) {
            storageReadOps += 1;
            digest = await ctx.storage.computeSha256Hex(container, blob.name);
          }

          const bucket = byHash.get(digest) ?? [];
          bucket.push(blob);
          byHash.set(digest, bucket);
        }

        for (const [digest, dupList] of byHash) {
          if (dupList.length < 2) continue;

          // Sort oldest first: retain oldest canonical artifact, quarantine newer redundant copies
          const sorted = [...dupList].sort(
            (a, b) => a.lastModified.getTime() - b.lastModified.getTime(),
          );
          const canonical = sorted[0];
          if (!canonical) continue;

          for (const duplicate of sorted.slice(1)) {
            const safeFlatName = duplicate.name.replace(/\//g, '__');
            const quarantinePath = `.quarantine-duplicates/${ctx.dateUtc}/${digest.slice(0, 12)}_${safeFlatName}`;

            if (!ctx.dryRun) {
              await ctx.storage.relocateBlob(container, duplicate.name, quarantinePath, {
                canonical_blob_path: canonical.name,
                content_digest: digest,
                quarantined_date: ctx.dateUtc,
              });
              storageWriteOps += 2;
              storageReadOps += 1;
            }

            itemsOrganized += 1;
            bytesReclaimed += duplicate.contentLength;
            manifestEntries.push({
              container,
              canonicalBlob: canonical.name,
              duplicateOriginalPath: duplicate.name,
              quarantinePath,
              bytes: duplicate.contentLength,
              digest,
              dryRun: ctx.dryRun,
            });

            if (summaryActions.length < 6) {
              const verb = ctx.dryRun ? '[DRY-RUN] Detected duplicate' : 'Quarantined duplicate';
              summaryActions.push(
                `${verb} ${container}/${duplicate.name} (matches ${canonical.name}, ${duplicate.contentLength} B)`,
              );
            }
          }
        }
      }
    }

    if (manifestEntries.length > 0 && !ctx.dryRun) {
      const targetContainer = ctx.config.targetContainers[0] ?? 'incoming';
      const manifestPath = `azurereupper-manifests/dedup/${ctx.dateUtc}-${ctx.nowUtc.getTime()}.json`;
      await ctx.storage.writeBufferBlob(
        targetContainer,
        manifestPath,
        Buffer.from(JSON.stringify(manifestEntries, null, 2), 'utf8'),
        'application/json',
        { workflow: 'wf03-content-dedup-auditor' },
      );
      storageWriteOps += 1;
    }

    if (summaryActions.length === 0) {
      summaryActions.push(
        `Audited ${itemsScanned} blobs by size & cryptographic digest; zero duplicate blobs found.`,
      );
    }

    return {
      itemsScanned,
      itemsOrganized,
      bytesProcessed: bytesReclaimed,
      summaryActions,
      usage: {
        functionExecutions: 1,
        storageReadOps,
        storageWriteOps,
        storageBytesProcessed: bytesReclaimed,
      },
    };
  },
};
