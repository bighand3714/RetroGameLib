$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$DistDir = Join-Path $RepoRoot "vitrine\packages\renderer\dist"
$AssetsTarget = Join-Path $PSScriptRoot "src\main\assets\vitrine"

if (!(Test-Path (Join-Path $DistDir "index.html"))) {
    throw "未找到 Vite 构建产物: $DistDir，请先执行 pnpm --dir vitrine build"
}

if (Test-Path $AssetsTarget) {
    Remove-Item -Path $AssetsTarget -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $AssetsTarget | Out-Null
Copy-Item -Path (Join-Path $DistDir "*") -Destination $AssetsTarget -Recurse -Force

Write-Host "已将前端产物内置到 Android APK 资产目录: $AssetsTarget" -ForegroundColor Green
