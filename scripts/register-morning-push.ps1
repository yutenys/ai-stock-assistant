$ErrorActionPreference = 'Stop'
if ((Get-TimeZone).Id -ne 'China Standard Time') {
    throw "Expected China Standard Time, got $((Get-TimeZone).Id)"
}

$root = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'daily-morning-push.cjs'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = 'StockAssistant-DailyMorningPush'

$scheduleTime = '09:12'
$weekdaysOnly = $true
$enabled = $true
$configPath = Join-Path $root 'data\push-config.json'
if (Test-Path $configPath) {
    try {
        $cfg = Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($cfg.scheduleTime -and ($cfg.scheduleTime -match '^([01]\d|2[0-3]):[0-5]\d$')) {
            $scheduleTime = [string]$cfg.scheduleTime
        }
        if ($null -ne $cfg.weekdaysOnly) {
            $weekdaysOnly = [bool]$cfg.weekdaysOnly
        }
        if ($null -ne $cfg.enabled) {
            $enabled = [bool]$cfg.enabled
        }
    } catch {
        Write-Warning "Failed to read push-config.json, using defaults: $($_.Exception.Message)"
    }
}

$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}"' -f $script) -WorkingDirectory $root
$trigger = if ($weekdaysOnly) {
    New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At $scheduleTime
} else {
    New-ScheduledTaskTrigger -Daily -At $scheduleTime
}
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
if (-not $enabled) {
    Disable-ScheduledTask -TaskName $taskName | Out-Null
}

# Prepare the previous close independently of the 09:12 delivery.
$legacy = Get-ScheduledTask -TaskName 'StockAssistant-CycleClose' -ErrorAction SilentlyContinue
if ($legacy) {
    Enable-ScheduledTask -TaskName 'StockAssistant-CycleClose' | Out-Null
}

Get-ScheduledTask -TaskName $taskName, 'StockAssistant-CycleClose' -ErrorAction SilentlyContinue |
    Select-Object TaskName, State | Format-Table -AutoSize
Get-ScheduledTaskInfo -TaskName $taskName |
    Select-Object TaskName, LastRunTime, NextRunTime | Format-Table -AutoSize
