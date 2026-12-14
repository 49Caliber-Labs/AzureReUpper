param(
    [Parameter(Mandatory = $false)]
    [string]$HudUrl = "",

    [Parameter(Mandatory = $false)]
    [switch]$Compact,

    [Parameter(Mandatory = $false)]
    [switch]$InstallDesktopShortcut,

    [Parameter(Mandatory = $false)]
    [switch]$ResetConnection,

    [Parameter(Mandatory = $false)]
    [switch]$BrowserOnly
)

$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $RepoDir ".hud-connection.json"
$LocalClientHtml = Join-Path $RepoDir "dist\client\index.html"
$IconPath = Join-Path $RepoDir "dist\client\icon.ico"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-HudConfig([string]$UrlValue) {
    $Trimmed = $UrlValue.Trim()
    $JsonText = @{ hudUrl = $Trimmed } | ConvertTo-Json
    [System.IO.File]::WriteAllText($ConfigPath, "$JsonText`n", $Utf8NoBom)
    try {
        if ($env:APPDATA) {
            $ElectronUserDir = Join-Path $env:APPDATA "azurereupper-desktop"
            if (-not (Test-Path $ElectronUserDir)) {
                New-Item -ItemType Directory -Path $ElectronUserDir -Force | Out-Null
            }
            [System.IO.File]::WriteAllText((Join-Path $ElectronUserDir "hud-connection.json"), "$JsonText`n", $Utf8NoBom)
        }
    } catch {}
}

if ($ResetConnection -and (Test-Path $ConfigPath)) {
    Remove-Item -Path $ConfigPath -Force
}

if ($HudUrl -ne "") {
    Write-HudConfig -UrlValue $HudUrl
}

$SavedUrl = ""
if (Test-Path $ConfigPath) {
    try {
        $RawJson = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF).Trim()
        if ($RawJson) {
            $SavedObj = $RawJson | ConvertFrom-Json
            $SavedUrl = [string]$SavedObj.hudUrl
        }
    } catch {
        $SavedUrl = ""
    }
}

if ([string]::IsNullOrWhiteSpace($SavedUrl)) {
    try {
        Add-Type -AssemblyName Microsoft.VisualBasic
        $InputUrl = [Microsoft.VisualBasic.Interaction]::InputBox(
            "Paste your one-time AzureReUpper Live HUD URL (printed by 'bash infra/ops.sh hud' in Azure Cloud Shell), OR leave blank if you are running a local server on http://127.0.0.1:4960:`n`nExample: https://func-azurereupper-ctrl.azurewebsites.net/api/hud#key=...",
            "Connect AzureReUpper Floating Control Deck (Windows PC)",
            ""
        )
    } catch {
        $InputUrl = ""
    }

    if (-not [string]::IsNullOrWhiteSpace($InputUrl)) {
        $SavedUrl = $InputUrl.Trim()
        Write-HudConfig -UrlValue $SavedUrl
    } elseif (Test-Path $LocalClientHtml) {
        $SavedUrl = ([System.Uri]$LocalClientHtml).AbsoluteUri
    } else {
        $SavedUrl = "http://127.0.0.1:4960"
    }
}

if (-not [string]::IsNullOrWhiteSpace($SavedUrl) -and -not $SavedUrl.StartsWith("file:")) {
    try {
        if ($env:APPDATA) {
            $ElectronUserDir = Join-Path $env:APPDATA "azurereupper-desktop"
            if (-not (Test-Path $ElectronUserDir)) {
                New-Item -ItemType Directory -Path $ElectronUserDir -Force | Out-Null
            }
            $SyncJson = @{ hudUrl = $SavedUrl.Trim() } | ConvertTo-Json
            [System.IO.File]::WriteAllText((Join-Path $ElectronUserDir "hud-connection.json"), "$SyncJson`n", $Utf8NoBom)
        }
    } catch {}
}

if ($InstallDesktopShortcut) {
    try {
        $DesktopDir = [Environment]::GetFolderPath("Desktop")
        if ($DesktopDir -and (Test-Path $DesktopDir)) {
            $ShortcutPath = Join-Path $DesktopDir "AzureReUpper Control Deck.lnk"
            $WshShell = New-Object -ComObject WScript.Shell
            $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
            $Shortcut.TargetPath = "powershell.exe"
            $Shortcut.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`""
            $Shortcut.WorkingDirectory = $RepoDir
            if (Test-Path $IconPath) {
                $Shortcut.IconLocation = $IconPath
            }
            $Shortcut.Description = "Launch AzureReUpper Tactical FinOps Control Deck"
            $Shortcut.Save()
            Write-Host "Created Desktop Shortcut: $ShortcutPath" -ForegroundColor Green
        }
    } catch {
        Write-Warning "Skipped Desktop shortcut update: $($_.Exception.Message)"
    }
}

if (-not $BrowserOnly) {
    $DesktopExeCandidates = @(
        (Join-Path $RepoDir "dist\desktop\win-unpacked\AzureReUpper.exe")
    )
    $PortableMatches = Get-ChildItem -Path (Join-Path $RepoDir "dist\desktop") -Filter "AzureReUpper-*-Portable.exe" -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -ExpandProperty FullName
    if ($PortableMatches) {
        $DesktopExeCandidates += $PortableMatches
    }
    $DesktopExeCandidates += "${env:LocalAppData}\Programs\azurereupper-desktop\AzureReUpper.exe"

    $NativeExe = $DesktopExeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($NativeExe) {
        $NativeArgs = @()
        if ($SavedUrl -and -not $SavedUrl.StartsWith("file:")) {
            $NativeArgs += "--hud-url=$SavedUrl"
        }
        if ($Compact) {
            $NativeArgs += "--compact"
        }
        if ($NativeArgs.Count -gt 0) {
            Start-Process -FilePath $NativeExe -ArgumentList $NativeArgs -WorkingDirectory $RepoDir
        } else {
            Start-Process -FilePath $NativeExe -WorkingDirectory $RepoDir
        }
        exit 0
    }
}

$BrowserCandidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles}\Microsoft\Edge\Application\msedge.exe",
    "${env:LocalAppData}\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "${env:LocalAppData}\Google\Chrome\Application\chrome.exe"
)
$BrowserExe = $BrowserCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

$WinSize = if ($Compact) { "470,680" } else { "1340,900" }

if ($BrowserExe) {
    Start-Process -FilePath $BrowserExe -ArgumentList "--app=`"$SavedUrl`" --window-size=$WinSize"
} else {
    Start-Process $SavedUrl
}
