param(
    [int]$Port = 8780,
    [switch]$LocalOnly,
    [switch]$OpenFirewall
)

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$BindHost = if ($LocalOnly) { "127.0.0.1" } else { "0.0.0.0" }

if ($OpenFirewall -and -not $LocalOnly) {
    & (Join-Path $PSScriptRoot "allow_lan_firewall.ps1") -Port $Port
}

Push-Location $Root
try {
    if ($LocalOnly) {
        Write-Host "[RetroGameLib] 以仅本机模式启动: http://127.0.0.1:$Port" -ForegroundColor Cyan
    } else {
        Write-Host "[RetroGameLib] 以局域网模式启动 (0.0.0.0:$Port)..." -ForegroundColor Cyan
    }
    python -m server.app --host $BindHost --port $Port
} finally {
    Pop-Location
}
