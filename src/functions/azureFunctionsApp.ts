import { app, type HttpRequest, type HttpResponseInit, type InvocationContext, type Timer } from '@azure/functions';
import {
  renderAppIconPng,
  renderAppIconSvg,
  renderServiceWorkerJs,
  renderWebManifestJson,
} from '../dashboard/pwaAssets.js';
import { renderControlDeckHtml } from '../dashboard/uiTemplate.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import { createRuntimeBundle } from '../runtime/bootstrap.js';
import {
  WORKFLOW_REGISTRY,
  type WorkflowIntensityProfile,
} from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';

const ICON_180 = renderAppIconPng(180);
const ICON_192 = renderAppIconPng(192);
const ICON_512 = renderAppIconPng(512);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-functions-key',
  'Access-Control-Max-Age': '86400',
};

function corsJson(status: number, body: unknown): HttpResponseInit {
  return {
    status,
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': 'no-store',
    },
    jsonBody: body,
  };
}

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
        return corsJson(200, result);
      },
    });

    app.http(`worker-${definition.shortCode}-health`, {
      methods: ['GET'],
      authLevel: 'function',
      route: 'health',
      handler: async (): Promise<HttpResponseInit> =>
        corsJson(200, {
          role: 'worker',
          workflowId: definition.id,
          schedule: definition.scheduleCron,
        }),
    });

    return;
  }

  // Controller Role Triggers (5-minute tight FinOps budget enforcer)
  app.timer('controller-budget-enforcer-5m', {
    schedule: '0 */5 * * * *',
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

  // Static HTML Shell & Installable PWA Assets (/api/hud and /api/hud/{asset})
  app.http('controller-hud-ui', {
    methods: ['GET', 'OPTIONS'],
    authLevel: 'anonymous',
    route: 'hud/{asset?}',
    handler: async (req: HttpRequest): Promise<HttpResponseInit> => {
      if (req.method === 'OPTIONS') {
        return { status: 204, headers: CORS_HEADERS };
      }

      const asset = (req.params['asset'] ?? '').toLowerCase();
      if (asset === 'manifest.webmanifest') {
        return {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/manifest+json; charset=utf-8',
          },
          body: renderWebManifestJson('/api/hud'),
        };
      }
      if (asset === 'sw.js') {
        return {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/javascript; charset=utf-8',
            'Service-Worker-Allowed': '/api/',
          },
          body: renderServiceWorkerJs(),
        };
      }
      if (asset === 'icon.svg') {
        return {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'image/svg+xml; charset=utf-8',
          },
          body: renderAppIconSvg(),
        };
      }
      if (asset === 'icon-192.png') {
        return {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'image/png' },
          body: ICON_192,
        };
      }
      if (asset === 'icon-512.png') {
        return {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'image/png' },
          body: ICON_512,
        };
      }
      if (asset === 'apple-touch-icon.png') {
        return {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'image/png' },
          body: ICON_180,
        };
      }

      return {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
        body: renderControlDeckHtml(),
      };
    },
  });

  // Unauthenticated CORS preflight handler for /api/control/* so native Desktop & Mobile WebViews pass preflight before sending x-functions-key
  app.http('controller-status-cors-preflight', {
    methods: ['OPTIONS'],
    authLevel: 'anonymous',
    route: 'control/{action?}/{target?}/{subaction?}',
    handler: async (): Promise<HttpResponseInit> => ({
      status: 204,
      headers: CORS_HEADERS,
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
          const syncCostApi = req.query.get('sync') === '1';
          const report = await bundle.orchestrator.buildDailyStatusReport(new Date(), {
            syncCostApi,
          });
          const markdown = renderDailyReportMarkdown(report);
          return corsJson(200, {
            storageMode: bundle.storageMode,
            registry: WORKFLOW_REGISTRY,
            report,
            markdown,
          });
        }

        if (req.method === 'POST' && action === 'enforce') {
          const summary = await bundle.orchestrator.enforceBudgets();
          return corsJson(200, summary);
        }

        if (req.method === 'POST' && action === 'rearm') {
          const rearm = await bundle.orchestrator.rearmForNewUtcDay();
          return corsJson(200, rearm);
        }

        if (req.method === 'POST' && action === 'report') {
          const report = await bundle.orchestrator.buildDailyStatusReport();
          const outcome = await bundle.reporter.dispatch(report);
          return corsJson(200, { report, outcome });
        }

        if (req.method === 'POST' && action === 'power-all') {
          const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<
            string,
            unknown
          >;
          const mode =
            body['mode'] === 'pause_all' ? 'pause_all' : 'start_selected';
          const states = await bundle.orchestrator.setAllWorkflowsPower(
            mode,
            new Date(),
            { dispatchTickOnStart: mode === 'start_selected' },
          );
          return corsJson(200, { ok: true, mode, states });
        }

        if (req.method === 'POST' && action === 'boost-all') {
          const campaign = await bundle.stateStore.getCampaignState();
          if (campaign?.systemPaused) {
            await bundle.orchestrator.setAllWorkflowsPower('start_selected');
          }
          const states = await bundle.stateStore.listWorkflowStates();
          const activeIds = WORKFLOW_REGISTRY.map((w) => w.id).filter((id) => {
            const st = states.find((s) => s.workflowId === id);
            return (
              !st ||
              (st.enabled !== false &&
                (st.status === 'ACTIVE' ||
                  st.status === 'ERROR' ||
                  st.status === 'PAUSED_MANUAL'))
            );
          });
          await Promise.all(
            activeIds.map((id) => bundle.orchestrator.triggerWorkflowTick(id)),
          );
          return corsJson(200, {
            ok: true,
            triggeredCount: activeIds.length,
            activeIds,
          });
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
              new Date(),
              { dispatchTickOnStart: act === 'start' },
            );
            return corsJson(200, updated);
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
            return corsJson(200, updated);
          }

          if (subaction === 'tick') {
            const triggered = await bundle.orchestrator.triggerWorkflowTick(
              wfHandler.workflowId,
            );
            return corsJson(200, triggered);
          }
        }

        const report = await bundle.orchestrator.buildDailyStatusReport();
        return corsJson(200, {
          storageMode: bundle.storageMode,
          registry: WORKFLOW_REGISTRY,
          report,
        });
      } catch (err) {
        return corsJson(500, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  });
}
