param(
    [Parameter(Position = 0)]
    [ValidateSet("app", "launch", "hud", "status", "on", "start", "off", "stop", "kickstart", "enforce", "report", "local")]
    [string]$Command = "status",

    [Parameter(Position = 1)]
    [string]$Flag = ""
)

$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent $PSScriptRoot
$SavedConfigPath = Join-Path $RepoDir ".hud-connection.json"
$Prefix = if ($env:AZUREREUPPER_RESOURCE_PREFIX) { $env:AZUREREUPPER_RESOURCE_PREFIX } else { "azurereupper" }
$CtrlRg = "rg-$Prefix-ctrl"
$CtrlApp = "func-$Prefix-ctrl"
$Workers = @("wf01", "wf02", "wf03", "wf04", "wf05", "wf06", "wf07")

if ($Command -in @("app", "launch")) {
    $LauncherScript = Join-Path $RepoDir "Launch-AzureReUpper-HUD.ps1"
    if ($Flag -eq "--compact") {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $LauncherScript -Compact
    } else {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $LauncherScript
    }
    exit 0
}

if ($Command -eq "local") {
    Write-Host "==> Starting Local AzureReUpper Control Plane on http://127.0.0.1:4960 ..." -ForegroundColor Cyan
    Write-Host "    In the Windows App, click 'Endpoint' -> 'Use Local :4960' -> 'Save & Connect'." -ForegroundColor Yellow
    node "$RepoDir\dist\cli\azurereupper.js" dashboard --local-ledger
    exit 0
}

function Get-SavedHudEndpoint {
    if (-not (Test-Path $SavedConfigPath)) { return $null }
    try {
        $raw = [System.IO.File]::ReadAllText($SavedConfigPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF).Trim()
        if (-not $raw) { return $null }
        $obj = $raw | ConvertFrom-Json
        $urlStr = [string]$obj.hudUrl
        if ([string]::IsNullOrWhiteSpace($urlStr) -or $urlStr.StartsWith("file:")) { return $null }
        $uri = [System.Uri]$urlStr
        $base = "$($uri.Scheme)://$($uri.Authority)"
        $key = ""
        if ($uri.Fragment -and $uri.Fragment.StartsWith("#key=")) {
            $key = [System.Uri]::UnescapeDataString($uri.Fragment.Substring(5))
        }
        return @{
            BaseUrl = $base
            Key     = $key
            HudUrl  = $urlStr
        }
    } catch {
        return $null
    }
}

$AzCmd = Get-Command az -ErrorAction SilentlyContinue
$SavedEndpoint = Get-SavedHudEndpoint

if (-not $AzCmd -and -not $SavedEndpoint) {
    Write-Host ""
    Write-Host "============================================================================" -ForegroundColor Yellow
    Write-Host "  No saved .hud-connection.json or local Azure CLI ('az') detected." -ForegroundColor Yellow
    Write-Host "============================================================================" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "Option 1 — Launch the Windows Desktop App & paste your HUD Link:" -ForegroundColor Cyan
    Write-Host "  Run:  .\infra\ops.ps1 app"
    Write-Host ""
    Write-Host "Option 2 — Get your Live Azure HUD Link from Azure Cloud Shell (in browser):" -ForegroundColor Cyan
    Write-Host "  1. Open https://shell.azure.com in your browser (Bash mode)"
    Write-Host "  2. Run:  cd ~/AzureReUpper && bash infra/ops.sh hud"
    Write-Host "  3. Copy the https://func-.../api/hud#key=... link and paste it into the Windows App!"
    Write-Host ""
    Write-Host "Option 3 — Run Locally right now on this PC (Dry-Run / Local Ledger):" -ForegroundColor Cyan
    Write-Host "  Run:  .\infra\ops.ps1 local"
    Write-Host ""
    exit 1
}

function Get-SiteProp([string]$Rg, [string]$App, [string]$Prop) {
    if (-not $AzCmd) { return "" }
    $out = az resource show -g $Rg -n $App --resource-type "Microsoft.Web/sites" --query "properties.$Prop" -o tsv 2>$null
    if ($LASTEXITCODE -ne 0) { return "" }
    return "$out".Trim()
}

function Get-AppMasterKey([string]$Rg, [string]$App) {
    if (-not $AzCmd) { return "" }
    $out = az functionapp keys list -g $Rg -n $App --query "masterKey || functionKeys.default" -o tsv 2>$null
    return "$out".Trim()
}

function Get-CtrlEndpoint {
    if ($AzCmd) {
        $hostName = Get-SiteProp $CtrlRg $CtrlApp "defaultHostName"
        $key = Get-AppMasterKey $CtrlRg $CtrlApp
        if ($hostName) {
            return @{
                BaseUrl = "https://$hostName"
                Key     = $key
                HudUrl  = "https://$hostName/api/hud#key=$key"
            }
        }
    }
    if ($SavedEndpoint) {
        return $SavedEndpoint
    }
    throw "Unable to resolve Control Plane endpoint."
}

function Invoke-ControlApi([string]$Method, [string]$SubPath, $BodyObj = $null) {
    $ep = Get-CtrlEndpoint
    $headers = @{ Accept = "application/json" }
    if ($ep.Key) {
        $headers["x-functions-key"] = $ep.Key
        $headers["Authorization"] = "Bearer $($ep.Key)"
    }
    $uri = "$($ep.BaseUrl)/api/control$SubPath"
    if ($null -ne $BodyObj) {
        $jsonBody = $BodyObj | ConvertTo-Json -Depth 6
        return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -ContentType "application/json" -Body $jsonBody -TimeoutSec 120
    }
    return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -TimeoutSec 120
}

