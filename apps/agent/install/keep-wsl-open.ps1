<#
Registers a Scheduled Task that starts at sign-in and keeps a WSL distro open,
so the copy-pasta agent keeps running with the screen locked or no terminal open.
Run once from a normal (non-elevated) PowerShell: .\keep-wsl-open.ps1 -Distro Ubuntu
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Distro,
    [string]$TaskName = 'copy-pasta keep WSL open'
)

$ErrorActionPreference = 'Stop'

$action = New-ScheduledTaskAction `
    -Execute 'conhost.exe' `
    -Argument "--headless wsl.exe -d `"$Distro`" --exec sleep infinity"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
    -Hidden `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Force | Out-Null

Write-Host "Registered '$TaskName'. It starts at your next sign-in."
Write-Host "To start it now: Start-ScheduledTask -TaskName '$TaskName'"
