param(
    [Parameter(Mandatory = $false)]
    [string]$HudUrl = "",

    [Parameter(Mandatory = $false)]
    [switch]$Compact,

    [Parameter(Mandatory = $false)]
    [switch]$InstallDesktopShortcut
)

$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $RepoDir ".hud-connection.json"

if ($HudUrl -ne "") {
    @{ hudUrl = $HudUrl.Trim() } | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding UTF8
}

$SavedUrl = ""
if (Test-Path $ConfigPath) {
    try {
        $SavedObj = Get-Content -Path $ConfigPath -Raw | ConvertFrom-Json
        $SavedUrl = [string]$SavedObj.hudUrl
    } catch {
        $SavedUrl = ""
    }
}

if ([string]::IsNullOrWhiteSpace($SavedUrl)) {
    Add-Type -AssemblyName Microsoft.VisualBasic
    $InputUrl = [Microsoft.VisualBasic.Interaction]::InputBox(
        "Paste your one-time AzureReUpper Live HUD URL (printed by 'bash infra/ops.sh hud' in Azure Cloud Shell):`n`nExample: https://func-azurereupper-ctrl.azurewebsites.net/api/hud#key=...",
        "Connect AzureReUpper Floating Control Deck",
        ""
    )
    if ([string]::IsNullOrWhiteSpace($InputUrl)) {
        exit 0
    }
    $SavedUrl = $InputUrl.Trim()
    @{ hudUrl = $SavedUrl } | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding UTF8
}

if ($InstallDesktopShortcut) {
    $DesktopDir = [Environment]::GetFolderPath("Desktop")
    $ShortcutPath = Join-Path $DesktopDir "AzureReUpper Control Deck.lnk"
    $WshShell = New-Object -ComObject WScript.Shell
    $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = "powershell.exe"
    $Shortcut.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    $Shortcut.WorkingDirectory = $RepoDir
    $Shortcut.Description = "Launch Free-Floating AzureReUpper Tactical FinOps Control Deck"
    $Shortcut.Save()
}

$EdgeCandidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles}\Microsoft\Edge\Application\msedge.exe",
    "${env:LocalAppData}\Microsoft\Edge\Application\msedge.exe"
)
$BrowserExe = $EdgeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

$WinSize = if ($Compact) { "440,630" } else { "1280,880" }

if ($BrowserExe) {
    Start-Process -FilePath $BrowserExe -ArgumentList "--app=`"$SavedUrl`" --window-size=$WinSize"
} else {
    Start-Process $SavedUrl
}
