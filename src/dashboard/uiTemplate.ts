export function renderControlDeckHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AzureReUpper — Tactical FinOps Control Deck</title>
  <style>
    :root {
      --void: #020617;
      --canvas: #0b1120;
      --panel: #0f172a;
      --panel-hi: #162238;
      --border: #1e293b;
      --border-hi: #334155;
      --cyan: #00f0ff;
      --sky: #38bdf8;
      --emerald: #10b981;
      --amber: #f59e0b;
      --rose: #f43f5e;
      --text: #f8fafc;
      --muted: #94a3b8;
      --dim: #64748b;
      --mono: 'Cascadia Code', 'JetBrains Mono', Consolas, monospace;
      --sans: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background-color: var(--void);
      background-image:
        radial-gradient(circle at 50% 0%, rgba(0, 240, 255, 0.08) 0%, transparent 55%),
        linear-gradient(to right, rgba(30, 41, 59, 0.45) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(30, 41, 59, 0.45) 1px, transparent 1px);
      background-size: 100% 100%, 36px 36px, 36px 36px;
      color: var(--text);
      font-family: var(--sans);
      min-height: 100vh;
    }

    .mono { font-family: var(--mono); }

    /* Top Ribbon */
    .ribbon {
      background: rgba(2, 6, 23, 0.94);
      border-bottom: 1px solid var(--border);
      padding: 8px 18px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      font-family: var(--mono);
      font-size: 11px;
      position: sticky;
      top: 0;
      z-index: 40;
      backdrop-filter: blur(10px);
    }
    .pulse-dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
      margin-right: 6px;
      animation: pulse 2s infinite;
    }
    .pulse-dot.paused { background: var(--amber); box-shadow: 0 0 8px var(--amber); animation: none; }
    .pulse-dot.offline { background: var(--rose); box-shadow: none; animation: none; }

    @keyframes pulse {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(1.3); opacity: 0.55; }
    }

    .wrap {
      max-width: 1360px;
      margin: 0 auto;
      padding: 18px 20px 36px;
    }

    /* Header & Fleet Command Bar */
    .deck-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      flex-wrap: wrap;
      gap: 14px;
      margin-bottom: 16px;
    }
    .brand-title {
      font-size: 22px;
      font-weight: 800;
      letter-spacing: -0.3px;
      margin: 0;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand-tag {
      font-family: var(--mono);
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 6px;
      background: rgba(0, 240, 255, 0.12);
      border: 1px solid rgba(0, 240, 255, 0.4);
      color: var(--cyan);
      font-weight: 700;
    }
    .brand-sub {
      font-size: 12px;
      color: var(--muted);
      margin-top: 4px;
    }

    .cmd-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    button {
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 700;
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hi);
      background: var(--panel);
      color: var(--text);
      cursor: pointer;
      transition: all 140ms ease;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    button:hover:not(:disabled) {
      border-color: var(--cyan);
      color: var(--cyan);
      transform: translateY(-1px);
    }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button.btn-cyan {
      background: var(--cyan);
      color: var(--void);
      border-color: var(--cyan);
      box-shadow: 0 0 18px rgba(0, 240, 255, 0.22);
    }
    button.btn-cyan:hover:not(:disabled) {
      background: var(--sky);
      border-color: var(--sky);
      color: var(--void);
    }
    button.btn-emerald {
      background: rgba(16, 185, 129, 0.16);
      border-color: rgba(16, 185, 129, 0.5);
      color: #34d399;
    }
    button.btn-amber {
      background: rgba(245, 158, 11, 0.15);
      border-color: rgba(245, 158, 11, 0.5);
      color: #fbbf24;
    }
    button.btn-rose {
      background: rgba(244, 63, 94, 0.14);
      border-color: rgba(244, 63, 94, 0.45);
      color: #fb7185;
    }
    button.btn-sm {
      padding: 5px 9px;
      font-size: 10.5px;
      border-radius: 6px;
    }

    /* KPI Strip */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .reticle-box {
      position: relative;
      background: linear-gradient(180deg, rgba(15, 23, 42, 0.95) 0%, rgba(2, 6, 23, 0.95) 100%);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 16px;
    }
    .reticle-box::before {
      content: '';
      position: absolute;
      top: -1px;
      right: -1px;
      width: 10px;
      height: 10px;
      border-top: 2px solid var(--cyan);
      border-right: 2px solid var(--cyan);
      border-top-right-radius: 4px;
      pointer-events: none;
    }
    .kpi-label {
      font-family: var(--mono);
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--muted);
    }
    .kpi-val {
      font-family: var(--mono);
      font-size: 26px;
      font-weight: 800;
      margin-top: 5px;
      color: var(--text);
    }
    .kpi-sub {
      font-size: 11.5px;
      color: var(--dim);
      margin-top: 5px;
    }

    /* Progress Bars */
    .bar-track {
      width: 100%;
      height: 8px;
      background: #020617;
      border: 1px solid var(--border);
      border-radius: 999px;
      overflow: hidden;
      margin-top: 8px;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 280ms ease;
    }

    /* Workflow Cards Grid */
    .wf-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }
    .wf-card {
      background: linear-gradient(180deg, rgba(15, 23, 42, 0.96) 0%, rgba(2, 6, 23, 0.96) 100%);
      border: 1px solid var(--border);
      border-radius: 13px;
      padding: 15px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 12px;
      transition: border-color 160ms ease, box-shadow 160ms ease;
    }
    .wf-card.wf-active {
      border-color: rgba(0, 240, 255, 0.42);
      box-shadow: 0 8px 26px -10px rgba(0, 240, 255, 0.14);
    }
    .wf-card.wf-paused {
      opacity: 0.76;
      border-color: #1e293b;
    }
    .wf-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 8px;
    }
    .wf-code {
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 800;
      color: var(--cyan);
      background: rgba(0, 240, 255, 0.1);
      border: 1px solid rgba(0, 240, 255, 0.35);
      padding: 2px 7px;
      border-radius: 5px;
    }
    .yield-pill {
      font-family: var(--mono);
      font-size: 10px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 5px;
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.35);
      color: var(--sky);
    }
    .yield-pill.high {
      background: rgba(16, 185, 129, 0.15);
      border-color: rgba(16, 185, 129, 0.45);
      color: #34d399;
    }

    .status-badge {
      font-family: var(--mono);
      font-size: 10.5px;
      font-weight: 800;
      padding: 3px 8px;
      border-radius: 999px;
    }
    .st-ACTIVE { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); }
    .st-STOPPED_DAILY_BUDGET { background: rgba(0, 240, 255, 0.14); color: var(--cyan); border: 1px solid rgba(0, 240, 255, 0.4); }
    .st-PAUSED_MANUAL { background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4); }
    .st-HALTED_GLOBAL_CAP, .st-ERROR { background: rgba(244, 63, 94, 0.16); color: #fb7185; border: 1px solid rgba(244, 63, 94, 0.4); }

    .wf-title {
      font-size: 15.5px;
      font-weight: 800;
      margin: 6px 0 2px;
      color: #fff;
    }
    .wf-rate {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--sky);
    }

    .spend-box {
      background: rgba(2, 6, 23, 0.85);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 10px 12px;
    }
    .spend-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-family: var(--mono);
      font-size: 12px;
    }

    .policy-row {
      display: grid;
      grid-template-columns: 1fr 1fr 1.25fr auto;
      gap: 6px;
      align-items: end;
      padding-top: 6px;
      border-top: 1px solid var(--border);
    }
    .field-lbl {
      display: block;
      font-family: var(--mono);
      font-size: 9.5px;
      color: var(--muted);
      margin-bottom: 3px;
      text-transform: uppercase;
    }
    .inp {
      width: 100%;
      background: #020617;
      border: 1px solid var(--border-hi);
      color: var(--text);
      border-radius: 6px;
      padding: 5px 7px;
      font-family: var(--mono);
      font-size: 11.5px;
    }
    .inp:focus {
      outline: none;
      border-color: var(--cyan);
    }

    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      justify-content: space-between;
      align-items: center;
    }

    /* Toggle Switch */
    .switch-wrap {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
      user-select: none;
    }
    .switch-wrap input { accent-color: var(--cyan); width: 15px; height: 15px; cursor: pointer; }

    /* History & Logs Split */
    .bottom-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    @media (max-width: 960px) {
      .bottom-grid { grid-template-columns: 1fr; }
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    th, td {
      padding: 8px 10px;
      text-align: left;
      border-bottom: 1px solid var(--border);
    }
    th {
      font-family: var(--mono);
      font-size: 10.5px;
      text-transform: uppercase;
      color: var(--muted);
    }

    /* COMPACT FLOATING HUD MODE */
    body.compact-hud .hide-compact { display: none !important; }
    body.compact-hud .wrap { padding: 10px 12px; max-width: 100%; }
    body.compact-hud .kpi-grid { grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px; }
    body.compact-hud .kpi-val { font-size: 19px; }
    body.compact-hud .wf-grid { grid-template-columns: 1fr; gap: 7px; margin-bottom: 8px; }
    body.compact-hud .wf-card { padding: 9px 11px; gap: 6px; }
    body.compact-hud .wf-title { font-size: 13px; margin: 2px 0 0; }

    /* Toast */
    #toast {
      position: fixed;
      bottom: 18px;
      right: 18px;
      background: #0f172a;
      border: 1px solid var(--cyan);
      color: var(--text);
      padding: 10px 14px;
      border-radius: 9px;
      font-family: var(--mono);
      font-size: 12px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.65);
      display: none;
      z-index: 90;
    }

    /* Key Modal */
    #auth-modal {
      position: fixed;
      inset: 0;
      background: rgba(2, 6, 23, 0.9);
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 100;
      padding: 20px;
    }
    .modal-card {
      background: var(--panel);
      border: 1px solid var(--cyan);
      border-radius: 14px;
      padding: 24px;
      max-width: 460px;
      width: 100%;
    }
  </style>
