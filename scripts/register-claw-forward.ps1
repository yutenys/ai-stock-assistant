$ErrorActionPreference = 'Stop'
if ((Get-TimeZone).Id -ne 'China Standard Time') { throw 'Expected China Standard Time' }
$runner = Join-Path $PSScriptRoot 'claw-forward.js'
$node = (Get-Command node.exe).Source
$python = (Get-Command python.exe).Source
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
foreach ($slot in '1000','1305','1430','1630') {
    $at = $slot.Insert(2,':')
    $action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}" {1} "{2}"' -f $runner,$slot,$python)
    $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At $at
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName "AiStockAssistant-Claw-$slot" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    Get-ScheduledTaskInfo -TaskName "AiStockAssistant-Claw-$slot" | Select-Object TaskName,NextRunTime
}
