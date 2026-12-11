param(
    [string]$Pattern = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$ServerDir = Join-Path $RepoRoot "apps\server"
$Target = if ($Pattern) { "server.tests.test_server.RetroServerTests.$Pattern" } else { "server.tests.test_server" }

Push-Location $ServerDir
$code = 0
try {
    Write-Host "[test] cd apps/server; python -m unittest $Target -v" -ForegroundColor Cyan
    python -m unittest $Target -v
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $code
