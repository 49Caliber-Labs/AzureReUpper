# AzureReUpper — Complete Setup & Run Guide (Cloud + Win PC, macOS, Android & iOS)

This guide covers end-to-end deployment of the **60-Day Azure Backend Control Plane** and step-by-step installation and operation of the **AzureReUpper FinOps Control Deck** across **Windows PC, macOS, Android, and iOS**.

---

## Architecture Overview

`AzureReUpper` separates 24/7 autonomous execution from your client devices:

1. **24/7 Cloud Backend (Azure Functions + Table/Blob Ledger + AI Foundry):**
   - **1 Control Plane (`rg-azurereupper-ctrl`)** + **7 Isolated Worker Resource Groups (`rg-azurereupper-wf01` .. `wf07`)**.
   - Runs continuously in Azure even when your PC, Mac, and phone are powered off.
   - Paces each enabled workflow into its daily `[$1.03, $1.10]` spend band, suspends individual workflows as soon as they hit their daily target (**Red Outline**), automatically re-arms them at `00:05 UTC` the next billing day, and enforces a hard `$480.00` (`<$500`) 60-day campaign ceiling.
2. **Multi-OS Client App (Windows PC, macOS, Android, iOS):**
   - Connects securely over HTTPS to your Control Plane using your Function Master Key (`x-functions-key`).
   - Displays unmistakable **Green / Red / Orange-Yellow status outlines** and **high-contrast gold-on-black daily dollar readouts**, and lets you start, stop, rest, re-cap, or trigger live workflow ticks from any device.

---

## Step 1 — Deploy or Start the Backend Control Plane

Choose **Option A** (fastest cloud deploy), **Option B** (local Azure CLI deploy), or **Option C** (local dry-run/preview without Azure).

### Option A: Zero-Install Azure Cloud Shell Deployment (Recommended — 2 Commands)

