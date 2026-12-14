export interface RenderControlDeckOptions {
  readonly standaloneClient?: boolean;
}

export function renderControlDeckHtml(options?: RenderControlDeckOptions): string {
  const isStandaloneBuild = options?.standaloneClient === true;
  const assetPrefix = isStandaloneBuild ? './' : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#020617" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="AzureReUpper" />
  <title>AzureReUpper — Tactical FinOps Control Deck</title>
  <link id="pwa-manifest-link" rel="manifest" href="${assetPrefix}manifest.webmanifest" />
  <link id="pwa-icon-svg" rel="icon" type="image/svg+xml" href="${assetPrefix}icon.svg" />
  <link id="pwa-touch-icon" rel="apple-touch-icon" href="${assetPrefix}apple-touch-icon.png" />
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
      --emerald: #22c55e;
      --amber: #f59e0b;
      --orange: #f97316;
      --red: #ef4444;
      --rose: #f43f5e;
      --hc-gold: #facc15;
      --hc-ivory: #fef08a;
      --text: #f8fafc;
      --muted: #94a3b8;
      --dim: #64748b;
      --mono: 'Cascadia Code', 'JetBrains Mono', 'SF Mono', Consolas, monospace;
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
      -webkit-tap-highlight-color: transparent;
    }

    .mono {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
    }

    /* Top Ribbon */
    .ribbon {
      background: rgba(2, 6, 23, 0.96);
      border-bottom: 1px solid var(--border);
      padding: calc(8px + env(safe-area-inset-top, 0px)) 16px 8px;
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
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
      margin-right: 7px;
      animation: pulse 2s infinite;
    }
    .pulse-dot.paused { background: var(--red); box-shadow: 0 0 8px var(--red); animation: none; }
    .pulse-dot.warning { background: var(--amber); box-shadow: 0 0 10px var(--orange); animation: pulse 1.3s infinite; }
    .pulse-dot.offline { background: var(--rose); box-shadow: none; animation: none; }

    @keyframes pulse {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(1.3); opacity: 0.55; }
    }

    .wrap {
      max-width: 1380px;
      margin: 0 auto;
      padding: 16px max(16px, env(safe-area-inset-right, 0px)) calc(36px + env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
    }

    /* Header & Master System Switch Bar */
    .deck-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 14px;
      margin-bottom: 14px;
      padding: 12px 16px;
      background: rgba(15, 23, 42, 0.92);
      border: 1.5px solid var(--border-hi);
      border-radius: 12px;
    }
    .brand-title {
      font-size: 21px;
      font-weight: 800;
      letter-spacing: -0.3px;
      margin: 0;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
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
    .sys-pill {
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 900;
      padding: 4px 10px;
      border-radius: 999px;
      border: 2px solid var(--emerald);
      color: #4ade80;
      background: #020617;
    }
    .sys-pill.off {
      border-color: var(--red);
      color: #fca5a5;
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
      padding: 9px 13px;
      border-radius: 8px;
      border: 1.5px solid var(--border-hi);
      background: var(--panel);
      color: var(--text);
      cursor: pointer;
      transition: all 140ms ease;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      touch-action: manipulation;
    }
    button:hover:not(:disabled) {
      border-color: var(--cyan);
      color: var(--cyan);
      transform: translateY(-1px);
    }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button.btn-power-on {
      background: #16a34a;
      border-color: #4ade80;
      color: #ffffff;
      font-size: 12.5px;
      font-weight: 900;
      box-shadow: 0 0 18px rgba(34, 197, 94, 0.35);
    }
    button.btn-power-on:hover:not(:disabled) {
      background: #22c55e;
      border-color: #86efac;
      color: #020617;
    }
    button.btn-power-off {
      background: rgba(239, 68, 68, 0.2);
      border-color: #ef4444;
      color: #fca5a5;
      font-size: 12px;
      font-weight: 800;
    }
    button.btn-power-off:hover:not(:disabled) {
      background: #ef4444;
      border-color: #fca5a5;
      color: #ffffff;
    }
    button.btn-cyan {
      background: var(--cyan);
      color: var(--void);
      border-color: var(--cyan);
      font-weight: 900;
      box-shadow: 0 0 16px rgba(0, 240, 255, 0.22);
    }
    button.btn-cyan:hover:not(:disabled) {
      background: var(--sky);
      border-color: var(--sky);
      color: var(--void);
    }
    button.btn-emerald {
      background: #15803d;
      border-color: #4ade80;
      color: #ffffff;
      font-weight: 900;
    }
    button.btn-emerald:hover:not(:disabled) {
      background: #22c55e;
      color: #020617;
    }
    button.btn-rose {
      background: rgba(239, 68, 68, 0.18);
      border-color: #ef4444;
      color: #fca5a5;
    }
    button.btn-sm {
      padding: 6px 10px;
      font-size: 11px;
      border-radius: 6px;
    }

    /* Color-Coded Quick-Read Legend Bar */
    .status-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      margin-bottom: 14px;
      padding: 9px 14px;
      background: rgba(15, 23, 42, 0.9);
      border: 1px solid var(--border);
      border-radius: 10px;
      font-family: var(--mono);
      font-size: 11.5px;
    }
    .legend-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 4px 11px;
      border-radius: 999px;
      font-weight: 900;
      background: #020617;
    }
    .legend-pill.lg-active {
      border: 2px solid var(--emerald);
      color: #4ade80;
      box-shadow: 0 0 10px rgba(34, 197, 94, 0.25);
    }
    .legend-pill.lg-stopped {
      border: 2px solid var(--red);
      color: #f87171;
      box-shadow: 0 0 10px rgba(239, 68, 68, 0.25);
    }
    .legend-pill.lg-error {
      border: 2px solid var(--amber);
      color: #fbbf24;
      box-shadow: 0 0 10px rgba(249, 115, 22, 0.25);
    }
    .legend-swatch {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      display: inline-block;
    }

    /* HERO DAILY SPEND TRACKER + SECONDARY KPI GRID */
    .hero-grid {
      display: grid;
      grid-template-columns: 1.7fr 1fr 1fr;
      gap: 14px;
      margin-bottom: 18px;
    }
    @media (max-width: 1040px) {
      .hero-grid { grid-template-columns: 1fr; }
    }

    .reticle-box {
      position: relative;
      background: linear-gradient(180deg, rgba(15, 23, 42, 0.96) 0%, rgba(2, 6, 23, 0.96) 100%);
      border: 1.5px solid var(--border);
      border-radius: 13px;
      padding: 15px 18px;
    }
    .reticle-box.kpi-daily-hc {
      background: #000000;
      border: 3px solid var(--hc-gold);
      box-shadow: 0 0 0 3px rgba(250, 204, 21, 0.16), 0 14px 34px -8px rgba(250, 204, 21, 0.35);
    }

    .hc-tag {
      display: inline-block;
      background: var(--hc-gold);
      color: #000000;
      font-family: var(--mono);
      font-size: 10.5px;
      font-weight: 900;
      letter-spacing: 0.6px;
      padding: 3px 8px;
      border-radius: 5px;
      text-transform: uppercase;
    }
    .kpi-label {
      font-family: var(--mono);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: var(--muted);
      font-weight: 700;
    }
    .kpi-val {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 27px;
      font-weight: 800;
      margin-top: 6px;
      color: var(--text);
    }
    .hero-dollar-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 6px;
    }
    .kpi-val.hc-dollar {
      font-size: 44px;
      line-height: 1.05;
      font-weight: 900;
      color: #ffffff;
      text-shadow: 0 0 20px rgba(250, 204, 21, 0.4);
      letter-spacing: -1px;
      margin-top: 0;
    }
    .day-streak-box {
      font-family: var(--mono);
      text-align: right;
    }
    .day-streak-main {
      font-size: 16px;
      font-weight: 900;
      color: var(--hc-gold);
    }
    .day-streak-sub {
      font-size: 11px;
      color: var(--hc-ivory);
      margin-top: 2px;
    }
    .hero-meta-strip {
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 10px;
      padding-top: 9px;
      border-top: 1px solid rgba(250, 204, 21, 0.28);
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--hc-ivory);
    }
    .kpi-sub {
      font-size: 11.5px;
      color: var(--muted);
      margin-top: 6px;
      font-family: var(--mono);
    }

    /* Progress Bars */
    .bar-track {
      width: 100%;
      height: 9px;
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

    /* Workflow Cards Grid & High-Visibility Color-Coded Outlines */
    .wf-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 375px), 1fr));
      gap: 15px;
      margin-bottom: 22px;
    }
    .wf-card {
      background: linear-gradient(180deg, rgba(15, 23, 42, 0.98) 0%, rgba(2, 6, 23, 0.98) 100%);
      border: 3px solid var(--border);
      border-radius: 13px;
      padding: 15px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 11px;
      transition: border-color 160ms ease, box-shadow 160ms ease;
    }

    /* ACTIVE -> BRIGHT GREEN OUTLINE */
    .wf-card.state-active {
      border-color: #22c55e;
      box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.2), 0 10px 28px -8px rgba(34, 197, 94, 0.4);
    }

    /* STOPPED (Target Met or Paused) -> CRISP RED OUTLINE */
    .wf-card.state-stopped {
      border-color: #ef4444;
      box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.2), 0 10px 28px -8px rgba(239, 68, 68, 0.4);
    }

    /* ERROR -> AMBER / YELLOW OUTLINE */
    .wf-card.state-error {
      border-color: #f59e0b;
      box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.24), 0 10px 28px -8px rgba(249, 115, 22, 0.45);
    }

    .wf-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 8px;
    }
    .wf-code {
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 900;
      color: var(--cyan);
      background: rgba(0, 240, 255, 0.12);
      border: 1px solid rgba(0, 240, 255, 0.4);
      padding: 2px 8px;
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
      background: rgba(34, 197, 94, 0.15);
      border-color: rgba(34, 197, 94, 0.45);
      color: #4ade80;
    }

    .status-badge {
      font-family: var(--mono);
      font-size: 10.5px;
      font-weight: 900;
      padding: 4px 10px;
      border-radius: 999px;
      letter-spacing: 0.3px;
      white-space: nowrap;
    }
    .badge-active {
      background: rgba(34, 197, 94, 0.22);
      color: #4ade80;
      border: 1.5px solid #22c55e;
    }
    .badge-stopped {
      background: rgba(239, 68, 68, 0.22);
      color: #fca5a5;
      border: 1.5px solid #ef4444;
    }
    .badge-error {
      background: rgba(245, 158, 11, 0.24);
      color: #fde047;
      border: 1.5px solid #f97316;
    }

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

    .error-banner {
      background: rgba(249, 115, 22, 0.15);
      border: 1px solid #f59e0b;
      color: #fde68a;
      border-radius: 8px;
      padding: 7px 9px;
      font-family: var(--mono);
      font-size: 10.5px;
      line-height: 1.4;
      word-break: break-word;
    }

    /* Per-Workflow Today Spend + Running Total Box */
    .spend-box {
      background: rgba(2, 6, 23, 0.94);
      border: 1px solid var(--border-hi);
      border-radius: 10px;
      padding: 10px 12px;
    }
    .daily-usd-plate {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      background: #000000;
      border: 2px solid var(--hc-gold);
      border-radius: 8px;
      padding: 7px 10px;
      margin-bottom: 7px;
    }
    .daily-usd-main {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .daily-usd-amount {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 22px;
      font-weight: 900;
      color: #ffffff;
      letter-spacing: -0.4px;
    }
    .daily-usd-band {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 11px;
      font-weight: 700;
      color: var(--hc-ivory);
    }
    .spend-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 6px;
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 11.5px;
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
      padding: 6px 7px;
      font-family: var(--mono);
      font-size: 12px;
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
    .switch-wrap input { accent-color: var(--cyan); width: 16px; height: 16px; cursor: pointer; }

    /* Consecutive Daily Spend Ledger & Logs */
    .bottom-grid {
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 14px;
    }
    @media (max-width: 960px) {
      .bottom-grid { grid-template-columns: 1fr; }
    }
    @media (max-width: 600px) {
      .policy-row { grid-template-columns: 1fr 1fr; }
      .kpi-val.hc-dollar { font-size: 34px; }
      .daily-usd-amount { font-size: 19px; }
    }

    .table-wrap { overflow-x: auto; }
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
    .hc-table-usd {
      display: inline-block;
      background: #000000;
      color: #ffffff;
      border: 1.5px solid var(--hc-gold);
      padding: 2px 8px;
      border-radius: 6px;
      font-weight: 900;
    }

    /* COMPACT FLOATING HUD MODE */
    body.compact-hud .hide-compact { display: none !important; }
    body.compact-hud .wrap { padding: 10px 12px; max-width: 100%; }
    body.compact-hud .deck-header { padding: 10px 12px; margin-bottom: 10px; }
    body.compact-hud .hero-grid { grid-template-columns: 1fr; gap: 8px; margin-bottom: 10px; }
    body.compact-hud .kpi-val.hc-dollar { font-size: 32px; }
    body.compact-hud .wf-grid { grid-template-columns: 1fr; gap: 9px; margin-bottom: 8px; }
    body.compact-hud .wf-card { padding: 10px 12px; gap: 7px; }
    body.compact-hud .wf-title { font-size: 13.5px; margin: 2px 0 0; }
    body.compact-hud .daily-usd-amount { font-size: 18px; }

    /* Toast */
    #toast {
      position: fixed;
      bottom: calc(18px + env(safe-area-inset-bottom, 0px));
      right: 18px;
      max-width: calc(100vw - 36px);
      background: #0f172a;
      border: 1.5px solid var(--cyan);
      color: var(--text);
      padding: 10px 14px;
      border-radius: 9px;
      font-family: var(--mono);
      font-size: 12px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.75);
      display: none;
      z-index: 90;
    }

    /* Endpoint Modal */
    #auth-modal {
      position: fixed;
      inset: 0;
      background: rgba(2, 6, 23, 0.92);
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 100;
      padding: 20px;
    }
    .modal-card {
      background: var(--panel);
      border: 2px solid var(--cyan);
      border-radius: 14px;
      padding: 22px;
      max-width: 500px;
      width: 100%;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.8);
    }
  </style>
