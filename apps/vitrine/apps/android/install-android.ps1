param(
    [string]$DeviceSerial = "",
    [string]$WirelessTarget = "",
    [string]$ServerUrl = "",
    [switch]$UseUsbReverse = $true
)

$ErrorActionPreference = "Stop"

$SdkAdb = Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools\adb.exe"
if (!(Test-Path $SdkAdb)) {
    throw "未找到 adb.exe: $SdkAdb"
}

$ApkPath = Join-Path $PSScriptRoot "build\outputs\apk\debug\vitrine-android-debug.apk"
if (!(Test-Path $ApkPath)) {
    throw "未找到已编译 APK: $ApkPath，请先执行 gradle assembleDebug"
}

if ($WirelessTarget) {
    Write-Host "[1/4] 正在通过无线 ADB 连接 $WirelessTarget ..." -ForegroundColor Cyan
    & $SdkAdb connect $WirelessTarget
}

Write-Host "[2/4] 检查已连接的 Android / RP Duo 设备..." -ForegroundColor Cyan
$devicesOut = & $SdkAdb devices -l
Write-Host $devicesOut

$onlineSerials = @()
foreach ($line in $devicesOut) {
    if ($line -match '^(\S+)\s+device(\s|$)') {
        $onlineSerials += $Matches[1]
    }
}

if ($onlineSerials.Count -eq 0) {
    Write-Host ""
    Write-Host "[!] 未检测到处于在线状态的设备。" -ForegroundColor Yellow
    Write-Host "请在 RP Duo 上：" -ForegroundColor Yellow
    Write-Host "  1) 设置 -> 关于手机/平板 -> 连点版本号 7 次开启开发者模式"
    Write-Host "  2) 开发者选项 -> 开启『USB 调试』（或『无线调试』）"
    Write-Host "  3) 用 USB 数据线连接电脑，或在无线模式下执行：adb connect <RP Duo IP>:5555"
    exit 1
}

$target = if ($DeviceSerial) { $DeviceSerial } else { $onlineSerials[0] }
Write-Host "选中目标设备: $target" -ForegroundColor Green

if ($UseUsbReverse -and ($target -notmatch ':')) {
    Write-Host "[3/4] 配置 USB 端口反向映射 tcp:8780 -> tcp:8780 ..." -ForegroundColor Cyan
    & $SdkAdb -s $target reverse tcp:8780 tcp:8780
}

Write-Host "[4/4] 安装并启动 VITRINE..." -ForegroundColor Cyan
& $SdkAdb -s $target install -r $ApkPath
$startArgs = @('-s', $target, 'shell', 'am', 'start', '-n', 'com.retrogamelib.vitrine/.MainActivity')
if ($ServerUrl) {
    $startArgs += @('--es', 'vitrine_server_url', $ServerUrl)
}
& $SdkAdb @startArgs

Write-Host "完成！VITRINE 已安装并启动。" -ForegroundColor Green
