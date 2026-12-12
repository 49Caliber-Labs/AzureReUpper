param(
    [Parameter(Mandatory = $false)]
    [string]$Prefix = "azurereupper",

    [Parameter(Mandatory = $false)]
    [string]$ZipPath = "./deploy.zip"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $ZipPath)) {
    Write-Host "Packaging single multi-role deployment archive at $ZipPath ..."
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "TypeScript build failed." }
    Compress-Archive -Path host.json, package.json, package-lock.json, node_modules, dist -DestinationPath $ZipPath -Force
}

$targets = @(
    @{ Rg = "rg-$Prefix-ctrl"; App = "func-$Prefix-ctrl" },
    @{ Rg = "rg-$Prefix-wf01"; App = "func-$Prefix-wf01" },
    @{ Rg = "rg-$Prefix-wf02"; App = "func-$Prefix-wf02" },
    @{ Rg = "rg-$Prefix-wf03"; App = "func-$Prefix-wf03" },
    @{ Rg = "rg-$Prefix-wf04"; App = "func-$Prefix-wf04" },
    @{ Rg = "rg-$Prefix-wf05"; App = "func-$Prefix-wf05" },
    @{ Rg = "rg-$Prefix-wf06"; App = "func-$Prefix-wf06" },
    @{ Rg = "rg-$Prefix-wf07"; App = "func-$Prefix-wf07" }
)

foreach ($t in $targets) {
    Write-Host "Deploying $($t.App) in $($t.Rg) ..." -ForegroundColor Cyan
    az functionapp deployment source config-zip `
        --resource-group $t.Rg `
        --name $t.App `
        --src $ZipPath
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to deploy $($t.App) in $($t.Rg)."
    }
}

Write-Host "All 8 Function Apps (1 Control Plane + 7 Isolated Workers) deployed." -ForegroundColor Green
