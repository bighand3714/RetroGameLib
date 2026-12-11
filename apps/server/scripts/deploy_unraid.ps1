param(
    [string]$UnraidHost = $(if ($env:UNRAID_HOST) { $env:UNRAID_HOST } else { "" }),
    [string]$SshUser = $(if ($env:UNRAID_SSH_USER) { $env:UNRAID_SSH_USER } else { "root" }),
    [string]$SmbRoot = $(if ($env:UNRAID_SMB_ROOT) { $env:UNRAID_SMB_ROOT } else { "" }),
    [string]$RemoteDataDir = "/mnt/user/UNRAID/RetroGameLib",
    [switch]$UploadOnly,
    [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
if (-not $SmbRoot -and $UnraidHost) {
    $SmbRoot = "\\$UnraidHost\unraid\RetroGameLib"
}
if (-not $SmbRoot) {
    throw "请通过 -UnraidHost <IP> / -SmbRoot <UNC路径> 或环境变量 UNRAID_HOST 指定目标服务器"
}
if (-not $UnraidHost -and $SmbRoot -match '^\\\\([^\\]+)\\') {
    $UnraidHost = $Matches[1]
}
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$ServerSrc = Join-Path $RepoRoot "apps\server"

Write-Host "[1/3] 正在通过 SMB 初始化目录结构: $SmbRoot" -ForegroundColor Cyan
foreach ($sub in @("raw", "gamefaqs", "media", "saves", "_server", "_src\apps\server")) {
    New-Item -ItemType Directory -Force -Path (Join-Path $SmbRoot $sub) | Out-Null
}

$EnvExampleSrc = Join-Path $RepoRoot "data\RetroGameLib\_server\.env.example"
$EnvExampleDst = Join-Path $SmbRoot "_server\.env.example"
if (Test-Path $EnvExampleSrc) {
    Copy-Item -Path $EnvExampleSrc -Destination $EnvExampleDst -Force
}

$SampleMediaSrc = Join-Path $RepoRoot "assets\demo\famicom\1278"
$SampleMediaDst = Join-Path $SmbRoot "media\famicom\1278"
if ((Test-Path $SampleMediaSrc) -and -not (Test-Path $SampleMediaDst)) {
    Write-Host "[*] 预置示例媒体 famicom/1278（恶魔城传说）..." -ForegroundColor DarkCyan
    Copy-Item -Path $SampleMediaSrc -Destination $SampleMediaDst -Recurse -Force
}

Write-Host "[2/3] 正在同步 apps/server 源码与 Compose 配置到 $SmbRoot\_src" -ForegroundColor Cyan
$DstServer = Join-Path $SmbRoot "_src\apps\server"
robocopy $ServerSrc $DstServer /MIR /XD "__pycache__" "tests" ".pytest_cache" /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) {
    throw "robocopy 同步 apps/server 失败，退出码: $LASTEXITCODE"
}
Copy-Item -Path (Join-Path $ServerSrc "docker-compose.unraid.yml") -Destination (Join-Path $SmbRoot "_src\docker-compose.unraid.yml") -Force
Write-Host "[✓] SMB 文件已就绪。" -ForegroundColor Green

if ($UploadOnly) {
    Write-Host "[3/3] 已跳过 SSH 重启（-UploadOnly）。若仅改了前端静态文件直接刷新浏览器，若改了 Python 可执行：" -ForegroundColor Yellow
    Write-Host "      ssh $SshUser@$UnraidHost 'docker restart retrogamelib-server'" -ForegroundColor White
    exit 0
}

Write-Host "[3/3] 正在通过 SSH 更新 Unraid 容器..." -ForegroundColor Cyan
$RebuildFlag = if ($Rebuild) { "1" } else { "0" }
$RemoteCmd = @"
chown -R nobody:users $RemoteDataDir && cd $RemoteDataDir/_src && \
if [ "$RebuildFlag" = "0" ] && docker inspect -f '{{range .Mounts}}{{.Destination}}{{println}}{{end}}' retrogamelib-server 2>/dev/null | grep -qx "/app/server"; then \
  echo "[*] 检测到源码热挂载，直接重启容器生效..." && docker restart retrogamelib-server; \
elif docker compose version >/dev/null 2>&1; then \
  docker compose -f docker-compose.unraid.yml up -d --build; \
elif command -v docker-compose >/dev/null 2>&1; then \
  docker-compose -f docker-compose.unraid.yml up -d --build; \
else \
  docker build -t retrogamelib-server:latest -f apps/server/Dockerfile apps/server && \
  docker rm -f retrogamelib-server 2>/dev/null || true && \
  docker run -d --name retrogamelib-server --restart unless-stopped --user 99:100 -p 8780:8780 \
    -e VITRINE_HOST=0.0.0.0 -e VITRINE_PORT=8780 -e VITRINE_MODE=unraid-server \
    -e ROMS_ROOT=/data/roms -e DATA_ROOT=/data/RetroGameLib \
    -v /mnt/user/UNRAID/roms:/data/roms:rw \
    -v ${RemoteDataDir}:/data/RetroGameLib:rw \
    -v /mnt/user/UNRAID/bios:/data/RetroGameLib/bios:rw \
    -v ${RemoteDataDir}/_src/apps/server/server:/app/server:ro \
    retrogamelib-server:latest; \
fi
"@
ssh -t "${SshUser}@${UnraidHost}" $RemoteCmd
if ($LASTEXITCODE -ne 0) {
    throw "SSH 部署失败，退出码: $LASTEXITCODE"
}

Write-Host "[✓] 部署完成！请访问: http://${UnraidHost}:8780" -ForegroundColor Green
