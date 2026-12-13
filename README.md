# AzureReUpper

**Autonomous 60-Day Multi-Workflow Azure & Azure AI Hygiene Agent with Per-Workflow `$1.00/Day` Circuit Breakers**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](package.json)

`AzureReUpper` deploys and governs **7 independent, non-destructive cleaning and organization workflows** across **7 isolated Azure Resource Groups** (plus a dedicated FinOps Control Plane) for **60 continuous days**. It exercises authentic multi-service Azure & Azure AI meters while keeping cumulative 60-day spend strictly under your credit budget (`$450.00` hard global kill-switch; typically `$15–$85` actual 60-day total depending on storage volume).

---

## Architecture & Why Foundry/Copilot Drafts Fail

1. **Isolated Per-Workflow Resource Groups (`rg-<prefix>-wf01` .. `wf07`)**  
   Every workflow runs in its own Azure Function App (`Y1` Consumption) inside its own Resource Group. When Workflow `wf02` hits `$1.00` for the day, the Control Plane stops `func-<prefix>-wf02` via ARM (`POST .../Microsoft.Web/sites/.../stop`) without interrupting the remaining 6 workflows.
2. **Dual-Gate `$1.00/Day` Circuit Breaker (Zero Billing-Lag Overshoot)**  
   Azure Cost Management (`Microsoft.CostManagement/query`) lags real consumption by 4–24 hours. `AzureReUpper` pairs:
   - **Gate A — Real-Time Unit Meter (`$0.85/day` soft pre-cutoff):** Counts exact AI prompt/completion tokens, Storage read/write ops, bytes processed, and Function executions before, during, and after every batch tick.
   - **Gate B — 15-Minute Azure Cost Management Enforcer (`$1.00/day` hard ceiling):** Reconciles actual reported USD spend per Resource Group every 15 minutes and retains stopped state safely even if the Cost Management API throttles (`429`).
3. **60-Day Continuous Dawn Re-Arming (`00:05 UTC`)**  
   Shutting down an over-budget workflow permanently kills a 60-day continuous streak. `AzureReUpper` suspends a tripped workflow only for the remainder of the current UTC billing date and automatically restarts it at `00:05 UTC` the next day—until Day 60 completes (Day 61 transitions all 7 workflows to `COMPLETED_60_DAY_CAMPAIGN` and deallocates worker compute) or the `$450.00` global campaign ceiling trips.

---

## The 7 Autonomous Workflows & Azure Meters

| Code | Workflow ID | Azure / AI Service Meter | Schedule (UTC) | Non-Destructive Action |
|------|-------------|--------------------------|----------------|------------------------|
| `WF01` | `wf01-blob-tier-organizer` | `Microsoft.Storage` (Blob Tiering) | Every 2h (`:10`) | Classifies untagged blobs by taxonomy and transitions aged blobs (`>30d` Cool, `>90d` Archive). |
| `WF02` | `wf02-ai-document-tagger` | `Microsoft.CognitiveServices` (AI Foundry `gpt-4o-mini`) | Every 2h (`:20`) | Token-capped (`<=180` completion tokens) semantic tagging (`category`, `project`, `retentionClass`) on untagged docs. |
| `WF03` | `wf03-content-dedup-auditor` | `Microsoft.Storage` (Data & Tables) | Every 3h (`:30`) | Fast size-grouped SHA-256 / MD5 deduplication; moves redundant copies to `.quarantine-duplicates/` with restore manifest. |
| `WF04` | `wf04-orphan-resource-janitor` | `Microsoft.ResourceGraph` | Every 4h (`:40`) | KQL scan for unattached Managed Disks, orphaned NICs, unassociated Public IPs, and snapshots `>60d`; applies governance tags. |
| `WF05` | `wf05-log-telemetry-archiver` | `Microsoft.Insights` / Storage Gzip | Every 3h (`:50`) | Compacts fragmented `>24h` diagnostic logs into date-partitioned `.log.gz` archives and stages raw fragments. |
| `WF06` | `wf06-ai-anomaly-advisor` | `Microsoft.Advisor` + AI Foundry | Every 4h (`:15`) | Ingests live Azure Advisor recommendations and synthesizes ranked zero-downtime FinOps remediation playbooks. |
| `WF07` | `wf07-security-posture-auditor` | `Microsoft.Authorization` / Defender Posture | Every 4h (`:25`) | Audits Storage public-access/HTTPS/TLS1_2 compliance and subscription root `Owner` sprawl with SHA-256 attestation. |

---

## Quick Start (Local Control Plane & CLI)

