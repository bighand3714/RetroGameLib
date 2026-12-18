param(
    [switch]$SkipWeb
)

$ErrorActionPreference = 'Stop'
$AndroidDir = $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $AndroidDir '..\..\..\..')).Path

if (-not $SkipWeb) {
    Write-Host '[1/3] 构建 VITRINE Web 前端...' -ForegroundColor Cyan
    pnpm --dir (Join-Path $RepoRoot 'apps\vitrine') -r build
}

Write-Host '[2/3] 同步前端产物到 Android assets...' -ForegroundColor Cyan
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $AndroidDir 'sync-assets.ps1')

if (-not $env:JAVA_HOME) {
    $candidate = Join-Path $env:LOCALAPPDATA 'Android\Jdk\jdk-17'
    if (Test-Path $candidate) { $env:JAVA_HOME = $candidate }
}
if (-not $env:ANDROID_HOME) {
    $candidate = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
    if (Test-Path $candidate) {
        $env:ANDROID_HOME = $candidate
        $env:ANDROID_SDK_ROOT = $candidate
    }
}
if (-not $env:JAVA_HOME) { throw '未找到 JAVA_HOME / JDK 17' }
if (-not $env:ANDROID_HOME) { throw '未找到 ANDROID_HOME / Android SDK' }

Write-Host '[3/3] 编译 Debug APK...' -ForegroundColor Cyan
$localGradle = Join-Path $env:LOCALAPPDATA 'Android\Gradle\gradle-8.9\bin\gradle.bat'
if (Test-Path $localGradle) {
    Write-Host "使用本机 Gradle: $localGradle"
    & $localGradle -p $AndroidDir assembleDebug --console=plain
} else {
    & (Join-Path $AndroidDir 'gradlew.bat') -p $AndroidDir assembleDebug --console=plain
}
if ($LASTEXITCODE -ne 0) {
    throw "Gradle 构建失败 (exit $LASTEXITCODE)"
}

$apk = Join-Path $AndroidDir 'build\outputs\apk\debug\vitrine-android-debug.apk'
if (Test-Path $apk) {
    Write-Host "完成: $apk" -ForegroundColor Green
}