</head>
<body>
  <div class="ribbon">
    <div>
      <span id="conn-dot" class="pulse-dot"></span>
      <span id="conn-text" style="color:var(--cyan);font-weight:700;">CONNECTING TO AZURE CONTROL PLANE...</span>
    </div>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;color:var(--muted);">
      <span id="clock-readout">--:--:-- UTC</span>
      <span class="hide-compact">|</span>
      <span class="hide-compact" id="rearm-countdown">Next Day Reset ($0.00): --h --m</span>
      <button class="btn-sm" onclick="openConnectionModal()" title="Configure Azure Control Plane URL or Master Key">🔌 Endpoint</button>
      <button class="btn-sm" id="btn-pin-top" style="display:none;" onclick="toggleAlwaysOnTop()">📌 Pin on Top</button>
      <button class="btn-sm" onclick="toggleCompactHud()" id="btn-hud-mode">🪟 Compact HUD</button>
    </div>
  </div>

  <div class="wrap">
    <!-- MASTER SYSTEM CONTROL BAR -->
    <div class="deck-header">
      <div>
        <h1 class="brand-title">
          <span>AZUREREUPPER</span>
          <span class="brand-tag">v1.3.2 IRONCLAD FINOPS</span>
          <span id="sys-power-pill" class="sys-pill">● SYSTEM ONLINE</span>
        </h1>
        <div class="brand-sub hide-compact">
          Daily Spend Counter &bull; Automatic Next-Day Consecutive Rollover &bull; Per-Workflow Running Totals
        </div>
      </div>

      <div class="cmd-bar">
        <button class="btn-power-on" id="btn-master-on" onclick="powerAll('start_selected')">🟢 Turn System ON</button>
        <button class="btn-power-off" id="btn-master-off" onclick="powerAll('pause_all')">🔴 Turn System OFF</button>
        <button class="btn-cyan" onclick="boostAllActive()">⚡ Run Active Now</button>
        <button class="hide-compact" onclick="triggerAction('/enforce', 'Reconciled live Azure Cost Management actuals')">🔄 Sync Billing</button>
        <button class="hide-compact" onclick="triggerAction('/report', 'Dispatched Daily Status Report')">✉ Send Report</button>
      </div>
    </div>

    <!-- QUICK-READ COLOR CODE LEGEND -->
    <div class="status-legend">
      <span style="color:var(--muted);font-weight:800;margin-right:4px;">QUICK READ:</span>
      <span class="legend-pill lg-active">
        <span class="legend-swatch" style="background:var(--emerald);"></span>
        <span id="leg-active">ACTIVE: 0</span>
      </span>
      <span class="legend-pill lg-stopped">
        <span class="legend-swatch" style="background:var(--red);"></span>
        <span id="leg-stopped">STOPPED / MET: 0</span>
      </span>
      <span class="legend-pill lg-error">
        <span class="legend-swatch" style="background:var(--amber);"></span>
        <span id="leg-error">ERROR: 0</span>
      </span>
      <span class="hide-compact" style="margin-left:auto;color:var(--hc-ivory);font-weight:700;">
        Green = Running &bull; Red = Stopped / Daily Target Met &bull; Amber = Needs Retry
      </span>
    </div>

    <!-- #1 HERO TRACKER: TODAY'S DAILY SPEND + CONSECUTIVE DAY ROLLOVER -->
    <div class="hero-grid">
      <div class="reticle-box kpi-daily-hc">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="kpi-label" style="color:var(--hc-ivory);font-size:12px;">TODAY'S TOTAL SPEND (RESETS EACH CONSECUTIVE DAY)</span>
          <span class="hc-tag" id="hero-date-tag">TODAY UTC</span>
        </div>

        <div class="hero-dollar-row">
          <div class="kpi-val hc-dollar" id="kpi-today">$0.0000</div>
          <div class="day-streak-box">
            <div class="day-streak-main" id="kpi-day">DAY 1 OF 60</div>
            <div class="day-streak-sub" id="kpi-streak">Consecutive Streak: 1 Day</div>
          </div>
        </div>

        <div class="bar-track" style="border-color:rgba(250,204,21,0.5);height:11px;margin-top:10px;">
          <div id="bar-today" class="bar-fill" style="width:0%;background:var(--hc-gold);"></div>
        </div>

        <div class="hero-meta-strip">
          <span id="kpi-today-sub">Daily Target: $7.21/day</span>
          <span id="kpi-yesterday">Previous Day Recorded: $0.0000</span>
          <span id="kpi-next-reset">Next Day Counter Reset: --h --m</span>
        </div>
      </div>

      <div class="reticle-box hide-compact">
        <div class="kpi-label">60-Day Campaign Running Total</div>
        <div class="kpi-val" id="kpi-cum">$0.0000</div>
        <div class="bar-track"><div id="bar-cum" class="bar-fill" style="width:0%;background:var(--cyan);"></div></div>
        <div class="kpi-sub" id="kpi-cum-sub">Hard Ceiling: $480.00 (&lt;$500 Tier Rule)</div>
        <div class="kpi-sub" id="kpi-proj" style="margin-top:4px;">Projected 60d Spend: $0.00</div>
      </div>

      <div class="reticle-box hide-compact">
        <div class="kpi-label">7-Workflow Fleet Status</div>
        <div class="kpi-val" id="kpi-fleet">0 / 7 Active</div>
        <div class="kpi-sub" id="kpi-fleet-sub">0 hit daily target &bull; 0 paused &bull; 0 error</div>
        <div class="kpi-sub" style="margin-top:6px;color:var(--sky);">
          Each workflow stops at [$1.03–$1.10]/day &amp; restarts at 00:05 UTC.
        </div>
      </div>
    </div>

    <!-- 7 WORKFLOW CARDS -->
    <div class="wf-grid" id="wf-grid"></div>

    <!-- RECORDED CONSECUTIVE DAILY SPEND LEDGER & ACTION LOG -->
    <div class="bottom-grid hide-compact">
      <div class="reticle-box">
        <div class="kpi-label" style="margin-bottom:10px;">Recorded Daily Spend Ledger (Permanent Day-by-Day Archive)</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Day #</th>
                <th>UTC Date</th>
                <th>Recorded Day Spend</th>
                <th>Runs</th>
                <th>Met $1+ Target</th>
              </tr>
            </thead>
            <tbody id="history-rows"></tbody>
          </table>
        </div>
      </div>

      <div class="reticle-box">
        <div class="kpi-label" style="margin-bottom:10px;">Live Runner Action Log</div>
        <div id="action-log" class="mono" style="font-size:11.5px;line-height:1.55;color:var(--muted);max-height:260px;overflow-y:auto;"></div>
      </div>
    </div>
  </div>

  <div id="toast"></div>

  <!-- ENDPOINT MODAL -->
  <div id="auth-modal">
    <div class="modal-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div class="kpi-label" style="color:var(--cyan);">Control Plane Endpoint &amp; Authentication</div>
        <button class="btn-sm" onclick="closeConnectionModal()">✕</button>
      </div>
      <h2 style="margin:8px 0 8px;font-size:18px;">Connect AzureReUpper Client</h2>
      <p style="font-size:12px;color:var(--muted);line-height:1.5;margin-bottom:12px;">
        In <strong>Azure Cloud Shell</strong> (<code class="mono">https://shell.azure.com</code>), run <code class="mono" style="color:var(--hc-ivory);">bash infra/ops.sh hud</code> and paste the URL below—or click <strong>Use Local :4960</strong> for local preview mode.
      </p>

      <label class="field-lbl">Quick Paste (Full HUD Link with #key=... or Endpoint URL)</label>
      <input id="auth-url-input" type="url" class="inp" placeholder="https://func-azurereupper-ctrl.azurewebsites.net/api/hud#key=..." style="margin-bottom:10px;padding:9px;" oninput="handleQuickPasteInput(this.value)" />

      <label class="field-lbl">Function Master Key (leave blank for local --local-ledger server)</label>
      <input id="auth-key-input" type="password" class="inp" placeholder="Paste Function Master Key..." style="margin-bottom:14px;padding:9px;" />

      <div style="display:flex;gap:8px;">
        <button class="btn-cyan" style="flex:1;justify-content:center;" onclick="saveConnectionSettings()">Save &amp; Connect</button>
        <button style="justify-content:center;" onclick="useLocalhostPreset()">Use Local :4960</button>
      </div>
    </div>
  </div>

  <script>
    const IS_STANDALONE_CLIENT = ${isStandaloneBuild ? 'true' : 'false'};

    function normalizeEndpointOrigin(rawUrl) {
      if (!rawUrl) return '';
      const trimmed = rawUrl.trim();
      if (!trimmed) return '';
      try {
        const u = new URL(trimmed);
        if (u.hash && u.hash.startsWith('#key=')) {
          const extractedKey = decodeURIComponent(u.hash.slice(5).trim());
          if (extractedKey) {
            localStorage.setItem('azurereupper_hud_key', extractedKey);
          }
        }
        return u.origin;
      } catch (_) {
        return trimmed.replace(/\\/api\\/.*$/, '').replace(/\\/+$/, '');
      }
    }

    function resolveApiBase() {
      const savedEndpoint = localStorage.getItem('azurereupper_endpoint_origin') || '';
      if (savedEndpoint) {
        return savedEndpoint.replace(/\\/+$/, '') + '/api/control';
      }
      const proto = window.location.protocol;
      const isNativeShell =
        IS_STANDALONE_CLIENT ||
        proto === 'file:' ||
        proto === 'capacitor:' ||
        (window.location.hostname === 'localhost' && window.location.port === '' && proto === 'https:');
      if (isNativeShell) {
        return '';
      }
      return '/api/control';
    }

    (function bootstrapClient() {
      if (!IS_STANDALONE_CLIENT && window.location.pathname.endsWith('/api/hud')) {
        document.getElementById('pwa-manifest-link').setAttribute('href', '/api/hud/manifest.webmanifest');
        document.getElementById('pwa-icon-svg').setAttribute('href', '/api/hud/icon.svg');
        document.getElementById('pwa-touch-icon').setAttribute('href', '/api/hud/apple-touch-icon.png');
      }

      const h = window.location.hash || '';
      if (h.startsWith('#key=')) {
        const k = decodeURIComponent(h.slice(5).trim());
        if (k) {
          localStorage.setItem('azurereupper_hud_key', k);
        }
        try {
          history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (_) {}
      }

      const params = new URLSearchParams(window.location.search || '');
      const epParam = params.get('endpoint');
      if (epParam) {
        const norm = normalizeEndpointOrigin(epParam);
        if (norm) localStorage.setItem('azurereupper_endpoint_origin', norm);
      }

      if (localStorage.getItem('azurereupper_compact') === '1') {
        document.body.classList.add('compact-hud');
        document.getElementById('btn-hud-mode').textContent = '⛶ Expand Deck';
      }

      if (window.azureReUpperDesktop && typeof window.azureReUpperDesktop.toggleAlwaysOnTop === 'function') {
        document.getElementById('btn-pin-top').style.display = 'inline-flex';
      }

      if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
        const swUrl = window.location.pathname.includes('/api/hud') ? '/api/hud/sw.js' : './sw.js';
        navigator.serviceWorker.register(swUrl).catch(() => {});
      }
    })();

    let latestState = null;
    let userEditingInput = false;
    let pinnedOnTop = false;
    let powerBusy = false;

    function showToast(msg, isError) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.borderColor = isError ? 'var(--red)' : 'var(--cyan)';
      el.style.display = 'block';
      clearTimeout(window.__toastTimer);
      window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3800);
    }

    function openConnectionModal() {
      const savedOrigin = localStorage.getItem('azurereupper_endpoint_origin') ||
        ((window.location.protocol === 'http:' || window.location.protocol === 'https:') && !IS_STANDALONE_CLIENT ? window.location.origin : '');
      const savedKey = localStorage.getItem('azurereupper_hud_key') || '';
      document.getElementById('auth-url-input').value = savedOrigin;
      document.getElementById('auth-key-input').value = savedKey;
      document.getElementById('auth-modal').style.display = 'flex';
    }

    function closeConnectionModal() {
      document.getElementById('auth-modal').style.display = 'none';
    }

    function handleQuickPasteInput(val) {
      if (!val || !val.includes('#key=')) return;
      try {
        const u = new URL(val.trim());
        const keyPart = decodeURIComponent(u.hash.slice(5).trim());
        document.getElementById('auth-url-input').value = u.origin;
        if (keyPart) {
          document.getElementById('auth-key-input').value = keyPart;
        }
      } catch (_) {}
    }

    function useLocalhostPreset() {
      document.getElementById('auth-url-input').value = 'http://127.0.0.1:4960';
      document.getElementById('auth-key-input').value = '';
    }

    function saveConnectionSettings() {
      const rawUrl = document.getElementById('auth-url-input').value.trim();
      const rawKey = document.getElementById('auth-key-input').value.trim();

      if (rawUrl) {
        const origin = normalizeEndpointOrigin(rawUrl);
        if (origin) {
          localStorage.setItem('azurereupper_endpoint_origin', origin);
        }
      } else {
        localStorage.removeItem('azurereupper_endpoint_origin');
      }

      if (rawKey) {
        localStorage.setItem('azurereupper_hud_key', rawKey);
      } else if (!rawUrl.includes('#key=')) {
        localStorage.removeItem('azurereupper_hud_key');
      }

      if (window.azureReUpperDesktop && typeof window.azureReUpperDesktop.saveHudConnection === 'function') {
        const persistedOrigin = localStorage.getItem('azurereupper_endpoint_origin') || '';
        const persistedKey = localStorage.getItem('azurereupper_hud_key') || '';
        const fullHudUrl = persistedOrigin
          ? (persistedKey ? (persistedOrigin + '/api/hud#key=' + encodeURIComponent(persistedKey)) : persistedOrigin)
          : '';
        window.azureReUpperDesktop.saveHudConnection(fullHudUrl).catch(() => {});
      }

      document.getElementById('auth-modal').style.display = 'none';
      refreshStatus();
    }

    async function toggleAlwaysOnTop() {
      if (!window.azureReUpperDesktop) return;
      pinnedOnTop = await window.azureReUpperDesktop.toggleAlwaysOnTop();
      const btn = document.getElementById('btn-pin-top');
      btn.textContent = pinnedOnTop ? '📌 Pinned' : '📌 Pin on Top';
      btn.className = pinnedOnTop ? 'btn-sm btn-cyan' : 'btn-sm';
    }

    async function apiCall(subPath, method = 'GET', bodyObj = undefined) {
      const apiBase = resolveApiBase();
      if (!apiBase) {
        openConnectionModal();
        throw new Error('Endpoint configuration required');
      }

      const headers = { 'Accept': 'application/json' };
      const savedKey = localStorage.getItem('azurereupper_hud_key') || '';
      if (savedKey) {
        headers['x-functions-key'] = savedKey;
        headers['Authorization'] = 'Bearer ' + savedKey;
      }
      if (bodyObj !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      const fullUrl = apiBase + subPath;
      const serializedBody = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;

      if (window.azureReUpperDesktop && typeof window.azureReUpperDesktop.httpRequest === 'function') {
        const ipcRes = await window.azureReUpperDesktop.httpRequest({
          url: fullUrl,
          method,
          headers,
          body: serializedBody
        });
        if (ipcRes.status === 401 || ipcRes.status === 403) {
          openConnectionModal();
          throw new Error('Authentication required');
        }
        if (!ipcRes.ok) {
          throw new Error(ipcRes.text || ('HTTP ' + ipcRes.status));
        }
        return JSON.parse(ipcRes.text);
      }

      const res = await fetch(fullUrl, {
        method,
        headers,
        body: serializedBody
      });

      if (res.status === 401 || res.status === 403) {
        openConnectionModal();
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
        ? '⛶ Expand Deck'
        : '🪟 Compact HUD';
      if (window.azureReUpperDesktop && typeof window.azureReUpperDesktop.setCompactBounds === 'function') {
        window.azureReUpperDesktop.setCompactBounds(compact);
      } else {
        try {
          if (compact) window.resizeTo(470, 680);
          else window.resizeTo(1340, 900);
        } catch (_) {}
      }
    }

    async function triggerAction(subPath, toastLabel) {
      try {
        showToast('Working...');
        await apiCall(subPath, 'POST');
        showToast(toastLabel);
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    /**
     * Master System Power Switch — works seamlessly against BOTH v1.3.1+ and legacy v1.2.0 backends!
     */
    async function powerAll(mode) {
      if (powerBusy) return;
      powerBusy = true;
      try {
        if (mode === 'pause_all') {
          showToast('Turning System OFF (pausing all 7 runners)...');
          await apiCall('/power-all', 'POST', { mode: 'pause_all' });
          showToast('System PAUSED — click "Turn System ON" anytime to bring all runners back online.');
          await refreshStatus();
          return;
        }

        showToast('Turning System ON & waking Azure workflow runners...');
        const r = latestState && latestState.report ? latestState.report : null;
        const configs = (r && r.workflowConfigs) || [];
        const workflows = (r && r.workflows) || [];

        // Also explicitly start any paused/disabled runners so legacy v1.2.0 backends recover 100%
        const anyEnabled = configs.some(c => c.enabled !== false);
        const toWake = workflows.filter(w => {
          const cfg = configs.find(c => c.workflowId === w.workflowId) || {};
          const shouldInclude = !anyEnabled || cfg.enabled !== false;
          const floor = typeof cfg.customDailyFloorUsd === 'number' ? cfg.customDailyFloorUsd : (r ? r.dailyTargetFloorUsd : 1.03);
          const alreadyMetToday = floor > 0 && w.effectiveSpendUsd >= floor;
          return shouldInclude && !alreadyMetToday && w.status !== 'ACTIVE';
        });

        await apiCall('/power-all', 'POST', { mode: 'start_selected' });
        if (toWake.length > 0) {
          await Promise.all(
            toWake.map(w =>
              apiCall('/workflow/' + encodeURIComponent(w.workflowId) + '/power', 'POST', { action: 'start' }).catch(() => null)
            )
          );
        }
        await apiCall('/boost-all', 'POST').catch(() => null);
        showToast('System ONLINE — active workflows running toward daily target!');
        await refreshStatus();
        setTimeout(refreshStatus, 3500);
      } catch (e) {
        showToast('Error: ' + e.message, true);
      } finally {
        powerBusy = false;
      }
    }

    async function boostAllActive() {
      try {
        showToast('Dispatching live execution ticks to active runners...');
        const r = await apiCall('/boost-all', 'POST');
        showToast('Triggered ' + (r.triggeredCount || 0) + ' workflow(s) — watch Today Spend climb!');
        setTimeout(refreshStatus, 3000);
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfPower(wfId, action) {
      try {
        const label = action === 'start' ? 'Starting ' : (action === 'pause' ? 'Stopping ' : 'Finishing today on ');
        showToast(label + wfId + '...');
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/power', 'POST', { action });
        if (action === 'start') {
          await apiCall('/workflow/' + encodeURIComponent(wfId) + '/tick', 'POST').catch(() => null);
          showToast(wfId + ' is ONLINE & running!');
          setTimeout(refreshStatus, 3000);
        } else {
          showToast(wfId + ' stopped.');
        }
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfTick(wfId) {
      try {
        showToast('Running immediate batch on ' + wfId + '...');
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/tick', 'POST');
        showToast('Batch dispatched on ' + wfId + ' — watch Today USD update!');
        await refreshStatus();
        setTimeout(refreshStatus, 3500);
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    async function wfToggleInclude(wfId, checked) {
      try {
        await apiCall('/workflow/' + encodeURIComponent(wfId) + '/policy', 'POST', { enabled: checked });
        showToast(wfId + (checked ? ' included in 60-day rotation.' : ' excluded from rotation.'));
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
        showToast('Saved daily spend band for ' + wfId);
        await refreshStatus();
      } catch (e) {
        showToast('Error: ' + e.message, true);
      }
    }

    /**
     * Strict 3-color visual state resolver:
     * - GREEN ('state-active'): status === 'ACTIVE'
     * - AMBER ('state-error'): ONLY when status === 'ERROR' (never poisoned by stale historical errors!)
     * - RED ('state-stopped'): STOPPED_DAILY_BUDGET, PAUSED_MANUAL, HALTED_GLOBAL_CAP, COMPLETED_60_DAY_CAMPAIGN
     */
    function resolveVisualState(w) {
      if (w.status === 'ERROR') {
        return {
          category: 'error',
          cardClass: 'state-error',
          badgeClass: 'badge-error',
          label: '⚠ ERROR • RETRY',
          barColor: 'var(--amber)'
        };
      }
      if (w.status === 'ACTIVE') {
        return {
          category: 'active',
          cardClass: 'state-active',
          badgeClass: 'badge-active',
          label: '● ACTIVE',
          barColor: 'var(--emerald)'
        };
      }
      let reason = '■ STOPPED';
      if (w.status === 'STOPPED_DAILY_BUDGET') reason = '■ HALTED • TARGET MET';
      else if (w.status === 'PAUSED_MANUAL') reason = '■ STOPPED • PAUSED';
      else if (w.status === 'HALTED_GLOBAL_CAP') reason = '■ CAP HALTED';
      else if (w.status === 'COMPLETED_60_DAY_CAMPAIGN') reason = '■ 60D COMPLETE';
      return {
        category: 'stopped',
        cardClass: 'state-stopped',
        badgeClass: 'badge-stopped',
        label: reason,
        barColor: 'var(--red)'
      };
    }

    function escapeHtml(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }

    function computeCountdownText() {
      const now = new Date();
      const nextRearm = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5, 0));
      if (nextRearm <= now) nextRearm.setUTCDate(nextRearm.getUTCDate() + 1);
      const diffMin = Math.max(0, Math.floor((nextRearm - now) / 60000));
      const hh = Math.floor(diffMin / 60);
      const mm = diffMin % 60;
      return hh + 'h ' + mm + 'm (00:05 UTC)';
    }

    function renderDeck(payload) {
      latestState = payload;
      const r = payload.report;
      const registry = payload.registry || [];
      const configs = r.workflowConfigs || [];
      const history = r.dailyHistory || [];

      let activeCount = 0;
      let stoppedCount = 0;
      let errorCount = 0;
      let metCount = 0;
      let pausedCount = 0;

      r.workflows.forEach(w => {
        const vs = resolveVisualState(w);
        if (vs.category === 'active') activeCount += 1;
        else if (vs.category === 'error') errorCount += 1;
        else stoppedCount += 1;
        if (w.status === 'STOPPED_DAILY_BUDGET') metCount += 1;
        if (w.status === 'PAUSED_MANUAL') pausedCount += 1;
      });

      document.getElementById('leg-active').textContent = 'ACTIVE: ' + activeCount;
      document.getElementById('leg-stopped').textContent = 'STOPPED / MET: ' + stoppedCount;
      document.getElementById('leg-error').textContent = 'ERROR: ' + errorCount;

      const isSystemOff = Boolean(r.systemPaused) || (activeCount === 0 && pausedCount > 0 && metCount === 0);
      const sysPill = document.getElementById('sys-power-pill');
      if (isSystemOff) {
        sysPill.className = 'sys-pill off';
        sysPill.textContent = '■ SYSTEM OFF (PAUSED)';
      } else if (activeCount === 0 && metCount > 0) {
        sysPill.className = 'sys-pill';
        sysPill.textContent = '✓ TODAY MET • ARMED FOR NEXT DAY';
      } else {
        sysPill.className = 'sys-pill';
        sysPill.textContent = '● SYSTEM ONLINE (' + activeCount + ' RUNNING)';
      }

      const dot = document.getElementById('conn-dot');
      const connTxt = document.getElementById('conn-text');
      if (errorCount > 0) {
        dot.className = 'pulse-dot warning';
        connTxt.style.color = 'var(--amber)';
        connTxt.textContent = 'ATTENTION: ' + errorCount + ' WORKFLOW ERROR(S) • ' + activeCount + ' ACTIVE';
      } else if (activeCount > 0) {
        dot.className = 'pulse-dot';
        connTxt.style.color = 'var(--emerald)';
        connTxt.textContent = 'AZURE CONTROL PLANE ONLINE • ' + activeCount + ' ACTIVE / ' + metCount + ' TARGET MET';
      } else if (metCount > 0 && !isSystemOff) {
        dot.className = 'pulse-dot';
        connTxt.style.color = 'var(--hc-gold)';
        connTxt.textContent = 'DAILY TARGET COMPLETE • AUTO-RESETS AT 00:05 UTC';
      } else {
        dot.className = 'pulse-dot paused';
        connTxt.style.color = '#f87171';
        connTxt.textContent = 'SYSTEM PAUSED — CLICK "🟢 TURN SYSTEM ON" TO RESUME';
      }

      // #1 HERO DAILY SPEND TRACKER + CONSECUTIVE DAY ROLLOVER
      const anyCfgEnabled = configs.some(c => c.enabled !== false);
      const selectedDailyTargetSum = configs.length > 0
        ? configs.reduce((acc, c) => {
            const en = !anyCfgEnabled || c.enabled !== false;
            const fl = typeof c.customDailyFloorUsd === 'number' ? c.customDailyFloorUsd : r.dailyTargetFloorUsd;
            return en ? acc + fl : acc;
          }, 0)
        : 7 * (r.dailyTargetFloorUsd || 1.03);

      document.getElementById('hero-date-tag').textContent = 'UTC DAY ' + r.reportDateUtc;
      document.getElementById('kpi-today').textContent = '$' + r.totalDailySpendUsd.toFixed(4);
      const todayPct = selectedDailyTargetSum > 0
        ? Math.min(100, (r.totalDailySpendUsd / selectedDailyTargetSum) * 100)
        : 0;
      document.getElementById('bar-today').style.width = todayPct + '%';
      document.getElementById('kpi-today-sub').textContent =
        'Daily Target: $' + selectedDailyTargetSum.toFixed(2) + '/day (' + metCount + '/7 workflows met $1.03+)';

      document.getElementById('kpi-day').textContent = 'DAY ' + r.campaignDay + ' OF ' + r.targetCampaignDays;
      document.getElementById('kpi-streak').textContent =
        'Consecutive Streak: ' + r.activeStreakDays + (r.activeStreakDays === 1 ? ' Day' : ' Days');

      const prevDayEntry = history.find(h => h.dateUtc !== r.reportDateUtc);
      document.getElementById('kpi-yesterday').textContent = prevDayEntry
        ? ('Prev Day (' + prevDayEntry.dateUtc + '): $' + prevDayEntry.workflowSpendUsd.toFixed(4))
        : 'Day 1 Active — Next Day Resets to $0.0000';
      document.getElementById('kpi-next-reset').textContent = 'Next Day Reset: ' + computeCountdownText();

      const remainingBudget = Math.max(0, r.globalCapUsd - r.cumulativeTotalSpendUsd);
      const remDays = Math.max(1, r.targetCampaignDays - r.campaignDay);
      const safeDailyMax = remainingBudget / remDays;
      document.getElementById('kpi-cum').textContent = '$' + r.cumulativeTotalSpendUsd.toFixed(4);
      const cumPct = Math.min(100, (r.cumulativeTotalSpendUsd / r.globalCapUsd) * 100);
      document.getElementById('bar-cum').style.width = cumPct + '%';
      document.getElementById('kpi-cum-sub').textContent =
        'Remaining: $' + remainingBudget.toFixed(2) + ' over ' + remDays + 'd (Safe max $' + safeDailyMax.toFixed(2) + '/d)';

      const projEl = document.getElementById('kpi-proj');
      projEl.textContent = 'Projected 60d Total: $' + r.projected60DaySpendUsd.toFixed(2) +
        (r.projected60DaySpendUsd < 500 ? ' (<$500 OK)' : ' (OVER $500 — LOWER CAPS)');
      projEl.style.color = r.projected60DaySpendUsd < 500 ? 'var(--emerald)' : 'var(--red)';

      document.getElementById('kpi-fleet').textContent = activeCount + ' / 7 Active';
      document.getElementById('kpi-fleet-sub').textContent =
        metCount + ' hit daily target • ' + pausedCount + ' paused • ' + errorCount + ' error';

      if (!userEditingInput) {
        document.getElementById('wf-grid').innerHTML = r.workflows.map(w => {
          const meta = registry.find(x => x.id === w.workflowId) || {};
          const cfg = configs.find(x => x.workflowId === w.workflowId) || {};
          const enabled = cfg.enabled !== false;
          const floorUsd = typeof cfg.customDailyFloorUsd === 'number' ? cfg.customDailyFloorUsd : r.dailyTargetFloorUsd;
          const capUsd = typeof cfg.customDailyCapUsd === 'number' ? cfg.customDailyCapUsd : r.dailyHardLimitUsd;
          const profile = cfg.intensityProfile || 'balanced';
          const lifetimeUsd = typeof cfg.totalLifetimeSpendUsd === 'number'
            ? Math.max(cfg.totalLifetimeSpendUsd, w.effectiveSpendUsd)
            : w.effectiveSpendUsd;
          const lifetimeRuns = typeof cfg.totalLifetimeRuns === 'number'
            ? Math.max(cfg.totalLifetimeRuns, w.runsCount)
            : w.runsCount;

          const vs = resolveVisualState(w);
          const pct = capUsd > 0 ? Math.min(100, (w.effectiveSpendUsd / capUsd) * 100) : 0;
          const isHighYield = (meta.billableYieldTier || '').includes('HIGH');
          const conciseErr = w.lastError ? String(w.lastError).replace(/\\s+/g, ' ').slice(0, 220) : '';

          let powerControlsHtml = '';
          if (w.status === 'ACTIVE') {
            powerControlsHtml =
              '<button class="btn-sm btn-rose" onclick="wfPower(\\'' + w.workflowId + '\\', \\'pause\\')">⏹ Stop</button>' +
              '<button class="btn-sm" title="Mark done for today; auto-restarts at 00:05 UTC" onclick="wfPower(\\'' + w.workflowId + '\\', \\'stop_today\\')">🌙 Done Today</button>' +
              '<button class="btn-sm btn-cyan" onclick="wfTick(\\'' + w.workflowId + '\\')">⚡ Run Now</button>';
          } else if (w.status === 'STOPPED_DAILY_BUDGET') {
            powerControlsHtml =
              '<span class="mono" style="font-size:10.5px;color:var(--hc-ivory);font-weight:700;">✓ Met Today (Resets 00:05 UTC)</span>' +
              '<button class="btn-sm btn-rose" title="Pause workflow across days" onclick="wfPower(\\'' + w.workflowId + '\\', \\'pause\\')">⏹ Pause</button>';
          } else {
            powerControlsHtml =
              '<button class="btn-sm btn-emerald" onclick="wfPower(\\'' + w.workflowId + '\\', \\'start\\')">▶ Start</button>' +
              '<button class="btn-sm btn-cyan" onclick="wfTick(\\'' + w.workflowId + '\\')">⚡ Run Now</button>';
          }

          return '<div class="wf-card ' + vs.cardClass + '">' +
            '<div>' +
              '<div class="wf-top">' +
                '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
                  '<span class="wf-code">' + escapeHtml((meta.shortCode || '').toUpperCase()) + '</span>' +
                  '<span class="yield-pill ' + (isHighYield ? 'high' : '') + '">' + escapeHtml(meta.billableYieldTier || 'AI + CLOUD') + '</span>' +
                '</div>' +
                '<span class="status-badge ' + vs.badgeClass + '">' + vs.label + '</span>' +
              '</div>' +
              '<div class="wf-title">' + escapeHtml(meta.displayName || w.workflowId) + '</div>' +
              '<div class="wf-rate hide-compact">' + escapeHtml(meta.defaultRateNote || meta.azureServiceCategory || '') + '</div>' +
            '</div>' +

            (vs.category === 'error' && conciseErr
              ? '<div class="error-banner">⚠ ' + escapeHtml(conciseErr) + '</div>'
              : '') +

            '<div class="spend-box">' +
              '<div class="daily-usd-plate">' +
                '<div class="daily-usd-main">' +
                  '<span class="hc-tag">TODAY</span>' +
                  '<span class="daily-usd-amount">$' + w.effectiveSpendUsd.toFixed(4) + '</span>' +
                '</div>' +
                '<span class="daily-usd-band">Band: $' + floorUsd.toFixed(2) + '–$' + capUsd.toFixed(2) + '</span>' +
              '</div>' +
              '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%;background:' + vs.barColor + ';"></div></div>' +
              '<div class="spend-row hide-compact" style="margin-top:6px;color:var(--muted);font-size:10.5px;">' +
                '<span>Metered: $' + (w.estimatedSpendUsd || 0).toFixed(4) + ' &bull; Azure Billed: $' + (w.actualReportedSpendUsd || 0).toFixed(4) + '</span>' +
                '<span>Runs: ' + w.runsCount + ' / ' + Math.max(10, Math.ceil(capUsd * 12)) + ' fuse</span>' +
              '</div>' +
              '<div class="spend-row" style="margin-top:5px;color:var(--muted);">' +
                '<span>Running Total: <strong style="color:var(--cyan);font-size:12.5px;">$' + lifetimeUsd.toFixed(4) + '</strong></span>' +
                '<span class="hide-compact">All-Time Runs: ' + lifetimeRuns + '</span>' +
              '</div>' +
            '</div>' +

            '<div class="policy-row hide-compact">' +
              '<div>' +
                '<label class="field-lbl">Min Floor ($)</label>' +
                '<input id="fl-' + w.workflowId + '" type="number" step="0.05" min="0" max="20" value="' + floorUsd.toFixed(2) + '" onfocus="userEditingInput=true" class="inp" />' +
              '</div>' +
              '<div>' +
                '<label class="field-lbl">Max Cap ($)</label>' +
                '<input id="cp-' + w.workflowId + '" type="number" step="0.05" min="0.10" max="20" value="' + capUsd.toFixed(2) + '" onfocus="userEditingInput=true" class="inp" />' +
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
              '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">' +
                powerControlsHtml +
              '</div>' +
            '</div>' +
          '</div>';
        }).join('');
      }

      // Recorded Consecutive Daily Spend Ledger Table
      const totalDaysRecorded = history.length;
      document.getElementById('history-rows').innerHTML = totalDaysRecorded === 0
        ? '<tr><td colspan="5" style="color:var(--dim);">No ledger rows recorded yet. Click 🟢 Turn System ON!</td></tr>'
        : history.map((h, idx) => {
            const dayNum = totalDaysRecorded - idx;
            const isToday = h.dateUtc === r.reportDateUtc;
            return '<tr class="mono">' +
              '<td><strong>Day ' + dayNum + '</strong>' + (isToday ? ' <span style="color:var(--hc-gold);font-size:10px;">(LIVE)</span>' : '') + '</td>' +
              '<td>' + escapeHtml(h.dateUtc) + '</td>' +
              '<td><span class="hc-table-usd">$' + h.workflowSpendUsd.toFixed(4) + '</span></td>' +
              '<td>' + h.runsCount + '</td>' +
              '<td>' + h.workflowsMetTarget + ' / 7</td>' +
            '</tr>';
          }).join('');

      // Live Runner Action Log (filter out noisy multi-line JSON stack traces from legacy runs)
      const actionLines = [];
      r.workflows.forEach(w => {
        const short = w.workflowId.slice(0, 4).toUpperCase();
        (w.recentActions || [])
          .filter(a => !String(a).includes('"invalid_type"') && !String(a).startsWith('ERROR: ['))
          .slice(-2)
          .forEach(a => {
            actionLines.push('[' + short + '] ' + String(a).replace(/\\s+/g, ' ').slice(0, 190));
          });
      });
      document.getElementById('action-log').innerHTML = actionLines.length === 0
        ? 'Runners standing by. Click 🟢 Turn System ON or ⚡ Run Active Now to watch live execution.'
        : actionLines.map(l => '<div style="margin-bottom:5px;">&rsaquo; ' + escapeHtml(l) + '</div>').join('');
    }

    async function refreshStatus() {
      try {
        const data = await apiCall('/status', 'GET');
        const normalized = data.report ? data : { report: data, registry: data.registry || [] };
        renderDeck(normalized);
      } catch (e) {
        if (e.message !== 'Authentication required' && e.message !== 'Endpoint configuration required') {
          document.getElementById('conn-dot').className = 'pulse-dot offline';
          document.getElementById('conn-text').style.color = 'var(--rose)';
          document.getElementById('conn-text').textContent = 'OFFLINE / RECONNECTING — CLICK 🔌 ENDPOINT';
        }
      }
    }

    function updateClocks() {
      const now = new Date();
      const utcStr = now.toISOString().slice(11, 19) + ' UTC';
      const localStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      document.getElementById('clock-readout').textContent = utcStr + ' (' + localStr + ' Local)';

      const countdown = computeCountdownText();
      document.getElementById('rearm-countdown').textContent = 'Next Day Reset ($0.00): ' + countdown;
      const heroResetEl = document.getElementById('kpi-next-reset');
      if (heroResetEl) {
        heroResetEl.textContent = 'Next Day Reset: ' + countdown;
      }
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
