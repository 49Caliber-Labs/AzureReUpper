# AzureReUpper

**Autonomous 60-Day Multi-Workflow Azure & Azure AI Hygiene Orchestrator with Cross-Platform FinOps Control Deck (Windows PC, macOS, Android & iOS)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](package.json)
[![Platforms](https://img.shields.io/badge/platforms-Win%20PC%20%7C%20macOS%20%7C%20Android%20%7C%20iOS%20%7C%20Azure-00f0ff)](SETUP_AND_RUN.md)

`AzureReUpper` deploys and governs **7 independent, non-destructive cleaning and organization workflows** across **7 isolated Azure Resource Groups** (plus a dedicated FinOps Control Plane) for **60 continuous days**. It exercises authentic per-RG Azure & Azure AI Foundry meters within a configurable daily target band (`$1.03–$1.10/day` default per workflow) while enforcing a hard `<$500` (`$480.00`) global 60-day kill-switch.

👉 **Full Platform Installation & Operator Manual:** [**SETUP_AND_RUN.md**](SETUP_AND_RUN.md)

---

## Supported Client Platforms & Visual Telemetry (`v1.3.0`)

| Platform | Available Targets | Setup & Launch |
|----------|-------------------|----------------|
| **Windows PC** | Standalone `Portable.exe` & `Setup.exe` (`clients/desktop`), `Launch-AzureReUpper-HUD.cmd`, PWA | Double-click `.exe` (includes **Pin-on-Top** Floating HUD) or `Launch-AzureReUpper-HUD.cmd`. |
| **macOS** | Universal `.dmg` & `.app` (`clients/desktop`), Lightweight `.app` (`build-macos-app.sh`), `Launch-AzureReUpper-HUD.command` | Open `AzureReUpper.app` or double-click `Launch-AzureReUpper-HUD.command`. |
| **Android** | Native Capacitor `.apk` (`clients/mobile/android`) + Installable Chrome WebAPK | Open `/api/hud` in Chrome -> **Install app**, or install `AzureReUpper-Android.apk`. |
| **iOS (iPhone/iPad)** | Full-screen Safari Standalone WebApp + Native Capacitor Xcode Project (`clients/mobile/ios`) | Open `/api/hud` in Safari -> **Share -> Add to Home Screen** (no Apple Dev fee), or build via Xcode. |

### Instant Status Color Coding & High-Contrast Spend Plates
- **🟢 Green Outline (`● ACTIVE`):** Workflow Function App is active and pacing cleanly within budget.
- **🔴 Red Outline (`■ STOPPED`):** Workflow is halted (`TARGET MET` for today until `00:05 UTC` auto-rearm, `PAUSED` manually, `CAP HALT`, or `60D DONE`).
- **🟠 Yellow / Orange Outline (`⚠ ERROR`):** Workflow encountered an execution error, displaying an inline diagnostic banner until cleared on retry.
- **🟨⬛ High-Contrast Daily Dollar Readout (`DAILY USD` / `TODAY $X.XXXX`):** Pure `#000000` plate with `#ffffff` / `#facc15` (`>18:1` WCAG AAA contrast) on both the Global Daily Spend KPI and every workflow card.

---

## Core FinOps Architecture

1. **Isolated Per-Workflow Resource Groups (`rg-<prefix>-wf01` .. `wf07`)**  
   Every workflow runs in its own Azure Function App (`FC1` Flex Consumption / `Y1`) with its own dedicated Azure AI Foundry deployment. When `wf02` reaches its daily `$1.03–$1.10` target band, the Control Plane stops `func-<prefix>-wf02` via ARM without interrupting the other 6 workflows.
2. **Dual-Gate Daily Pacer & Circuit Breaker (Zero Billing-Lag Overshoot)**  
   - **Gate A — Real-Time Retail Unit Meter:** Tracks exact AI prompt/cached/completion tokens, Storage read/write ops, bytes processed, and Function executions before, during, and after every pass.
   - **Gate B — 15-Minute Azure Cost Management Enforcer:** Reconciles actual reported USD spend per Resource Group every 15 minutes and compiles permanent multi-day totals in Azure Table Storage.
3. **60-Day Continuous Dawn Re-Arming (`00:05 UTC`)**  
   Suspends `STOPPED • TARGET MET` workflows only for the remainder of the current UTC date and automatically restarts them at `00:05 UTC` the next day—preserving manually paused workflows—until Day 60 completes or the `$480.00` global ceiling trips.

---

## The 7 Autonomous Workflows & Azure Meters

| Code | Workflow ID | Azure / AI Service Meter | Schedule (UTC) | Non-Destructive Action |
|------|-------------|--------------------------|----------------|------------------------|
| `WF01` | `wf01-blob-tier-organizer` | `Microsoft.Storage` + AI Foundry | Hourly (`:04`) | Classifies untagged blobs by taxonomy, transitions aged blobs (`>30d` Cool, `>90d` Archive), and synthesizes lifecycle dossiers. |
| `WF02` | `wf02-ai-document-tagger` | `Microsoft.CognitiveServices` (High Token Yield) | Hourly (`:12`) | Extracts semantic `category`, `project`, and `retentionClass` metadata and builds content taxonomy ledgers. |
| `WF03` | `wf03-content-dedup-auditor` | `Microsoft.Storage` SHA-256 + AI Foundry | Hourly (`:20`) | Computes SHA-256 / MD5 digests and relocates duplicates to `.quarantine-duplicates/` with restore manifests. |
| `WF04` | `wf04-orphan-resource-janitor` | `Microsoft.ResourceGraph` + AI Foundry | Hourly (`:28`) | KQL scan for unattached Managed Disks, orphaned NICs, unassociated Public IPs, and snapshots `>60d`. |
| `WF05` | `wf05-log-telemetry-archiver` | `Microsoft.Insights` / Gzip + AI Foundry | Hourly (`:36`) | Compacts fragmented diagnostic logs into date-partitioned `.ndjson.gz` archives and stages raw fragments. |
| `WF06` | `wf06-ai-anomaly-advisor` | `Microsoft.Advisor` + AI Foundry (High Token Yield) | Hourly (`:44`) | Ingests live Azure Advisor recommendations and synthesizes ranked zero-downtime FinOps remediation playbooks. |
| `WF07` | `wf07-security-posture-auditor` | `Microsoft.Authorization` / Defender + AI Foundry | Hourly (`:52`) | Audits Storage public-access/HTTPS/TLS1_2 compliance and subscription RBAC sprawl with SHA-256 attestation. |

---

## Quick Start

### 1. Deploy to Azure in 2 Commands (Azure Cloud Shell)

Open **Azure Cloud Shell (Bash)** at [`https://shell.azure.com`](https://shell.azure.com) and run:

```bash
git clone https://github.com/49Caliber-Labs/AzureReUpper.git && cd AzureReUpper
bash ./infra/deploy.sh you@yourdomain.com
```

At completion, copy the printed `https://.../api/hud#key=...` URL (or run `bash infra/ops.sh hud` anytime) and paste it into your Windows, macOS, Android, or iOS client.

### 2. Local Build, Test & Preview Dashboard

```bash
npm ci
npm run build
npm test

# Launch native Desktop Control Deck & Floating HUD directly:
npm run app

# Or launch local Control Deck HTTP server on http://127.0.0.1:4960:
npm start
```

### 3. Build Native Desktop & Mobile Packages Locally

```bash
# Windows PC (.exe Portable + NSIS Installer -> dist/desktop/)
npm run build:desktop:win

# macOS (.dmg Universal + Lightweight .app -> dist/desktop/ & dist/macos/)
npm run build:desktop:mac
npm run build:macos:app

# Initialize & sync Capacitor Android + iOS projects (clients/mobile/android & ios)
npm run build:mobile:init
```

See [**SETUP_AND_RUN.md**](SETUP_AND_RUN.md) for complete platform-by-platform installation, Xcode/Android Studio instructions, and troubleshooting.

---

## Multi-Channel Daily Reports (`23:50 UTC`)

Every day at `23:50 UTC` (or on demand via **✉ Send Report** / `bash infra/ops.sh report`), the Control Plane delivers a compiled ledger across:
1. **Immutable Storage Ledger:** `azurereupper-reports/YYYY-MM-DD/daily-report.md` & `.json`
2. **Webhook:** Discord, Slack, Microsoft Teams, or generic JSON (`AZUREREUPPER_REPORT_WEBHOOK_URL`)
3. **Email:** Zero-password **Azure Communication Services Email** (Managed Identity) and/or **SMTP**

---

## License

MIT © [49Caliber Labs](https://github.com/49caliber-labs)