switch ($Command) {
    "hud" {
        $ep = Get-CtrlEndpoint
        $hudUrl = $ep.HudUrl
        try { Set-Clipboard -Value $hudUrl } catch {}
        Write-Host ""
        Write-Host "============================================================================" -ForegroundColor Cyan
        Write-Host "  AzureReUpper Live Tactical FinOps Control Deck & Floating HUD" -ForegroundColor Cyan
        Write-Host "============================================================================" -ForegroundColor Cyan
        Write-Host $hudUrl -ForegroundColor Green
        Write-Host "============================================================================" -ForegroundColor Cyan
        Write-Host "(Copied to your Windows Clipboard! Run '.\infra\ops.ps1 app' to launch.)" -ForegroundColor Yellow
        Write-Host ""
    }

    "status" {
        if ($AzCmd) {
            Write-Host "==> Azure Compute Host States:" -ForegroundColor Cyan
            foreach ($s in (@("ctrl") + $Workers)) {
                $st = Get-SiteProp "rg-$Prefix-$s" "func-$Prefix-$s" "state"
                $hn = Get-SiteProp "rg-$Prefix-$s" "func-$Prefix-$s" "defaultHostName"
                $stDisp = if ($st) { $st } else { "Unknown" }
                $hnDisp = if ($hn) { $hn } else { "no-host" }
                Write-Host ("    {0,-26} : {1,-10} ({2})" -f "func-$Prefix-$s", $stDisp, $hnDisp)
            }
            Write-Host ""
        } else {
            Write-Host "==> Connected via saved Control Plane endpoint ($($SavedEndpoint.BaseUrl))" -ForegroundColor Cyan
        }
        $resp = Invoke-ControlApi -Method "Get" -SubPath "/status"
        $r = if ($resp.report) { $resp.report } else { $resp }
        Write-Host ("    Campaign Day       : Day {0} of {1} (Streak: {2}d)" -f $r.campaignDay, $r.targetCampaignDays, $r.activeStreakDays)
        Write-Host ("    Today UTC Spend    : `${0:N4} USD ({1})" -f $r.totalDailySpendUsd, $r.reportDateUtc) -ForegroundColor Yellow
        Write-Host ("    60d Compiled Total : `${0:N4} / `${1:N2} USD" -f $r.cumulativeTotalSpendUsd, $r.globalCapUsd) -ForegroundColor Cyan
        Write-Host ""
        $r.workflows | Select-Object workflowId, status, runsCount, itemsOrganized, effectiveSpendUsd | Format-Table -AutoSize
    }

    { $_ -in @("off", "stop") } {
        if ($AzCmd) {
            Write-Host "==> Stopping all 7 autonomous worker Function Apps..." -ForegroundColor Yellow
            foreach ($s in $Workers) {
                Write-Host "    Stopping func-$Prefix-$s ..."
                az functionapp stop -g "rg-$Prefix-$s" -n "func-$Prefix-$s"
            }
            if ($Flag -eq "--all") {
                Write-Host "    Stopping controller $CtrlApp ..."
                az functionapp stop -g $CtrlRg -n $CtrlApp
            }
        } else {
            Write-Host "==> Pausing all 7 worker Function Apps via Control Plane API..." -ForegroundColor Yellow
            Invoke-ControlApi -Method "Post" -SubPath "/power-all" -BodyObj @{ mode = "pause_all" } | Out-Null
        }
        Write-Host "==> Done." -ForegroundColor Green
    }

    { $_ -in @("on", "start") } {
        if ($AzCmd) {
            Write-Host "==> Starting Controller and all 7 worker Function Apps..." -ForegroundColor Cyan
            foreach ($s in (@("ctrl") + $Workers)) {
                Write-Host "    Starting func-$Prefix-$s ..."
                az functionapp start -g "rg-$Prefix-$s" -n "func-$Prefix-$s"
            }
        } else {
            Write-Host "==> Starting selected worker Function Apps via Control Plane API..." -ForegroundColor Cyan
            Invoke-ControlApi -Method "Post" -SubPath "/power-all" -BodyObj @{ mode = "start_selected" } | Out-Null
        }
        Write-Host "==> Active runners started." -ForegroundColor Green
    }

    "kickstart" {
        if ($AzCmd) {
            Write-Host "==> Triggering parallel execution ticks across all 7 workflows..." -ForegroundColor Cyan
            foreach ($s in $Workers) {
                $rg = "rg-$Prefix-$s"
                $app = "func-$Prefix-$s"
                $hn = Get-SiteProp $rg $app "defaultHostName"
                $wk = Get-AppMasterKey $rg $app
                if ($hn) {
                    Write-Host "    Dispatching tick to $app ($hn) ..."
                    Start-Job -ScriptBlock {
                        param($u)
                        try { Invoke-RestMethod -Method Post -Uri $u -TimeoutSec 300 | Out-Null } catch {}
                    } -ArgumentList "https://$hn/api/tick?code=$wk" | Out-Null
                }
            }
        } else {
            Write-Host "==> Dispatching live boost ticks via Control Plane API..." -ForegroundColor Cyan
            $res = Invoke-ControlApi -Method "Post" -SubPath "/boost-all"
            Write-Host "    Triggered $($res.triggeredCount) active workflow(s)." -ForegroundColor Green
        }
        Write-Host "==> Dispatched!" -ForegroundColor Green
    }

    "enforce" {
        Invoke-ControlApi -Method "Post" -SubPath "/enforce" | ConvertTo-Json -Depth 6
    }

    "report" {
        Invoke-ControlApi -Method "Post" -SubPath "/report" | ConvertTo-Json -Depth 6
    }
}
