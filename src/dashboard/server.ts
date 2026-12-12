import http from 'node:http';
import type { RuntimeBundle } from '../runtime/bootstrap.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';

function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AzureReUpper — 60-Day Autonomous FinOps Control Plane</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #131b29;
      --border: #233047;
      --text: #e6edf3;
      --muted: #8b9bb4;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
      --mono: 'Cascadia Code', 'Fira Code', Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      padding: 24px;
    }
    .container { max-width: 1200px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 16px;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    h1 { margin: 0; font-size: 22px; letter-spacing: -0.3px; }
    .subtitle { color: var(--muted); font-size: 13px; margin-top: 4px; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    button {
      background: #1e293b;
      color: var(--text);
      border: 1px solid var(--border);
      padding: 8px 14px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { border-color: var(--accent); }
    button.primary { background: #0284c7; border-color: #0284c7; color: #fff; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    .kpi {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
    }
    .kpi-label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; }
    .kpi-val { font-size: 26px; font-weight: 700; font-family: var(--mono); margin-top: 6px; }
    .kpi-sub { color: var(--muted); font-size: 12px; margin-top: 6px; }
    table {
      width: 100%;
      border-collapse: collapse;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
      font-size: 13px;
    }
    th, td {
      padding: 12px 14px;
      text-align: left;
      border-bottom: 1px solid var(--border);
    }
    th { color: var(--muted); font-weight: 600; background: #0f1623; }
    .mono { font-family: var(--mono); }
    .badge {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      font-family: var(--mono);
    }
    .badge-ACTIVE { background: rgba(34,197,94,0.15); color: var(--ok); }
    .badge-STOPPED_DAILY_BUDGET { background: rgba(245,158,11,0.15); color: var(--warn); }
    .badge-HALTED_GLOBAL_CAP, .badge-ERROR { background: rgba(239,68,68,0.15); color: var(--danger); }
    .meter {
      width: 120px;
      height: 8px;
      background: #0b0f17;
      border-radius: 4px;
      overflow: hidden;
      border: 1px solid var(--border);
    }
    .meter-fill { height: 100%; background: var(--accent); transition: width 0.25s; }
    pre {
      background: var(--panel);
      border: 1px solid var(--border);
      padding: 16px;
      border-radius: 8px;
      overflow-x: auto;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.5;
      margin-top: 24px;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>AzureReUpper Control Plane</h1>
        <div class="subtitle">7-Workflow Autonomous Azure &amp; AI Hygiene | $1.00/Day Individual Circuit Breaker | 60-Day Tier Qualification</div>
      </div>
      <div class="actions">
        <button onclick="refresh()">Refresh</button>
        <button onclick="trigger('/api/enforce')">Enforce $1 Budgets Now</button>
        <button class="primary" onclick="trigger('/api/report')">Dispatch Daily Report</button>
      </div>
    </header>

    <div class="kpi-grid" id="kpis"></div>

    <table>
      <thead>
        <tr>
          <th>Workflow</th>
          <th>Azure Service Meter</th>
          <th>Status</th>
          <th>Runs</th>
          <th>Org / Scanned</th>
          <th>Daily Spend vs $1.00</th>
          <th>Meter</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody id="wf-rows"></tbody>
    </table>

    <pre id="markdown-preview">Loading live ledger...</pre>
  </div>

  <script>
    async function api(path, method = 'GET') {
      const res = await fetch(path, { method });
      if (!res.ok) {
        const err = await res.text();
        alert('Error: ' + err);
        throw new Error(err);
      }
      return res.json();
    }

    async function trigger(path) {
      await api(path, 'POST');
      await refresh();
    }

    async function refresh() {
      const data = await api('/api/status');
      const r = data.report;
      const registry = data.registry;

      document.getElementById('kpis').innerHTML = [
        {
          label: '60-Day Campaign Progress',
          val: 'Day ' + r.campaignDay + ' / ' + r.targetCampaignDays,
          sub: 'Continuous Active Streak: ' + r.activeStreakDays + ' days'
        },
        {
          label: 'Today Total Spend',
          val: '$' + r.totalDailySpendUsd.toFixed(4),
          sub: 'Control Plane Overhead: $' + r.controlPlaneDailySpendUsd.toFixed(4)
        },
        {
          label: 'Cumulative Campaign Spend',
          val: '$' + r.cumulativeTotalSpendUsd.toFixed(4),
          sub: 'Hard Ceiling: $' + r.globalCapUsd.toFixed(2) + ' (<$500 Target)'
        },
        {
          label: '60-Day Projected Total',
          val: '$' + r.projected60DaySpendUsd.toFixed(2),
          sub: r.dryRunMode ? 'Mode: DRY-RUN' : 'Mode: LIVE AUTONOMOUS'
        }
      ].map(k => '<div class="kpi"><div class="kpi-label">' + k.label + '</div><div class="kpi-val">' + k.val + '</div><div class="kpi-sub">' + k.sub + '</div></div>').join('');

      document.getElementById('wf-rows').innerHTML = r.workflows.map(w => {
        const meta = registry.find(x => x.id === w.workflowId) || {};
        const pct = Math.min(100, (w.effectiveSpendUsd / r.dailyHardLimitUsd) * 100);
        const fillColor = pct >= 100 ? '#ef4444' : pct >= 85 ? '#f59e0b' : '#38bdf8';
        return '<tr>' +
          '<td><strong>' + (meta.shortCode || '').toUpperCase() + '</strong> ' + (meta.displayName || w.workflowId) + '</td>' +
          '<td>' + (meta.azureServiceCategory || '') + '</td>' +
          '<td><span class="badge badge-' + w.status + '">' + w.status + '</span></td>' +
          '<td class="mono">' + w.runsCount + '</td>' +
          '<td class="mono">' + w.itemsOrganized + ' / ' + w.itemsScanned + '</td>' +
          '<td class="mono">$' + w.effectiveSpendUsd.toFixed(4) + ' / $' + r.dailyHardLimitUsd.toFixed(2) + '</td>' +
          '<td><div class="meter"><div class="meter-fill" style="width:' + pct + '%;background:' + fillColor + '"></div></div></td>' +
          '<td><button onclick="trigger(\\'/api/run/' + w.workflowId + '\\')">Run Tick</button></td>' +
        '</tr>';
      }).join('');

      document.getElementById('markdown-preview').textContent = data.markdown;
    }

    refresh();
  </script>
</body>
</html>`;
}

export function createDashboardServer(bundle: RuntimeBundle): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const configuredToken = bundle.config.dashboardToken;
      if (configuredToken.length > 0 && req.url?.startsWith('/api/')) {
        const auth = req.headers['authorization'] ?? '';
        if (auth !== `Bearer ${configuredToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

      const method = req.method ?? 'GET';
      const urlObj = new URL(req.url ?? '/', 'http://localhost');
      const pathname = urlObj.pathname;

      if (method === 'GET' && pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderDashboardHtml());
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, storageMode: bundle.storageMode }));
        return;
      }

      if (method === 'GET' && pathname === '/api/status') {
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

      if (method === 'POST' && pathname === '/api/enforce') {
        const summary = await bundle.orchestrator.enforceBudgets();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(summary));
        return;
      }

      if (method === 'POST' && pathname === '/api/report') {
        const report = await bundle.orchestrator.buildDailyStatusReport();
        const outcome = await bundle.reporter.dispatch(report);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ report, outcome }));
        return;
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
