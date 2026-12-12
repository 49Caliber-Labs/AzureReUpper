import { ConfigurationError } from '../config/env.js';
import type {
  AutonomousWorkflowHandler,
  WorkflowHandlerOutput,
  WorkflowRuntimeContext,
} from './workflowContracts.js';

export const wf06AiAnomalyAdvisor: AutonomousWorkflowHandler = {
  workflowId: 'wf06-ai-anomaly-advisor',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.arm) {
      throw new ConfigurationError(
        'wf06-ai-anomaly-advisor requires a configured ArmControlClient.',
      );
    }
    if (!ctx.ai) {
      throw new ConfigurationError(
        'wf06-ai-anomaly-advisor requires a configured AiInferenceClient.',
      );
    }

    let armApiCalls = 1;
    let storageWriteOps = 0;
    let aiPromptTokens = 0;
    let aiCompletionTokens = 0;

    const recommendations = await ctx.arm.listAdvisorRecommendations();
    const itemsScanned = recommendations.length;
    const summaryActions: string[] = [];

    const digestPayload = JSON.stringify(
      recommendations.slice(0, 20).map((r) => ({
        category: r.category,
        impact: r.impact,
        target: r.impactedValue || r.name,
        problem: r.problem,
        solution: r.solution,
      })),
    );

    const synthesis = await ctx.ai.synthesizeAdvisorPlaybook(digestPayload);
    aiPromptTokens += synthesis.usage.promptTokens;
    aiCompletionTokens += synthesis.usage.completionTokens;

    const itemsOrganized = synthesis.prioritizedActions.length;

    if (ctx.storage && !ctx.dryRun) {
      const container = ctx.config.targetContainers[0] ?? 'exports';
      const playbookPath = `azurereupper-manifests/advisor/${ctx.dateUtc}-playbook.json`;
      const payload = Buffer.from(
        JSON.stringify(
          {
            generatedAtUtc: ctx.nowUtc.toISOString(),
            rawRecommendationsCount: itemsScanned,
            executiveSummary: synthesis.executiveSummary,
            prioritizedActions: synthesis.prioritizedActions,
          },
          null,
          2,
        ),
        'utf8',
      );
      await ctx.storage.writeBufferBlob(container, playbookPath, payload, 'application/json', {
        workflow: 'wf06-ai-anomaly-advisor',
      });
      storageWriteOps += 1;
    }

    summaryActions.push(
      `Synthesized ${itemsOrganized} prioritized hygiene actions from ${itemsScanned} Azure Advisor recommendations: ${synthesis.executiveSummary}`,
    );

    return {
      itemsScanned,
      itemsOrganized,
      bytesProcessed: Buffer.byteLength(digestPayload, 'utf8'),
      summaryActions,
      usage: {
        functionExecutions: 1,
        armApiCalls,
        storageWriteOps,
        aiPromptTokens,
        aiCompletionTokens,
      },
    };
  },
};
