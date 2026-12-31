$ErrorActionPreference = 'Stop'
if ((Get-TimeZone).Id -ne 'China Standard Time') {
    throw "Expected China Standard Time, got $((Get-TimeZone).Id)"
}

$root = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'daily-morning-push.cjs'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = 'StockAssistant-DailyMorningPush'

$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}"' -f $script) -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '09:12'
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null

# Prepare the previous close independently of the 09:12 delivery.
$legacy = Get-ScheduledTask -TaskName 'StockAssistant-CycleClose' -ErrorAction SilentlyContinue
if ($legacy) {
    Enable-ScheduledTask -TaskName 'StockAssistant-CycleClose' | Out-Null
}

Get-ScheduledTask -TaskName $taskName, 'StockAssistant-CycleClose' -ErrorAction SilentlyContinue |
    Select-Object TaskName, State | Format-Table -AutoSize
Get-ScheduledTaskInfo -TaskName $taskName |
    Select-Object TaskName, LastRunTime, NextRunTime | Format-Table -AutoSize
