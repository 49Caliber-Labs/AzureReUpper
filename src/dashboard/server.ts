import http from 'node:http';
import type { RuntimeBundle } from '../runtime/bootstrap.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import {
  WORKFLOW_REGISTRY,
  type WorkflowIntensityProfile,
} from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';
import {
  renderAppIconPng,
  renderAppIconSvg,
  renderServiceWorkerJs,
  renderWebManifestJson,
} from './pwaAssets.js';
import { renderControlDeckHtml } from './uiTemplate.js';

const ICON_180 = renderAppIconPng(180);
const ICON_192 = renderAppIconPng(192);
const ICON_512 = renderAppIconPng(512);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-functions-key',
  'Access-Control-Max-Age': '86400',
};

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

export function createDashboardServer(bundle: RuntimeBundle): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const urlObj = new URL(req.url ?? '/', 'http://localhost');
      const pathname = urlObj.pathname;

      if (method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/api/hud' || pathname === '/api/hud/')) {
        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(renderControlDeckHtml());
        return;
      }

      if (
        method === 'GET' &&
        (pathname === '/manifest.webmanifest' || pathname === '/api/hud/manifest.webmanifest')
      ) {
        const basePath = pathname.startsWith('/api/hud') ? '/api/hud' : '/';
        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': 'application/manifest+json; charset=utf-8',
        });
        res.end(renderWebManifestJson(basePath === '/' ? '' : basePath));
        return;
      }

      if (method === 'GET' && (pathname === '/sw.js' || pathname === '/api/hud/sw.js')) {
        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': 'application/javascript; charset=utf-8',
          'Service-Worker-Allowed': '/',
        });
        res.end(renderServiceWorkerJs());
        return;
      }

      if (method === 'GET' && (pathname === '/icon.svg' || pathname === '/api/hud/icon.svg')) {
        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': 'image/svg+xml; charset=utf-8',
        });
        res.end(renderAppIconSvg());
        return;
      }

      if (
        method === 'GET' &&
        (pathname === '/icon-192.png' || pathname === '/api/hud/icon-192.png')
      ) {
        res.writeHead(200, { ...CORS_HEADERS, 'Content-Type': 'image/png' });
        res.end(ICON_192);
        return;
      }

      if (
        method === 'GET' &&
        (pathname === '/icon-512.png' || pathname === '/api/hud/icon-512.png')
      ) {
        res.writeHead(200, { ...CORS_HEADERS, 'Content-Type': 'image/png' });
        res.end(ICON_512);
        return;
      }

      if (
        method === 'GET' &&
        (pathname === '/apple-touch-icon.png' || pathname === '/api/hud/apple-touch-icon.png')
      ) {
        res.writeHead(200, { ...CORS_HEADERS, 'Content-Type': 'image/png' });
        res.end(ICON_180);
        return;
      }

      const configuredToken = bundle.config.dashboardToken;
      if (configuredToken.length > 0 && pathname.startsWith('/api/')) {
        const auth = req.headers['authorization'] ?? '';
        const fnKey = req.headers['x-functions-key'] ?? '';
        if (auth !== `Bearer ${configuredToken}` && fnKey !== configuredToken) {
          writeJson(res, 401, { error: 'Unauthorized' });
          return;
        }
      }

      if (method === 'GET' && pathname === '/api/health') {
        writeJson(res, 200, { ok: true, storageMode: bundle.storageMode });
        return;
      }

      if (
        method === 'GET' &&
        (pathname === '/api/status' || pathname === '/api/control/status')
      ) {
        const syncCostApi = urlObj.searchParams.get('sync') === '1';
        const report = await bundle.orchestrator.buildDailyStatusReport(new Date(), {
          syncCostApi,
        });
        const markdown = renderDailyReportMarkdown(report);
        writeJson(res, 200, {
          storageMode: bundle.storageMode,
          registry: WORKFLOW_REGISTRY,
          report,
          markdown,
        });
        return;
      }

      if (
        method === 'POST' &&
        (pathname === '/api/enforce' || pathname === '/api/control/enforce')
      ) {
        const summary = await bundle.orchestrator.enforceBudgets();
        writeJson(res, 200, summary);
        return;
      }

      if (
        method === 'POST' &&
        (pathname === '/api/rearm' || pathname === '/api/control/rearm')
      ) {
        const rearm = await bundle.orchestrator.rearmForNewUtcDay();
        writeJson(res, 200, rearm);
        return;
      }

      if (
        method === 'POST' &&
        (pathname === '/api/report' || pathname === '/api/control/report')
      ) {
        const report = await bundle.orchestrator.buildDailyStatusReport();
        const outcome = await bundle.reporter.dispatch(report);
        writeJson(res, 200, { report, outcome });
        return;
      }

      if (method === 'POST' && pathname === '/api/control/power-all') {
        const body = await readJsonBody(req);
        const mode = body['mode'] === 'pause_all' ? 'pause_all' : 'start_selected';
        const states = await bundle.orchestrator.setAllWorkflowsPower(mode, new Date(), {
          dispatchTickOnStart: mode === 'start_selected',
        });
        writeJson(res, 200, { ok: true, mode, states });
        return;
      }

      if (method === 'POST' && pathname === '/api/control/boost-all') {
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
        writeJson(res, 200, { ok: true, triggeredCount: activeIds.length, activeIds });
        return;
      }

      // Per-workflow control routes: /api/control/workflow/:id/{power|policy|tick}
      const wfMatch = pathname.match(/^\/api\/control\/workflow\/([^/]+)\/(power|policy|tick)$/);
      if (method === 'POST' && wfMatch) {
        const wfParam = decodeURIComponent(wfMatch[1] ?? '');
        const subAction = wfMatch[2];
        const handler = resolveWorkflowHandler(wfParam);
        const body = await readJsonBody(req);

        if (subAction === 'power') {
          const actRaw = String(body['action'] ?? 'start');
          const act =
            actRaw === 'pause' || actRaw === 'stop_today' ? actRaw : 'start';
          const updated = await bundle.orchestrator.setWorkflowPower(
            handler.workflowId,
            act,
            new Date(),
            { dispatchTickOnStart: act === 'start' },
          );
          writeJson(res, 200, updated);
          return;
        }

        if (subAction === 'policy') {
          const updated = await bundle.orchestrator.updateWorkflowPolicy(
            handler.workflowId,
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
          writeJson(res, 200, updated);
          return;
        }

        if (subAction === 'tick') {
          const triggered = await bundle.orchestrator.triggerWorkflowTick(
            handler.workflowId,
          );
          writeJson(res, 200, triggered);
          return;
        }
      }

      if (method === 'POST' && pathname.startsWith('/api/run/')) {
        const wfParam = decodeURIComponent(pathname.slice('/api/run/'.length));
        const handler = resolveWorkflowHandler(wfParam);
        const result = await bundle.orchestrator.runWorkflow(handler.workflowId);
        writeJson(res, 200, result);
        return;
      }

      writeJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      console.error('[DashboardServer] Request error:', err);
      writeJson(res, 500, { error: 'Internal server error' });
    }
  });
}
