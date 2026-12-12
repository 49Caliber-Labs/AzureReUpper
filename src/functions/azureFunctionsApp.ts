import { app, type HttpRequest, type HttpResponseInit, type InvocationContext, type Timer } from '@azure/functions';
import { createRuntimeBundle } from '../runtime/bootstrap.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';

/**
 * Registers Azure Functions v4 triggers dynamically based on AZUREREUPPER_ROLE:
 * - "controller": Registers 15m Budget Enforcer, 00:05 UTC Dawn Re-Arm, 23:50 UTC Daily Reporter, and Control HTTP API.
 * - "worker": Registers ONLY the single assigned workflow's timer trigger + manual tick/health endpoints,
 *   allowing the Controller to stop an individual worker Function App once it clears [$1.03, $1.10]/day.
 */
export function registerAzureFunctionsHost(): void {
  const role = (process.env['AZUREREUPPER_ROLE'] ?? 'controller').toLowerCase();

  if (role === 'worker') {
    const assignedId = process.env['AZUREREUPPER_WORKFLOW_ID'] ?? '';
    const handler = resolveWorkflowHandler(assignedId);
    const definition = WORKFLOW_REGISTRY.find((w) => w.id === handler.workflowId)!;

    app.timer(`worker-${definition.shortCode}-schedule`, {
      schedule: definition.scheduleCron,
      runOnStartup: false,
      handler: async (_timer: Timer, context: InvocationContext): Promise<void> => {
        const bundle = createRuntimeBundle();
        const result = await bundle.orchestrator.runWorkflow(definition.id);
        context.log(
          `[${definition.id}] Executed tick: scanned=${result.itemsScanned}, organized=${result.itemsOrganized}, skippedBudget=${result.skippedDueToBudget}, effectiveSpend=$${result.postRunLedger.effectiveSpendUsd.toFixed(4)}`,
        );
      },
    });

    app.http(`worker-${definition.shortCode}-tick`, {
      methods: ['POST'],
      authLevel: 'function',
      route: 'tick',
      handler: async (_req: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
        const bundle = createRuntimeBundle();
        const result = await bundle.orchestrator.runWorkflow(definition.id);
        context.log(
          `[${definition.id}] On-demand tick complete: effectiveSpend=$${result.postRunLedger.effectiveSpendUsd.toFixed(4)}`,
        );
        return {
          status: 200,
          jsonBody: result,
        };
      },
    });

    app.http(`worker-${definition.shortCode}-health`, {
      methods: ['GET'],
      authLevel: 'function',
      route: 'health',
      handler: async (): Promise<HttpResponseInit> => ({
        status: 200,
        jsonBody: {
          role: 'worker',
          workflowId: definition.id,
          schedule: definition.scheduleCron,
        },
      }),
    });

    return;
  }

  // Controller Role Triggers
  app.timer('controller-budget-enforcer-15m', {
    schedule: '0 */15 * * * *',
    runOnStartup: false,
    handler: async (_timer: Timer, context: InvocationContext): Promise<void> => {
      const bundle = createRuntimeBundle();
      const summary = await bundle.orchestrator.enforceBudgets();
      context.log(
        `[BudgetEnforcer] Day ${summary.campaignDay}: active=${summary.workflowsActive.length}, stoppedNow=${summary.workflowsStoppedNow.join(',') || 'none'}, cumulative=$${summary.globalTotalSpendUsd.toFixed(4)}`,
      );
    },
  });

  app.timer('controller-dawn-rearm-daily', {
    schedule: '0 5 0 * * *',
    runOnStartup: false,
    handler: async (_timer: Timer, context: InvocationContext): Promise<void> => {
      const bundle = createRuntimeBundle();
      const rearm = await bundle.orchestrator.rearmForNewUtcDay();
      context.log(
        `[DawnReArm] Day ${rearm.campaignDay}: rearmed=${rearm.rearmedWorkflows.join(',') || 'none'}, completed=${rearm.campaignCompletedNow}`,
      );
    },
  });

  app.timer('controller-daily-report-2350utc', {
    schedule: '0 50 23 * * *',
    runOnStartup: false,
    handler: async (_timer: Timer, context: InvocationContext): Promise<void> => {
      const bundle = createRuntimeBundle();
      const report = await bundle.orchestrator.buildDailyStatusReport();
      const outcome = await bundle.reporter.dispatch(report);
      context.log(
        `[DailyReport] Day ${report.campaignDay} dispatched via [${outcome.channelsDelivered.join(', ')}] -> ${outcome.artifactLocation}`,
      );
    },
  });

  app.http('controller-status-api', {
    methods: ['GET', 'POST'],
    authLevel: 'function',
    route: 'control/{action?}',
    handler: async (req: HttpRequest): Promise<HttpResponseInit> => {
      const bundle = createRuntimeBundle();
      const action = (req.params['action'] ?? 'status').toLowerCase();

      if (req.method === 'POST' && action === 'enforce') {
        const summary = await bundle.orchestrator.enforceBudgets();
        return { status: 200, jsonBody: summary };
      }
      if (req.method === 'POST' && action === 'rearm') {
        const rearm = await bundle.orchestrator.rearmForNewUtcDay();
        return { status: 200, jsonBody: rearm };
      }
      if (req.method === 'POST' && action === 'report') {
        const report = await bundle.orchestrator.buildDailyStatusReport();
        const outcome = await bundle.reporter.dispatch(report);
        return { status: 200, jsonBody: { report, outcome } };
      }
      const report = await bundle.orchestrator.buildDailyStatusReport();
      return { status: 200, jsonBody: report };
    },
  });
}
