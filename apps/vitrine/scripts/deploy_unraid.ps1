param(
    [string]$UnraidHost = $(if ($env:UNRAID_HOST) { $env:UNRAID_HOST } else { "" }),
    [string]$SshUser = $(if ($env:UNRAID_SSH_USER) { $env:UNRAID_SSH_USER } else { "root" }),
    [string]$SmbRoot = $(if ($env:UNRAID_SMB_ROOT) { $env:UNRAID_SMB_ROOT } else { "" }),
    [string]$RemoteDataDir = "/mnt/user/UNRAID/RetroGameLib",
    [int]$Port = 4173,
    [string]$ServerUrl = "http://host.docker.internal:8780",
    [switch]$SkipBuild,
    [switch]$UploadOnly,
    [switch]$Rebuild,
    [switch]$Watch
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

$VitrineRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$DistSrc = Join-Path $VitrineRoot "packages\renderer\dist"
$DstVitrine = Join-Path $SmbRoot "_src\apps\vitrine"
$DstDist = Join-Path $DstVitrine "dist"

function Build-And-Sync {
    param([bool]$DoBuild)

    if ($DoBuild) {
        Write-Host "[1/3] 正在构建 @vitrine/core 与 @vitrine/renderer..." -ForegroundColor Cyan
        pnpm --dir $VitrineRoot -r build
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm build 失败，退出码: $LASTEXITCODE"
        }
    } elseif (-not (Test-Path (Join-Path $DistSrc "index.html"))) {
        throw "未找到构建产物 $DistSrc\index.html，请去掉 -SkipBuild 重新构建"
    }

    Write-Host "[2/3] 正在通过 SMB 同步产物与部署配置到 $DstVitrine" -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $DstDist | Out-Null
    foreach ($cfg in @("Dockerfile", ".dockerignore", "nginx.conf.template", "docker-compose.unraid.yml")) {
        $srcFile = Join-Path $VitrineRoot $cfg
        if (Test-Path $srcFile) {
            Copy-Item -Path $srcFile -Destination (Join-Path $DstVitrine $cfg) -Force
        }
    }

    robocopy $DistSrc $DstDist /MIR /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "robocopy 同步 dist 失败，退出码: $LASTEXITCODE"
    }
    Write-Host "[✓] SMB 构建产物已同步（热挂载生效）。" -ForegroundColor Green
}

Build-And-Sync -DoBuild (-not $SkipBuild)

if ($UploadOnly) {
    Write-Host "[3/3] 已跳过 SSH 检查（-UploadOnly）。若容器已运行，直接刷新浏览器即可生效。" -ForegroundColor Yellow
} else {
    Write-Host "[3/3] 正在检查 / 更新 Unraid 容器 retrogamelib-vitrine..." -ForegroundColor Cyan
    $RebuildFlag = if ($Rebuild) { "1" } else { "0" }
    $RemoteScript = @"
cd '$RemoteDataDir/_src/apps/vitrine'
if [ '$RebuildFlag' = '0' ] && docker inspect -f '{{.State.Running}} {{range .Mounts}}{{.Destination}} {{end}}' retrogamelib-vitrine 2>/dev/null | grep -q '^true .*/usr/share/nginx/html'; then
  echo '[*] 检测到 dist 热挂载且容器运行中，静态产物已即时更新（免重建/免重启）。'
else
  docker rm -f retrogamelib-vitrine 2>/dev/null || true
  docker build -t retrogamelib-vitrine:latest -f Dockerfile . && \
  docker run -d --name retrogamelib-vitrine --restart unless-stopped \
    --add-host=host.docker.internal:host-gateway \
    -p ${Port}:4173 \
    -e VITRINE_SERVER_URL='${ServerUrl}' \
    -v '${RemoteDataDir}/_src/apps/vitrine/dist:/usr/share/nginx/html:ro' \
    retrogamelib-vitrine:latest
fi
"@
    $Encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($RemoteScript -replace "`r`n", "`n")))
    ssh "${SshUser}@${UnraidHost}" "echo $Encoded | base64 -d | sh"
    if ($LASTEXITCODE -ne 0) {
        throw "SSH 部署失败，退出码: $LASTEXITCODE"
    }
    Write-Host "[✓] 部署完成！请访问: http://${UnraidHost}:${Port}" -ForegroundColor Green
}

if ($Watch) {
    Write-Host ""
    Write-Host "[Watch] 监听 apps/vitrine/packages 源码变动中（Ctrl+C 退出），保存即自动构建并秒级热更到 Unraid..." -ForegroundColor Cyan
    $watchDirs = @(
        (Join-Path $VitrineRoot "packages\core\src"),
        (Join-Path $VitrineRoot "packages\renderer\src")
    )
    $getStamp = {
        $latest = [DateTime]::MinValue
        foreach ($d in $watchDirs) {
            if (Test-Path $d) {
                foreach ($f in Get-ChildItem -Path $d -Recurse -File -ErrorAction SilentlyContinue) {
                    if ($f.LastWriteTimeUtc -gt $latest) { $latest = $f.LastWriteTimeUtc }
                }
            }
        }
        return $latest
    }
    $lastStamp = & $getStamp
    while ($true) {
        Start-Sleep -Milliseconds 900
        $curStamp = & $getStamp
        if ($curStamp -gt $lastStamp) {
            $lastStamp = $curStamp
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 检测到源码变更，开始增量构建并热更..." -ForegroundColor Yellow
            try {
                Build-And-Sync -DoBuild $true
                Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 热更完成，刷新浏览器 http://${UnraidHost}:${Port} 即可查看" -ForegroundColor Green
            } catch {
                Write-Host "[!] 构建/同步失败: $($_.Exception.Message)" -ForegroundColor Red
            }
        }
    }
}