```powershell
npm install
npm run build
npm test

# Inspect all 7 workflows and schedules
node dist/cli/azurereupper.js list-workflows

# Check status or generate daily report using local ledger
node dist/cli/azurereupper.js status --local-ledger
node dist/cli/azurereupper.js report --local-ledger

# Launch the live FinOps & Workflow Control Plane Dashboard on http://127.0.0.1:4960
node dist/cli/azurereupper.js dashboard --local-ledger
```

---

## Live Azure Subscription Deployment (Bicep IaC)

`infra/main.bicep` provisions **8 Resource Groups** (`rg-azurereupper-ctrl` + `rg-azurereupper-wf01`..`wf07`), System-Assigned Managed Identities, least-privilege RBAC (`Cost Management Reader`, `Website Contributor`, `Reader`, `Tag Contributor`, `Storage Blob/Table Data Contributor`, `Cognitive Services OpenAI User`), Shared Storage, Log Analytics (`0.2 GB/day` cap), and Azure AI Foundry (`gpt-4o-mini`).

```powershell
# 1. Authenticate to Azure
az login
az account set --subscription "<YOUR_SUBSCRIPTION_ID>"

# 2. Deploy all 8 Resource Groups & RBAC
az deployment sub create `
  --name azurereupper-60d-rollout `
  --location eastus2 `
  --template-file ./infra/main.bicep `
  --parameters prefix=azurereupper location=eastus2 campaignStartDate=2026-12-12 reportEmailTo="you@domain.com"

# 3. Build & Zip-Deploy Single Multi-Role Package to Control Plane + 7 Workers
powershell -ExecutionPolicy Bypass -File ./infra/scripts/deploy-functions.ps1 -Prefix azurereupper
```

### Zero-Install Option: Deploy Directly from Azure Cloud Shell (`https://shell.azure.com`)

No local Azure CLI required—open **Azure Cloud Shell (Bash)** inside the Azure Portal and run:

```bash
git clone https://github.com/49Caliber-Labs/AzureReUpper.git && cd AzureReUpper
bash ./infra/deploy.sh jthreet@49caliber.com
```

### Free-Floating Tactical FinOps Control Deck & Desktop HUD (`v1.2.0`)

Double-click `Launch-AzureReUpper-HUD.cmd` on Windows (or open the live `/api/hud` URL printed at the end of `deploy.sh`) to launch the zero-terminal **Tactical FinOps Control Deck** (with 1-click **Compact Floating HUD** mode):
- **Permanent Multi-Day Compiled Spend:** Compiles all historical `(dateUtc, workflowId)` rows directly from Azure Table Storage + Azure Cost Management—never resets when Cloud Shell closes or UTC midnight (`4:00 PM PST`) rolls over.
- **Per-Workflow Selection & Power:** Toggle any of the 7 workflows in/out of the 60-day rotation, **Start**, **Pause**, **Rest Today**, or **Run Tick Now** with one click.
- **Custom Daily Min/Max & Burn Rate:** Tune individual `Floor ($)`, `Max ($)`, and burn-rate profiles (`Eco`, `Balanced`, `High-Yield`, `Turbo`) based on each workflow's Azure AI billable yield.

### Live Cloud Shell Operator Console (`infra/ops.sh`)

```bash
bash infra/ops.sh status      # Inspect all 8 Function Apps + live 60-day spend ledger
bash infra/ops.sh off         # Pause all 7 autonomous workers (add --all to pause controller)
bash infra/ops.sh on          # Start controller + all 7 autonomous workers
bash infra/ops.sh kickstart   # Trigger immediate execution tick across all 7 workers
bash infra/ops.sh report      # Generate & email immediate Daily Status Report
```

---

## Multi-Channel Daily Reports (`23:50 UTC`)

Every day at `23:50 UTC` (or on demand via `azurereupper report` / `POST /api/report`), the Control Plane compiles and delivers a complete ledger across:
1. **Immutable Storage Ledger:** `azurereupper-reports/YYYY-MM-DD/daily-report.md` & `.json`
2. **Webhook:** Auto-formats payloads for **Discord**, **Slack**, **Microsoft Teams**, or generic JSON endpoints (`AZUREREUPPER_REPORT_WEBHOOK_URL`)
3. **Email:** **SMTP** (`AZUREREUPPER_SMTP_HOST`) and/or **Azure Communication Services Email** (`AZUREREUPPER_ACS_ENDPOINT` via Managed Identity)

---

## License

MIT © [49Caliber Labs](https://github.com/49caliber-labs)
