import { ConfigurationError } from '../config/env.js';
import type {
  AutonomousWorkflowHandler,
  WorkflowHandlerOutput,
  WorkflowRuntimeContext,
} from './workflowContracts.js';

export const wf04OrphanResourceJanitor: AutonomousWorkflowHandler = {
  workflowId: 'wf04-orphan-resource-janitor',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.arm) {
      throw new ConfigurationError(
        'wf04-orphan-resource-janitor requires a configured ArmControlClient.',
      );
    }

    let armApiCalls = 1;
    const resourceGraphQueries = 1;
    let storageWriteOps = 0;

    const orphans = await ctx.arm.queryOrphanedResources();
    const itemsScanned = orphans.length;
    let itemsOrganized = 0;
    const summaryActions: string[] = [];

    for (const resource of orphans) {
      if (resource.tags['azurereupper_orphan_reviewed_date'] === ctx.dateUtc) {
        continue;
      }

      if (
        !ctx.canAffordIncrement({
          functionExecutions: 1,
          armApiCalls: armApiCalls + 1,
          resourceGraphQueries,
          storageWriteOps,
        })
      ) {
        summaryActions.push('Halted orphan resource tagging at daily soft budget cap.');
        break;
      }

      if (!ctx.dryRun) {
        await ctx.arm.mergeResourceTags(resource.id, {
          azurereupper_status: 'orphaned-candidate',
          azurereupper_reason: resource.orphanReason,
          azurereupper_orphan_reviewed_date: ctx.dateUtc,
        });
        armApiCalls += 1;
      }

      itemsOrganized += 1;
      if (summaryActions.length < 6) {
        const verb = ctx.dryRun ? '[DRY-RUN] Flagged orphan' : 'Tagged orphan';
        summaryActions.push(
          `${verb} ${resource.type} '${resource.name}' in ${resource.resourceGroup} (${resource.orphanReason})`,
        );
      }
    }

    if (ctx.storage && orphans.length > 0 && !ctx.dryRun) {
      const container = ctx.config.targetContainers[0] ?? 'exports';
      const manifestPath = `azurereupper-manifests/orphans/${ctx.dateUtc}.json`;
      const buf = Buffer.from(JSON.stringify(orphans, null, 2), 'utf8');
      await ctx.storage.writeBufferBlob(container, manifestPath, buf, 'application/json', {
        workflow: 'wf04-orphan-resource-janitor',
      });
      storageWriteOps += 1;
    }

    if (summaryActions.length === 0) {
      summaryActions.push(
        `Resource Graph scan complete (${itemsScanned} candidates); zero untagged orphaned disks, NICs, IPs, or aged snapshots.`,
      );
    }

    return {
      itemsScanned,
      itemsOrganized,
      bytesProcessed: 0,
      summaryActions,
      usage: {
        functionExecutions: 1,
        armApiCalls,
        resourceGraphQueries,
        storageWriteOps,
      },
    };
  },
};
