import http from 'node:http';
import type { RuntimeBundle } from '../runtime/bootstrap.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import {
  WORKFLOW_REGISTRY,
  type WorkflowIntensityProfile,
} from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';
import { renderControlDeckHtml } from './uiTemplate.js';

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export function createDashboardServer(bundle: RuntimeBundle): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const urlObj = new URL(req.url ?? '/', 'http://localhost');
      const pathname = urlObj.pathname;

      if (method === 'GET' && (pathname === '/' || pathname === '/api/hud')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderControlDeckHtml());
        return;
      }

      const configuredToken = bundle.config.dashboardToken;
      if (configuredToken.length > 0 && pathname.startsWith('/api/')) {
        const auth = req.headers['authorization'] ?? '';
        const fnKey = req.headers['x-functions-key'] ?? '';
        if (auth !== `Bearer ${configuredToken}` && fnKey !== configuredToken) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

      if (method === 'GET' && pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, storageMode: bundle.storageMode }));
        return;
      }

      if (
        method === 'GET' &&
        (pathname === '/api/status' || pathname === '/api/control/status')
      ) {
        const report = await bundle.orchestrator.buildDailyStatusReport();
        const markdown = renderDailyReportMarkdown(report);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            storageMode: bundle.storageMode,
            registry: WORKFLOW_REGISTRY,
            report,
            markdown,
          }),
        );
        return;
      }

      if (
        method === 'POST' &&
        (pathname === '/api/enforce' || pathname === '/api/control/enforce')
      ) {
        const summary = await bundle.orchestrator.enforceBudgets();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(summary));
        return;
      }

      if (
        method === 'POST' &&
        (pathname === '/api/rearm' || pathname === '/api/control/rearm')
      ) {
        const rearm = await bundle.orchestrator.rearmForNewUtcDay();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rearm));
        return;
      }

      if (
        method === 'POST' &&
        (pathname === '/api/report' || pathname === '/api/control/report')
      ) {
        const report = await bundle.orchestrator.buildDailyStatusReport();
        const outcome = await bundle.reporter.dispatch(report);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ report, outcome }));
        return;
      }

      if (method === 'POST' && pathname === '/api/control/power-all') {
        const body = await readJsonBody(req);
        const mode = body['mode'] === 'pause_all' ? 'pause_all' : 'start_selected';
        const states = await bundle.orchestrator.setAllWorkflowsPower(mode);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mode, states }));
        return;
      }

      if (method === 'POST' && pathname === '/api/control/boost-all') {
        const states = await bundle.stateStore.listWorkflowStates();
        const activeIds = WORKFLOW_REGISTRY.map((w) => w.id).filter((id) => {
          const st = states.find((s) => s.workflowId === id);
          return !st || (st.enabled !== false && st.status === 'ACTIVE');
        });
        await Promise.all(
          activeIds.map((id) => bundle.orchestrator.triggerWorkflowTick(id)),
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, triggeredCount: activeIds.length, activeIds }));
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
          );
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(updated));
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
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(updated));
          return;
        }

        if (subAction === 'tick') {
          const triggered = await bundle.orchestrator.triggerWorkflowTick(
            handler.workflowId,
          );
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(triggered));
          return;
        }
      }

      if (method === 'POST' && pathname.startsWith('/api/run/')) {
        const wfParam = decodeURIComponent(pathname.slice('/api/run/'.length));
        const handler = resolveWorkflowHandler(wfParam);
        const result = await bundle.orchestrator.runWorkflow(handler.workflowId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: message }));
    }
  });
}
