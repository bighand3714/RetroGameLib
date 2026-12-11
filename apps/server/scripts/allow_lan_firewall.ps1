param(
    [int]$Port = 8780,
    [ValidateSet("Private", "Any")]
    [string]$Profile = "Private"
)

$RuleName = "RetroGameLib Server (TCP $Port)"
$IsAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)

$Existing = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if ($Existing) {
    Write-Host "[✓] 防火墙放行规则已存在: $RuleName" -ForegroundColor Green
    exit 0
}

if (-not $IsAdmin) {
    Write-Host "[!] 添加 Windows 防火墙入站规则需要管理员权限。" -ForegroundColor Yellow
    Write-Host "    请以【管理员身份】打开 PowerShell 后执行：" -ForegroundColor Cyan
    Write-Host "    .\apps\server\scripts\allow_lan_firewall.ps1 -Port $Port" -ForegroundColor White
    exit 1
}

$FwProfile = if ($Profile -eq "Any") { @("Private", "Public", "Domain") } else { @("Private", "Domain") }
New-NetFirewallRule `
    -DisplayName $RuleName `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $Port `
    -Profile $FwProfile | Out-Null

Write-Host "[✓] 已放行 Windows 防火墙入站端口 TCP $Port ($($FwProfile -join ', '))" -ForegroundColor Green