1. Sign in to the [Azure Portal](https://portal.azure.com) and open **Azure Cloud Shell** (`>_` icon in the top bar, choose **Bash**).
2. Run:

```bash
git clone https://github.com/49Caliber-Labs/AzureReUpper.git && cd AzureReUpper
bash ./infra/deploy.sh you@yourdomain.com
```

What `deploy.sh` does automatically:
- Registers required Azure Resource Providers (`Microsoft.Web`, `Microsoft.Storage`, `Microsoft.CognitiveServices`, `Microsoft.Communication`, `Microsoft.CostManagement`, `Microsoft.Advisor`, `Microsoft.ResourceGraph`).
- Scans US regions for available serverless (`FC1` Flex Consumption / `Y1`) and OpenAI model TPM quota.
- Deploys all **8 isolated Resource Groups**, Managed Identities, least-privilege RBAC, Azure Communication Services Email, and 7 dedicated AI Foundry deployments via `infra/main.bicep`.
- Deploys the compiled Node.js 22 bundle to all 8 Function Apps, triggers Day 1 kickstart ticks, and prints your **One-Time HUD Connection URL**.

### Option B: Deploy from Your Local Machine (PowerShell or Bash)

Prerequisites: **Node.js >= 20** and **Azure CLI (`az`)**.

```powershell
# 1. Install & compile locally
npm ci
npm run build
npm test

# 2. Authenticate Azure CLI
az login
az account set --subscription "<YOUR_SUBSCRIPTION_ID>"

# 3. Provision 8 Resource Groups & RBAC via Bicep
az deployment sub create `
  --name azurereupper-60d-rollout `
  --location eastus2 `
  --template-file ./infra/main.bicep `
  --parameters prefix=azurereupper location=eastus2 campaignStartDate=2026-12-13 reportEmailTo="you@yourdomain.com"

# 4. Deploy Function App code to Control Plane + 7 Workers
powershell -ExecutionPolicy Bypass -File ./infra/scripts/deploy-functions.ps1 -Prefix azurereupper
```

### Option C: Local Preview / Dry-Run Server (No Azure Required)

To test the Control Deck UI, status outlines, and workflow state transitions locally on `http://127.0.0.1:4960`:

```bash
npm ci
npm run build
node dist/cli/azurereupper.js dashboard --local-ledger
```

---

## Step 2 — Retrieve Your One-Time HUD Connection Link

`bash infra/ops.sh hud` runs inside **Azure Cloud Shell** in your browser (not local Windows PowerShell unless `bash` + `az` CLI are installed). Choose whichever path is fastest:

### Path A — From Azure Cloud Shell in Browser (`https://shell.azure.com`)
Open [`https://shell.azure.com`](https://shell.azure.com) (Bash) and run:

```bash
([ -d ~/AzureReUpper ] || git clone https://github.com/49Caliber-Labs/AzureReUpper.git ~/AzureReUpper) && cd ~/AzureReUpper && bash infra/ops.sh hud
```

### Path B — From Local Windows PowerShell (`.\infra\ops.ps1`)
In Windows PowerShell, use the native PowerShell operator script (`infra/ops.ps1`):

```powershell
# Launch the Windows Control Deck & Floating HUD directly:
.\infra\ops.ps1 app

# Check live 60-day status (uses Azure CLI if installed, or saved .hud-connection.json):
.\infra\ops.ps1 status

# Fetch & copy your HUD link to Clipboard:
.\infra\ops.ps1 hud

# Or start a local Control Plane on http://127.0.0.1:4960 with zero Azure CLI needed:
.\infra\ops.ps1 local
```

### Path C — Directly from the Azure Portal UI (Zero Terminal)
1. Open [Azure Portal](https://portal.azure.com) -> open Function App **`func-azurereupper-ctrl`**.
2. Left sidebar -> **Functions -> App keys** -> copy **`_master`** (or `default`).
3. In the AzureReUpper app, enter:
   - **Endpoint URL:** `https://func-azurereupper-ctrl.azurewebsites.net`
   - **Function Master Key:** `<paste key>`

This prints a single URL formatted like:

```text
https://func-azurereupper-ctrl.azurewebsites.net/api/hud#key=<YOUR_MASTER_KEY>
```

> **Security Note:** Everything after `#key=` is a client-side URL fragment. When opened or pasted into any AzureReUpper client, the app extracts the key into local device storage, scrubs `#key=...` from the address bar, and sends it strictly via `x-functions-key` HTTPS headers.

---

## Step 3 — Setup & Run by Platform (Win PC, macOS, Android, iOS)

### 1. Windows PC (Windows 10 / 11)

#### Method 1A — Standalone Windows `.exe` App (Supports Pin-on-Top Floating HUD)
1. Download `AzureReUpper-<version>-Windows-x64-Portable.exe` (or `Setup.exe`) from [GitHub Releases](https://github.com/49Caliber-Labs/AzureReUpper/releases/latest), **or** build/launch locally:
   ```powershell
   # Build Portable.exe + NSIS Setup.exe into dist\desktop\:
   npm run build:desktop:win

   # Or launch the native Electron Control Deck directly from terminal:
   npm run app
   ```
   *(Outputs `dist\desktop\AzureReUpper-1.3.0-Windows-x64-Portable.exe` and `AzureReUpper-1.3.0-Windows-x64-Setup.exe`.)*
2. Launch `AzureReUpper`.
3. Click **🔌 Endpoint** (or use the startup prompt), paste your `https://.../api/hud#key=...` URL into the top field (it automatically splits the Endpoint URL and Master Key), and click **Save & Connect**.
4. Click **🪟 Compact HUD** + **📌 Pin on Top** to float a compact live spend monitor above your other windows.

#### Method 1B — Instant Zero-Build Launcher (`Launch-AzureReUpper-HUD.cmd`)
1. Double-click `Launch-AzureReUpper-HUD.cmd` in the repository root.
2. Paste your `https://.../api/hud#key=...` link once when prompted (saved to `.hud-connection.json`).
3. To create a branded Windows Desktop shortcut with the custom `AzureReUpper` icon:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\Launch-AzureReUpper-HUD.ps1 -InstallDesktopShortcut
   ```

---

### 2. macOS (Apple Silicon M1–M4 & Intel)

#### Method 2A — Standalone macOS `.dmg` / `.app` Bundle
1. Download `AzureReUpper-<version>-macOS-universal.dmg` (full Electron native app with **Pin on Top**) or `AzureReUpper-<version>-macOS-Lightweight-App.zip` from [GitHub Releases](https://github.com/49Caliber-Labs/AzureReUpper/releases/latest).
   - **Or build locally on your Mac:**
     ```bash
     # Full Universal Electron .dmg / .app:
     npm run build:desktop:mac

     # Or instant <1s lightweight native .app bundle (zero extra downloads):
     npm run build:macos:app
     ```
2. Drag `AzureReUpper.app` into `/Applications`.
3. If macOS Gatekeeper warns about an unsigned open-source app on first launch, run once in Terminal:
   ```bash
   xattr -cr /Applications/AzureReUpper.app
   open /Applications/AzureReUpper.app
   ```
4. Click **🔌 Endpoint**, paste your `https://.../api/hud#key=...` link, and click **Save & Connect**.

#### Method 2B — Double-Click Finder Script (`Launch-AzureReUpper-HUD.command`)
1. Double-click `Launch-AzureReUpper-HUD.command` in Finder (or run `./Launch-AzureReUpper-HUD.command` in Terminal).
2. Paste your HUD URL into the native macOS dialog box and click **Connect**.

---

### 3. Android (Phones & Tablets)

#### Method 3A — Instant Standalone PWA Install (Fastest — Zero APK Sideloading)
1. Send your `https://func-azurereupper-ctrl.azurewebsites.net/api/hud#key=...` link to your Android device and open it once in **Google Chrome**.
2. Chrome automatically stores your Master Key and connects to your live Control Plane.
3. Tap the **Chrome ⋮ Menu -> Add to Home screen -> Install app**.
4. Launch **AzureReUpper** from your Android home screen or app drawer as a full-screen standalone app.

#### Method 3B — Native Android `.apk` Package
1. Download `AzureReUpper-<version>-Android.apk` from [GitHub Releases](https://github.com/49Caliber-Labs/AzureReUpper/releases/latest).
   - **Or build from source** (requires JDK 21 + Android SDK / Android Studio):
     ```bash
     npm run build:mobile:init
     cd clients/mobile/android && ./gradlew assembleDebug
     # Output: clients/mobile/android/app/build/outputs/apk/debug/app-debug.apk
     ```
2. Open the `.apk` on your Android phone (allow *Install unknown apps* if prompted) and launch **AzureReUpper**.
3. Tap **🔌 Endpoint**, paste your `https://.../api/hud#key=...` link, and tap **Save & Connect**.

---

### 4. iOS (iPhone & iPad)

#### Method 4A — Instant Standalone iOS WebApp (Recommended — No $99 Apple Developer Account Needed)
Apple restricts installing unsigned `.ipa` files directly onto physical iPhones without Xcode, so `AzureReUpper` includes full native iOS WebApp support (`apple-mobile-web-app-capable`, Apple Touch Icon, and notch safe-area insets):
1. Open **Safari** on your iPhone or iPad and navigate to your `https://func-azurereupper-ctrl.azurewebsites.net/api/hud#key=...` URL.
2. Verify the green/red workflow cards load, then tap the **Share** button (`↑` at the bottom of Safari).
3. Scroll down and tap **Add to Home Screen** -> **Add**.
4. Launch **AzureReUpper** from your iPhone/iPad Home Screen in full-screen standalone mode. *(If iOS isolates storage on first standalone launch, tap **🔌 Endpoint** once and paste your HUD URL.)*

#### Method 4B — Native Xcode Build (`clients/mobile/ios`) for Physical iPhone or Simulator
If you have a Mac with **Xcode 16+** and a free or paid Apple ID:
```bash
npm run build:mobile:init
cd clients/mobile/ios/App
pod install
open App.xcworkspace
```
1. In Xcode, select the **App** target -> **Signing & Capabilities** -> choose your **Team** (Personal Apple ID works for 7-day device signing; Apple Developer Program signs for 1 year).
2. Connect your iPhone via USB/Wi-Fi (or pick an iPhone Simulator) and press **Run (`⌘R`)**.
3. Tap **🔌 Endpoint** in the app and paste your HUD URL.

---

## Step 4 — Visual Color Coding & High-Contrast Spend Reference

Every workflow card and fleet indicator uses high-visibility perimeter outlines so you can read system health across the room:

| Visual Indicator | Meaning | Trigger Conditions |
|------------------|---------|--------------------|
| **🟢 Green Outline** (`● ACTIVE`) | **Active & Healthy** | Workflow is enabled, Function App is running, and daily spend is still below its daily target/cap with zero unhandled errors. |
| **🔴 Red Outline** (`■ STOPPED`) | **Stopped / Suspended** | Workflow is currently stopped. The red badge specifies why: `TARGET MET` (hit daily `$1.03–$1.10` band; auto-rearms at `00:05 UTC`), `PAUSED` (stopped manually), `CAP HALT` (`$480` global cap), or `60D DONE`. |
| **🟠 Yellow / Orange Outline** (`⚠ ERROR`) | **Execution Error** | The workflow's most recent run threw an error. An inline orange banner inside the card shows the exact diagnostic message. Clicking **⚡ Run Tick** or **▶ Start** retries immediately and restores the **Green Outline** upon success. |
| **🟨⬛ Gold-on-Black Plate** (`TODAY $X.XXXX` / `DAILY USD`) | **High-Contrast Daily USD** | Pure `#000000` background with `#ffffff` / `#facc15` (`>18:1` WCAG AAA contrast) highlights both **Current UTC Daily Fleet Spend** and each workflow's **Today Dollar Spend** right next to its `$Floor–$Cap` band. |

---

## Step 5 — Routine Operations & CLI Commands

### From Any Client UI (Win PC, macOS, Android, iOS)
- **Start / Stop All:** Click **▶ Start Selected** or **⏹ Stop / Pause All** at the top of the deck.
- **Exclude a Workflow from the 60-Day Campaign:** Uncheck **Include in 60d** on any workflow card (immediately stops that Function App and keeps it paused across `00:05 UTC` rollovers).
- **Adjust Daily Dollar Band & Burn Rate:** Edit **Min Floor ($)**, **Max Cap ($)**, and **Burn Rate** (`Eco`, `Balanced`, `High-Yield`, `Turbo`) on any card and click **Save**.
- **Immediate Execution:** Click **⚡ Run Active Now** (all active runners) or **⚡ Run Tick** on an individual card.

### From Azure Cloud Shell (`infra/ops.sh`)
```bash
bash infra/ops.sh hud         # Print your 1-click HUD URL + Master Key
bash infra/ops.sh status      # Check all 8 Function Apps + compiled 60-day spend table
bash infra/ops.sh off         # Stop all 7 worker Function Apps (add --all to stop controller)
bash infra/ops.sh on          # Start controller + all 7 worker Function Apps
bash infra/ops.sh kickstart   # Trigger parallel execution ticks across all 7 workers
bash infra/ops.sh enforce     # Run immediate budget reconciliation against Azure Cost Management
bash infra/ops.sh report      # Generate & email immediate Daily Status Report
```

---

## Troubleshooting

- **"OFFLINE / RECONNECTING — CLICK 🔌 ENDPOINT":**
  - Click **🔌 Endpoint**, re-paste the full URL from `bash infra/ops.sh hud`, and click **Save & Connect**.
  - Verify the controller Function App wasn't stopped with `bash infra/ops.sh on`.
- **Resetting a Saved Connection on Windows or macOS Launcher:**
  - Windows: `powershell -ExecutionPolicy Bypass -File .\Launch-AzureReUpper-HUD.ps1 -ResetConnection`
  - macOS: `./Launch-AzureReUpper-HUD.command --reset`
- **Workflow Shows Orange/Yellow Error Outline (`⚠ ERROR`):**
  - Read the inline error message on the card (for example, temporary regional Azure OpenAI `429` rate limit). Click **⚡ Run Tick** to retry immediately; once a pass completes cleanly, the error clears automatically.