</head>
<body>
  <div class="ribbon">
    <div>
      <span id="conn-dot" class="pulse-dot"></span>
      <span id="conn-text" style="color:var(--cyan);font-weight:700;">CONNECTING TO AZURE CONTROL PLANE...</span>
    </div>
    <div style="display:flex;gap:14px;align-items:center;color:var(--muted);">
      <span id="clock-readout">--:--:-- UTC</span>
      <span class="hide-compact">|</span>
      <span class="hide-compact" id="rearm-countdown">Next 00:05 UTC Dawn Re-Arm: --h --m</span>
      <button class="btn-sm" onclick="toggleCompactHud()" id="btn-hud-mode">🪟 Compact Floating HUD</button>
    </div>
  </div>

  <div class="wrap">
    <div class="deck-header">
      <div>
        <h1 class="brand-title">
          <span>AZUREREUPPER</span>
          <span class="brand-tag">v1.2.0 FINOPS DECK</span>
        </h1>
        <div class="brand-sub hide-compact">
          Permanent Azure Table Ledger &bull; Select High-Yield Workflows &bull; Start / Pause / Custom Daily Min–Max Controls
        </div>
      </div>

      <div class="cmd-bar">
        <button class="btn-emerald" onclick="powerAll('start_selected')">▶ Start Selected</button>
        <button class="btn-amber" onclick="powerAll('pause_all')">⏸ Pause All</button>
        <button class="btn-cyan" onclick="boostAllActive()">⚡ Run Active Now</button>
        <button class="hide-compact" onclick="triggerAction('/enforce', 'Synced Azure Cost Management & enforced caps')">🔄 Sync Billing</button>
        <button class="hide-compact" onclick="triggerAction('/report', 'Dispatched Daily Status Report email')">✉ Send Report</button>
      </div>
    </div>

    <!-- 4 KPI CARDS -->
    <div class="kpi-grid">
      <div class="reticle-box">
        <div class="kpi-label">60-Day Compiled Total (Permanent)</div>
        <div class="kpi-val" id="kpi-cum">$0.0000</div>
        <div class="bar-track"><div id="bar-cum" class="bar-fill" style="width:0%;background:var(--cyan);"></div></div>
        <div class="kpi-sub" id="kpi-cum-sub">Hard Ceiling: $480.00 (&lt;$500 Tier Rule)</div>
      </div>

      <div class="reticle-box">
        <div class="kpi-label">Current UTC Cycle Spend</div>
        <div class="kpi-val" id="kpi-today" style="color:var(--sky);">$0.0000</div>
        <div class="bar-track"><div id="bar-today" class="bar-fill" style="width:0%;background:var(--emerald);"></div></div>
        <div class="kpi-sub" id="kpi-today-sub">Target across selected runners</div>
      </div>

      <div class="reticle-box hide-compact">
        <div class="kpi-label">Campaign Streak &amp; 60d Projection</div>
        <div class="kpi-val" id="kpi-day">Day 1 / 60</div>
        <div class="kpi-sub" id="kpi-proj">Projected 60-Day Spend: $0.00</div>
      </div>

      <div class="reticle-box hide-compact">
        <div class="kpi-label">Runner Fleet Telemetry</div>
        <div class="kpi-val" id="kpi-fleet">0 / 7 Active</div>
        <div class="kpi-sub" id="kpi-fleet-sub">0 met daily floor today &bull; 0 paused</div>
      </div>
    </div>

    <!-- 7 WORKFLOW CARDS -->
    <div class="wf-grid" id="wf-grid"></div>

    <!-- MULTI-DAY COMPILED HISTORY & ACTIVITY LOG -->
    <div class="bottom-grid hide-compact">
      <div class="reticle-box">
        <div class="kpi-label" style="margin-bottom:10px;">Compiled Multi-Day Spend History (Persisted in Azure Table Storage)</div>
        <table>
          <thead>
            <tr>
              <th>UTC Date</th>
              <th>Compiled Spend</th>
              <th>Runs</th>
              <th>Items Org</th>
              <th>Met $1+ Target</th>
            </tr>
          </thead>
          <tbody id="history-rows"></tbody>
        </table>
      </div>

      <div class="reticle-box">
        <div class="kpi-label" style="margin-bottom:10px;">Live Runner Action Log</div>
        <div id="action-log" class="mono" style="font-size:11.5px;line-height:1.55;color:var(--muted);max-height:260px;overflow-y:auto;"></div>
      </div>
    </div>
  </div>

  <div id="toast"></div>

  <div id="auth-modal">
    <div class="modal-card">
      <div class="kpi-label" style="color:var(--cyan);">Azure Function Master Key Required</div>
      <h2 style="margin:8px 0 8px;font-size:18px;">Connect to AzureReUpper Control Plane</h2>
      <p style="font-size:12.5px;color:var(--muted);line-height:1.5;margin-bottom:14px;">
        Paste your Controller Function Key once. It is stored locally in this browser window and never transmitted in public URLs.
      </p>
      <input id="auth-key-input" type="password" class="inp" placeholder="Paste Function Master Key..." style="margin-bottom:12px;padding:9px;" />
      <button class="btn-cyan" style="width:100%;justify-content:center;" onclick="saveAuthKey()">Connect Control Deck</button>
    </div>
  </div>

  <script>
    // Extract #key=... from URL hash on first launch from Desktop Launcher, store in localStorage, and scrub URL bar
    (function bootstrapAuthFromHash() {
      const h = window.location.hash || '';
      if (h.startsWith('#key=')) {
        const k = decodeURIComponent(h.slice(5).trim());
        if (k) {
          localStorage.setItem('azurereupper_hud_key', k);
        }
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      if (localStorage.getItem('azurereupper_compact') === '1') {
        document.body.classList.add('compact-hud');
      }
    })();

    const isCloudFunctionsRoute = window.location.pathname.includes('/api/hud');
    const API_BASE = isCloudFunctionsRoute ? '/api/control' : '/api/control';

    let latestState = null;
    let userEditingInput = false;

    function showToast(msg, isError) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.borderColor = isError ? 'var(--rose)' : 'var(--cyan)';
      el.style.display = 'block';
      clearTimeout(window.__toastTimer);
      window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3400);
    }

    function saveAuthKey() {
      const val = document.getElementById('auth-key-input').value.trim();
      if (!val) return;
      localStorage.setItem('azurereupper_hud_key', val);
      document.getElementById('auth-modal').style.display = 'none';
      refreshStatus();
    }

    async function apiCall(subPath, method = 'GET', bodyObj = undefined) {
      const headers = { 'Accept': 'application/json' };
      const savedKey = localStorage.getItem('azurereupper_hud_key') || '';
      if (savedKey) {
        headers['x-functions-key'] = savedKey;
        headers['Authorization'] = 'Bearer ' + savedKey;
      }
      if (bodyObj !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      const res = await fetch(API_BASE + subPath, {
        method,
        headers,
        body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined
      });

      if (res.status === 401 || res.status === 403) {
        document.getElementById('auth-modal').style.display = 'flex';
        throw new Error('Authentication required');
      }
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(txt || ('HTTP ' + res.status));
      }
      return res.json();
    }

    function toggleCompactHud() {
      const compact = document.body.classList.toggle('compact-hud');
      localStorage.setItem('azurereupper_compact', compact ? '1' : '0');
      document.getElementById('btn-hud-mode').textContent = compact
        ? '⛶ Expand Full Deck'
        : '🪟 Compact Floating HUD';
      try {
        if (compact) window.resizeTo(440, 620);
        else window.resizeTo(1280, 880);
      } catch (_) {}
    }

    async function triggerAction(subPath, toastLabel) {
      try {
        showToast('Executing...');
        await apiCall(subPath, 'POST');
        showToast(toastLabel);
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function powerAll(mode) {
      try {
        showToast(mode === 'pause_all' ? 'Pausing all 7 Azure runners...' : 'Starting selected Azure runners...');
        await apiCall('/power-all', 'POST', { mode });
        showToast(mode === 'pause_all' ? 'All 7 runners paused.' : 'Selected runners active.');
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function boostAllActive() {
      try {
        showToast('Dispatching parallel execution ticks to active runners...');
        const r = await apiCall('/boost-all', 'POST');
        showToast('Dispatched ticks to ' + (r.triggeredCount || 0) + ' active workflows!');
        setTimeout(refreshStatus, 3000);
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfPower(wfId, action) {
      try {
        showToast(action.toUpperCase() + ' -> ' + wfId + '...');
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/power', 'POST', { action });
        showToast(wfId + ': ' + action + ' applied.');
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfTick(wfId) {
      try {
        showToast('Triggering live batch on ' + wfId + '...');
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/tick', 'POST');
        showToast('Batch running on ' + wfId + ' — watch spend climb!');
        setTimeout(refreshStatus, 3000);
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfToggleInclude(wfId, checked) {
      try {
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/policy', 'POST', { enabled: checked });
        showToast(wfId + (checked ? ' included & started.' : ' excluded & paused.'));
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfSavePolicy(wfId) {
      try {
        const floorVal = parseFloat(document.getElementById('fl-' + wfId).value);
        const capVal = parseFloat(document.getElementById('cp-' + wfId).value);
        const profVal = document.getElementById('pr-' + wfId).value;
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/policy', 'POST', {
          customDailyFloorUsd: floorVal,
          customDailyCapUsd: capVal,
          intensityProfile: profVal
        });
        userEditingInput = false;
        showToast('Saved daily policy for ' + wfId);
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    function statusLabel(st) {
      if (st === 'ACTIVE') return 'ACTIVE';
      if (st === 'STOPPED_DAILY_BUDGET') return 'DAILY TARGET MET';
      if (st === 'PAUSED_MANUAL') return 'PAUSED';
      if (st === 'HALTED_GLOBAL_CAP') return 'CAP HALTED';
      if (st === 'COMPLETED_60_DAY_CAMPAIGN') return '60D COMPLETE';
      return st;
    }

    function renderDeck(payload) {
      latestState = payload;
      const r = payload.report;
      const registry = payload.registry || [];
      const configs = r.workflowConfigs || [];
      const history = r.dailyHistory || [];

      const activeCount = r.workflows.filter(w => w.status === 'ACTIVE').length;
      const metCount = r.workflows.filter(w => w.status === 'STOPPED_DAILY_BUDGET').length;
      const pausedCount = r.workflows.filter(w => w.status === 'PAUSED_MANUAL').length;

      const dot = document.getElementById('conn-dot');
      const connTxt = document.getElementById('conn-text');
      dot.className = 'pulse-dot' + (activeCount === 0 ? ' paused' : '');
      connTxt.textContent = activeCount > 0
        ? ('LIVE AZURE CONTROL PLANE • ' + activeCount + ' RUNNERS ACTIVE')
        : ('CONTROL PLANE ONLINE • ALL RUNNERS RESTING/PAUSED');

      // KPIs
      document.getElementById('kpi-cum').textContent = '$' + r.cumulativeTotalSpendUsd.toFixed(4);
      const cumPct = Math.min(100, (r.cumulativeTotalSpendUsd / r.globalCapUsd) * 100);
      document.getElementById('bar-cum').style.width = cumPct + '%';
      document.getElementById('kpi-cum-sub').textContent =
        'Compiled across ' + Math.max(1, history.length) + ' UTC day(s) / $' + r.globalCapUsd.toFixed(2) + ' Cap';

      const selectedDailyTargetSum = configs.reduce((acc, c) => {
        const en = c.enabled !== false;
        const fl = typeof c.customDailyFloorUsd === 'number' ? c.customDailyFloorUsd : r.dailyTargetFloorUsd;
        return en ? acc + fl : acc;
      }, 0);

      document.getElementById('kpi-today').textContent = '$' + r.totalDailySpendUsd.toFixed(4);
      const todayPct = selectedDailyTargetSum > 0
        ? Math.min(100, (r.totalDailySpendUsd / selectedDailyTargetSum) * 100)
        : 0;
      document.getElementById('bar-today').style.width = todayPct + '%';
      document.getElementById('kpi-today-sub').textContent =
        'UTC Cycle (' + r.reportDateUtc + ') Target: $' + selectedDailyTargetSum.toFixed(2) + '/day';

      document.getElementById('kpi-day').textContent = 'Day ' + r.campaignDay + ' / ' + r.targetCampaignDays;
      const projEl = document.getElementById('kpi-proj');
      projEl.textContent = 'Projected 60d Total: $' + r.projected60DaySpendUsd.toFixed(2) +
        (r.projected60DaySpendUsd < 500 ? ' (<$500 OK)' : ' (OVER $500 — LOWER CAPS!)');
      projEl.style.color = r.projected60DaySpendUsd < 500 ? 'var(--emerald)' : 'var(--rose)';

      document.getElementById('kpi-fleet').textContent = activeCount + ' / 7 Active';
      document.getElementById('kpi-fleet-sub').textContent =
        metCount + ' hit $1+ target today • ' + pausedCount + ' paused';

      if (!userEditingInput) {
        document.getElementById('wf-grid').innerHTML = r.workflows.map(w => {
          const meta = registry.find(x => x.id === w.workflowId) || {};
          const cfg = configs.find(x => x.workflowId === w.workflowId) || {};
          const enabled = cfg.enabled !== false && w.status !== 'PAUSED_MANUAL';
          const floorUsd = typeof cfg.customDailyFloorUsd === 'number' ? cfg.customDailyFloorUsd : r.dailyTargetFloorUsd;
          const capUsd = typeof cfg.customDailyCapUsd === 'number' ? cfg.customDailyCapUsd : r.dailyHardLimitUsd;
          const profile = cfg.intensityProfile || 'balanced';
          const lifetimeUsd = typeof cfg.totalLifetimeSpendUsd === 'number' ? cfg.totalLifetimeSpendUsd : w.effectiveSpendUsd;
          const lifetimeRuns = typeof cfg.totalLifetimeRuns === 'number' ? cfg.totalLifetimeRuns : w.runsCount;

          const pct = capUsd > 0 ? Math.min(100, (w.effectiveSpendUsd / capUsd) * 100) : 0;
          const barColor = w.effectiveSpendUsd >= floorUsd
            ? 'var(--emerald)'
            : (w.status === 'PAUSED_MANUAL' ? 'var(--amber)' : 'var(--cyan)');
          const isHighYield = (meta.billableYieldTier || '').includes('HIGH');

          return '<div class="wf-card ' + (w.status === 'ACTIVE' ? 'wf-active' : (w.status === 'PAUSED_MANUAL' ? 'wf-paused' : '')) + '">' +
            '<div>' +
              '<div class="wf-top">' +
                '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
                  '<span class="wf-code">' + (meta.shortCode || '').toUpperCase() + '</span>' +
                  '<span class="yield-pill ' + (isHighYield ? 'high' : '') + '">' + (meta.billableYieldTier || 'AI + CLOUD') + '</span>' +
                '</div>' +
                '<span class="status-badge st-' + w.status + '">' + statusLabel(w.status) + '</span>' +
              '</div>' +
              '<div class="wf-title">' + (meta.displayName || w.workflowId) + '</div>' +
              '<div class="wf-rate hide-compact">' + (meta.defaultRateNote || meta.azureServiceCategory || '') + '</div>' +
            '</div>' +

            '<div class="spend-box">' +
              '<div class="spend-row">' +
                '<span style="color:var(--muted);">Today: <strong style="color:#fff;">$' + w.effectiveSpendUsd.toFixed(4) + '</strong> / $' + floorUsd.toFixed(2) + '–$' + capUsd.toFixed(2) + '</span>' +
                '<span style="color:var(--sky);font-size:11px;">All-Time: <strong>$' + lifetimeUsd.toFixed(4) + '</strong></span>' +
              '</div>' +
              '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%;background:' + barColor + ';"></div></div>' +
              '<div class="spend-row hide-compact" style="margin-top:6px;font-size:10.5px;color:var(--dim);">' +
                '<span>Today Runs: ' + w.runsCount + ' (Total: ' + lifetimeRuns + ')</span>' +
                '<span>AI Tokens: ' + ((w.aiPromptTokens || 0) + (w.aiCompletionTokens || 0)).toLocaleString() + '</span>' +
              '</div>' +
            '</div>' +

            '<div class="policy-row hide-compact">' +
              '<div>' +
                '<label class="field-lbl">Min Floor ($)</label>' +
                '<input id="fl-' + w.workflowId + '" type="number" step="0.05" min="0" max="10" value="' + floorUsd.toFixed(2) + '" onfocus="userEditingInput=true" class="inp" />' +
              '</div>' +
              '<div>' +
                '<label class="field-lbl">Max Cap ($)</label>' +
                '<input id="cp-' + w.workflowId + '" type="number" step="0.05" min="0.10" max="10" value="' + capUsd.toFixed(2) + '" onfocus="userEditingInput=true" class="inp" />' +
              '</div>' +
              '<div>' +
                '<label class="field-lbl">Burn Rate</label>' +
                '<select id="pr-' + w.workflowId + '" onfocus="userEditingInput=true" class="inp">' +
                  '<option value="eco"' + (profile === 'eco' ? ' selected' : '') + '>Eco (6x/hr)</option>' +
                  '<option value="balanced"' + (profile === 'balanced' ? ' selected' : '') + '>Balanced (20x/hr)</option>' +
                  '<option value="high-yield"' + (profile === 'high-yield' ? ' selected' : '') + '>High-Yield (32x/hr)</option>' +
                  '<option value="turbo"' + (profile === 'turbo' ? ' selected' : '') + '>Turbo (46x/hr)</option>' +
                '</select>' +
              '</div>' +
              '<button class="btn-sm btn-cyan" onclick="wfSavePolicy(\\'' + w.workflowId + '\\')">Save</button>' +
            '</div>' +

            '<div class="btn-row">' +
              '<label class="switch-wrap">' +
                '<input type="checkbox" ' + (enabled ? 'checked' : '') + ' onchange="wfToggleInclude(\\'' + w.workflowId + '\\', this.checked)" />' +
                '<span>Include in 60d</span>' +
              '</label>' +
              '<div style="display:flex;gap:5px;">' +
                (w.status === 'ACTIVE'
                  ? '<button class="btn-sm btn-amber" onclick="wfPower(\\'' + w.workflowId + '\\', \\'pause\\')">⏸ Pause</button>' +
                    '<button class="btn-sm" title="Stop for rest of today; auto-rearms at 00:05 UTC" onclick="wfPower(\\'' + w.workflowId + '\\', \\'stop_today\\')">⏹ Rest Today</button>'
                  : '<button class="btn-sm btn-emerald" onclick="wfPower(\\'' + w.workflowId + '\\', \\'start\\')">▶ Start</button>') +
                '<button class="btn-sm btn-cyan" onclick="wfTick(\\'' + w.workflowId + '\\')">⚡ Run Tick</button>' +
              '</div>' +
            '</div>' +
          '</div>';
        }).join('');
      }

      // History Table
      document.getElementById('history-rows').innerHTML = history.length === 0
        ? '<tr><td colspan="5" style="color:var(--dim);">No ledger rows recorded yet. Click ⚡ Run Active Now!</td></tr>'
        : history.map(h =>
            '<tr class="mono">' +
              '<td>' + h.dateUtc + '</td>' +
              '<td style="color:var(--cyan);font-weight:700;">$' + h.workflowSpendUsd.toFixed(4) + '</td>' +
              '<td>' + h.runsCount + '</td>' +
              '<td>' + h.itemsOrganized + '</td>' +
              '<td>' + h.workflowsMetTarget + ' / 7</td>' +
            '</tr>'
          ).join('');

      // Action Log
      const actionLines = [];
      r.workflows.forEach(w => {
        const short = w.workflowId.slice(0, 4).toUpperCase();
        (w.recentActions || []).slice(-3).forEach(a => {
          actionLines.push('[' + short + '] ' + a);
        });
      });
      document.getElementById('action-log').innerHTML = actionLines.length === 0
        ? 'Runners standing by. Click ⚡ Run Active Now or any workflow ⚡ Run Tick button to watch live execution.'
        : actionLines.map(l => '<div style="margin-bottom:5px;">&rsaquo; ' + l.replace(/</g, '&lt;') + '</div>').join('');
    }

    async function refreshStatus() {
      try {
        const data = await apiCall('/status', 'GET');
        // Normalize response whether controller returned DailyStatusReport directly or { report, registry }
        const normalized = data.report ? data : { report: data, registry: data.registry || [] };
        renderDeck(normalized);
      } catch (e) {
        if (e.message !== 'Authentication required') {
          document.getElementById('conn-dot').className = 'pulse-dot offline';
          document.getElementById('conn-text').textContent = 'RECONNECTING TO CONTROL PLANE...';
        }
      }
    }

    function updateClocks() {
      const now = new Date();
      const utcStr = now.toISOString().slice(11, 19) + ' UTC';
      const localStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      document.getElementById('clock-readout').textContent = utcStr + ' (' + localStr + ' Local)';

      // Next 00:05 UTC countdown
      const nextRearm = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5, 0));
      if (nextRearm <= now) nextRearm.setUTCDate(nextRearm.getUTCDate() + 1);
      const diffMin = Math.floor((nextRearm - now) / 60000);
      const hh = Math.floor(diffMin / 60);
      const mm = diffMin % 60;
      document.getElementById('rearm-countdown').textContent = 'Next 00:05 UTC Dawn Re-Arm: ' + hh + 'h ' + mm + 'm';
    }

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.policy-row')) {
        userEditingInput = false;
      }
    });

    updateClocks();
    setInterval(updateClocks, 1000);
    refreshStatus();
    setInterval(refreshStatus, 6000);
  </script>
</body>
</html>`;
}
