# Entries for people and for the launcher (Start.vbs, *.bat) on a PC without Python.
# ASCII only (Windows PowerShell 5.1 reads this file with the ANSI code page).
param([Parameter(Mandatory = $true)][string]$Dir)
$ErrorActionPreference = 'Stop'
$Dir = (Resolve-Path $Dir).Path
$script:fail = 0

function Check([string]$Label, [bool]$Ok, [string]$Detail) {
    Write-Host ("[{0}] {1} {2}" -f $(if ($Ok) { 'ok' } else { 'NG' }), $Label, $Detail)
    if (-not $Ok) { $script:fail++ }
}

# exit code and stdout lines, read through a pipe as the launcher does
function Run([string]$File, [string]$Arguments) {
    $i = New-Object System.Diagnostics.ProcessStartInfo
    $i.FileName = $File; $i.Arguments = $Arguments; $i.UseShellExecute = $false; $i.CreateNoWindow = $true
    $i.RedirectStandardOutput = $true; $i.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $p = [System.Diagnostics.Process]::Start($i)
    $out = $p.StandardOutput.ReadToEnd(); $p.WaitForExit()
    return [pscustomobject]@{ Code = $p.ExitCode; Lines = @($out -split "`r?`n" | Where-Object { $_ -ne '' }) }
}
function Bat([string]$Name) { return Run 'cmd.exe' ('/c ""' + (Join-Path $Dir $Name) + '""') }
function Expect([string]$Label, $Result, [int]$Code) {
    Check $Label (($Result.Code -eq $Code) -and ($Result.Lines.Count -eq 1)) ("exit {0} (want {1}): {2}" -f $Result.Code, $Code, ($Result.Lines -join ' | '))
}

$exe = Join-Path $Dir 'DodgeChaos.exe'
if (Get-Command python, pythonw, py -ErrorAction SilentlyContinue) { throw 'python is still on PATH' }
$check = Run $exe '--check'
Check 'exe --check' ($check.Code -eq 0) ("exit {0}, {1} lines" -f $check.Code, $check.Lines.Count)
# "< nul" answers the pause that start.bat keeps for people
$diag = Run 'cmd.exe' ('/c ""' + (Join-Path $Dir 'start.bat') + '" --check < nul"')
Check 'start.bat --check' ($diag.Code -eq 0) ("exit {0}, {1} lines" -f $diag.Code, $diag.Lines.Count)
Expect 'launcher_check.bat (stopped)' (Bat 'launcher_check.bat') 1
Expect 'launcher_stop.bat (stopped)' (Bat 'launcher_stop.bat') 0

# Start.vbs: the usual way to start. It opens the default browser, too
& cscript.exe //nologo (Join-Path $Dir 'Start.vbs')
$url = ''
foreach ($n in 1..60) {
    $s = Run $exe '--status'
    if ($s.Code -eq 0) { $url = ($s.Lines[0] | ConvertFrom-Json).url; break }
    Start-Sleep -Milliseconds 500
}
Check 'Start.vbs starts the browser version' ($url -match '^http://127\.0\.0\.1:\d+/$') $url
$ready = Bat 'launcher_check.bat'
Expect 'launcher_check.bat (running)' $ready 0
Check 'launcher_check.bat shows the url' (($ready.Lines -join '').Contains($url)) ''
$page = (New-Object System.Net.WebClient)
$page.Encoding = [System.Text.Encoding]::UTF8
Check 'the game page is served' ($page.DownloadString($url).Contains('game-canvas')) ''
Expect 'launcher_stop.bat (running)' (Bat 'launcher_stop.bat') 0
Expect 'launcher_check.bat (after stop)' (Bat 'launcher_check.bat') 1
Check 'nothing is left' (@(Get-Process DodgeChaos -ErrorAction SilentlyContinue).Count -eq 0) ''

# start.bat runs the app in its console until stop.bat ends it
$i = New-Object System.Diagnostics.ProcessStartInfo
$i.FileName = 'cmd.exe'; $i.Arguments = '/c ""' + (Join-Path $Dir 'start.bat') + '" < nul"'
$i.UseShellExecute = $false; $i.CreateNoWindow = $true
$bat = [System.Diagnostics.Process]::Start($i)
$up = $false
foreach ($n in 1..60) { if ((Run $exe '--status').Code -eq 0) { $up = $true; break }; Start-Sleep -Milliseconds 500 }
Check 'start.bat starts the browser version' $up ''
Expect 'stop.bat (running)' (Bat 'stop.bat') 0
$ended = $bat.WaitForExit(15000)
Check 'start.bat ends with 0' ($ended -and ($bat.ExitCode -eq 0)) ''
if ($script:fail -gt 0) { Write-Host "FAILED: $($script:fail)"; exit 1 }
Write-Host 'entries: all passed'
exit 0
