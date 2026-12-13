import { app, type HttpRequest, type HttpResponseInit, type InvocationContext, type Timer } from '@azure/functions';
import { renderControlDeckHtml } from '../dashboard/uiTemplate.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import { createRuntimeBundle } from '../runtime/bootstrap.js';
import {
  WORKFLOW_REGISTRY,
  type WorkflowIntensityProfile,
} from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';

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

  // Static HTML Shell for the Tactical FinOps Control Deck & Compact Floating HUD
  // (All data & mutation routes below require the Function Master Key via x-functions-key)
  app.http('controller-hud-ui', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'hud',
    handler: async (): Promise<HttpResponseInit> => ({
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
      body: renderControlDeckHtml(),
    }),
  });

  // Authenticated Control Plane API (/api/control/*)
  app.http('controller-status-api', {
    methods: ['GET', 'POST'],
    authLevel: 'function',
    route: 'control/{action?}/{target?}/{subaction?}',
    handler: async (req: HttpRequest): Promise<HttpResponseInit> => {
      try {
        const bundle = createRuntimeBundle();
        const action = (req.params['action'] ?? 'status').toLowerCase();
        const target = req.params['target'] ?? '';
        const subaction = (req.params['subaction'] ?? '').toLowerCase();

        if (req.method === 'GET' && action === 'status') {
          const report = await bundle.orchestrator.buildDailyStatusReport();
          const markdown = renderDailyReportMarkdown(report);
          return {
            status: 200,
            jsonBody: {
              storageMode: bundle.storageMode,
              registry: WORKFLOW_REGISTRY,
              report,
              markdown,
            },
          };
        }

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

        if (req.method === 'POST' && action === 'power-all') {
          const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<
            string,
            unknown
          >;
          const mode =
            body['mode'] === 'pause_all' ? 'pause_all' : 'start_selected';
          const states = await bundle.orchestrator.setAllWorkflowsPower(mode);
          return { status: 200, jsonBody: { ok: true, mode, states } };
        }

        if (req.method === 'POST' && action === 'boost-all') {
          const states = await bundle.stateStore.listWorkflowStates();
          const activeIds = WORKFLOW_REGISTRY.map((w) => w.id).filter((id) => {
            const st = states.find((s) => s.workflowId === id);
            return !st || (st.enabled !== false && st.status === 'ACTIVE');
          });
          await Promise.all(
            activeIds.map((id) => bundle.orchestrator.triggerWorkflowTick(id)),
          );
          return {
            status: 200,
            jsonBody: { ok: true, triggeredCount: activeIds.length, activeIds },
          };
        }

        if (req.method === 'POST' && action === 'workflow' && target) {
          const wfHandler = resolveWorkflowHandler(decodeURIComponent(target));
          const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<
            string,
            unknown
          >;

          if (subaction === 'power') {
            const actRaw = String(body['action'] ?? 'start');
            const act =
              actRaw === 'pause' || actRaw === 'stop_today' ? actRaw : 'start';
            const updated = await bundle.orchestrator.setWorkflowPower(
              wfHandler.workflowId,
              act,
            );
            return { status: 200, jsonBody: updated };
          }

          if (subaction === 'policy') {
            const updated = await bundle.orchestrator.updateWorkflowPolicy(
              wfHandler.workflowId,
              {
                enabled:
                  typeof body['enabled'] === 'boolean' ? body['enabled'] : undefined,
                customDailyFloorUsd:
                  typeof body['customDailyFloorUsd'] === 'number'
                    ? body['customDailyFloorUsd']
                    : undefined,
                customDailyCapUsd:
                  typeof body['customDailyCapUsd'] === 'number'
                    ? body['customDailyCapUsd']
                    : undefined,
                intensityProfile:
                  typeof body['intensityProfile'] === 'string'
                    ? (body['intensityProfile'] as WorkflowIntensityProfile)
                    : undefined,
              },
            );
            return { status: 200, jsonBody: updated };
          }

          if (subaction === 'tick') {
            const triggered = await bundle.orchestrator.triggerWorkflowTick(
              wfHandler.workflowId,
            );
            return { status: 200, jsonBody: triggered };
          }
        }

        const report = await bundle.orchestrator.buildDailyStatusReport();
        return {
          status: 200,
          jsonBody: {
            storageMode: bundle.storageMode,
            registry: WORKFLOW_REGISTRY,
            report,
          },
        };
      } catch (err) {
        return {
          status: 500,
          jsonBody: {
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    },
  });
}
