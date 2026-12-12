import path from 'node:path';
import { ConfigurationError } from '../config/env.js';
import {
  isSystemManagedBlobPath,
  type AutonomousWorkflowHandler,
  type WorkflowHandlerOutput,
  type WorkflowRuntimeContext,
} from './workflowContracts.js';

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.log',
]);

export const wf02AiDocumentTagger: AutonomousWorkflowHandler = {
  workflowId: 'wf02-ai-document-tagger',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.storage) {
      throw new ConfigurationError(
        'wf02-ai-document-tagger requires a configured StorageWorkspaceClient.',
      );
    }
    if (!ctx.ai) {
      throw new ConfigurationError(
        'wf02-ai-document-tagger requires a configured AiInferenceClient (Azure AI Foundry / OpenAI).',
      );
    }

    let storageReadOps = 0;
    let storageWriteOps = 0;
    let storageBytesProcessed = 0;
    let aiPromptTokens = 0;
    let aiCompletionTokens = 0;
    let itemsScanned = 0;
    let itemsOrganized = 0;
    const summaryActions: string[] = [];
    const indexedEntries: Array<Record<string, unknown>> = [];

    const maxDocsPerRun = 15;

    for (const container of ctx.config.targetContainers) {
      if (itemsOrganized >= maxDocsPerRun) break;

      storageReadOps += 1;
      const blobs = await ctx.storage.listBlobs(container, 100);

      for (const blob of blobs) {
        if (itemsOrganized >= maxDocsPerRun) break;
        if (isSystemManagedBlobPath(blob.name)) continue;

        itemsScanned += 1;
        const ext = path.extname(blob.name).toLowerCase();
        if (!TEXT_EXTENSIONS.has(ext) || blob.contentLength === 0) continue;
        if (blob.metadata['ai_taxonomy_category']) continue;

        if (
          !ctx.canAffordIncrement({
            functionExecutions: 1,
            storageReadOps: storageReadOps + 1,
            storageWriteOps: storageWriteOps + 1,
            aiPromptTokens: aiPromptTokens + 600,
            aiCompletionTokens: aiCompletionTokens + 200,
          })
        ) {
          summaryActions.push(
            'Stopped AI document tagging batch early to stay strictly beneath daily budget ceiling.',
          );
          break;
        }

        storageReadOps += 1;
        const excerpt = await ctx.storage.readBlobText(container, blob.name, 2048);
        storageBytesProcessed += Math.min(blob.contentLength, 2048);

        const classification = await ctx.ai.classifyDocumentSample(
          `${container}/${blob.name}`,
          excerpt,
        );
        aiPromptTokens += classification.usage.promptTokens;
        aiCompletionTokens += classification.usage.completionTokens;

        if (!ctx.dryRun) {
          await ctx.storage.setBlobMetadata(container, blob.name, {
            ai_taxonomy_category: classification.category,
            ai_project: classification.project,
            ai_retention_class: classification.retentionClass,
            ai_summary: classification.summary,
            ai_tagged_date: ctx.dateUtc,
          });
          storageWriteOps += 1;
        }

        itemsOrganized += 1;
        indexedEntries.push({
          container,
          blobName: blob.name,
          category: classification.category,
          project: classification.project,
          retentionClass: classification.retentionClass,
          summary: classification.summary,
          taggedAtUtc: ctx.nowUtc.toISOString(),
        });

        if (summaryActions.length < 6) {
          const verb = ctx.dryRun ? '[DRY-RUN] Classified' : 'AI-tagged';
          summaryActions.push(
            `${verb} ${container}/${blob.name} -> ${classification.category} (${classification.retentionClass})`,
          );
        }
      }
    }

    if (indexedEntries.length > 0 && !ctx.dryRun) {
      const firstContainer = ctx.config.targetContainers[0] ?? 'documents';
      const indexBlobName = `azurereupper-index/${ctx.dateUtc}/ai-taxonomy-${ctx.nowUtc.getTime()}.json`;
      const payloadBuf = Buffer.from(JSON.stringify(indexedEntries, null, 2), 'utf8');
      await ctx.storage.writeBufferBlob(
        firstContainer,
        indexBlobName,
        payloadBuf,
        'application/json',
        { workflow: 'wf02-ai-document-tagger' },
      );
      storageWriteOps += 1;
    }

    if (summaryActions.length === 0) {
      summaryActions.push(
        `Scanned ${itemsScanned} candidate blobs; no untagged text documents required AI inference.`,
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
        aiPromptTokens,
        aiCompletionTokens,
      },
    };
  },
};
