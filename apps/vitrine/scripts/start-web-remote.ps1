param(
    [ValidateSet("preview", "dev")]
    [string]$Mode = "preview",
    [int]$Port = 0,
    [string]$ServerHost = $(if ($env:UNRAID_HOST) { $env:UNRAID_HOST } else { "127.0.0.1" }),
    [int]$ServerPort = 8780,
    [string]$ServerUrl = "",
    [switch]$SkipBuild,
    [switch]$DisableHmr
)

$ErrorActionPreference = "Stop"
$VitrineRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
if ($Port -le 0) {
    $Port = if ($Mode -eq "preview") { 4173 } else { 5173 }
}

if (-not $ServerUrl) {
    $ServerUrl = "http://${ServerHost}:${ServerPort}"
} else {
    $ServerUrl = $ServerUrl.TrimEnd("/")
}

try {
    $health = Invoke-RestMethod -Uri "$ServerUrl/api/v2/health" -TimeoutSec 3 -ErrorAction Stop
    $worksCount = if ($health.stats -and $null -ne $health.stats.works) { $health.stats.works } else { 0 }
    Write-Host "[✓] 已检测到 RetroGameLib 服务端: $ServerUrl (作品数: $worksCount)" -ForegroundColor Green
} catch {
    Write-Host "[!] 暂未连通服务端 ($ServerUrl)，网页端将暂入离线演示模式。" -ForegroundColor Yellow
    Write-Host "    若服务端在 Unraid/NAS，请传入 -ServerHost <NAS_IP> 或设置 `$env:UNRAID_HOST" -ForegroundColor Cyan
}

if ($Mode -eq "preview" -and -not $SkipBuild) {
    Write-Host "[*] 正在构建生产包（UU远程极速加载模式，避免开发态百余个模块请求）..." -ForegroundColor Cyan
    pnpm --dir $VitrineRoot -r build
    if ($LASTEXITCODE -ne 0) {
        throw "构建失败，退出码 $LASTEXITCODE"
    }
}

$env:VITE_API_PROXY_TARGET = $ServerUrl
$env:VITE_PREVIEW_PORT = "$Port"
$env:VITE_DEV_PORT = "$Port"
if ($DisableHmr) {
    $env:VITE_DISABLE_HMR = "1"
} else {
    Remove-Item Env:VITE_DISABLE_HMR -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "================ UU远程端口映射测试配置 ================" -ForegroundColor Cyan
Write-Host "  运行模式   : $Mode (监听 0.0.0.0:$Port -> 代理至 $ServerUrl)" -ForegroundColor White
Write-Host "  推荐方案   : 在 UU远程 添加 1 条端口映射：" -ForegroundColor Green
Write-Host "               被控端本机端口 = $Port" -ForegroundColor Yellow
Write-Host "               远端访问浏览器 = http://127.0.0.1:<UU远端映射端口>" -ForegroundColor Yellow
Write-Host "  说明       : 网页应用端内「服务端 API 地址」保持留空即可，所有" -ForegroundColor Gray
Write-Host "               API / Miximage / 视频 / ROM 下载均走同源代理。" -ForegroundColor Gray
Write-Host "  可选双端口 : 如需在远端同时打开原版管理台，再映射 NAS $ServerPort，" -ForegroundColor Gray
Write-Host "               并在网页端 设置 -> 原版管理台地址 填入映射后地址。" -ForegroundColor Gray
Write-Host "=========================================================" -ForegroundColor Cyan
Write-Host ""

if ($Mode -eq "preview") {
    pnpm --dir $VitrineRoot preview:renderer
} else {
    pnpm --dir $VitrineRoot dev:renderer
}
