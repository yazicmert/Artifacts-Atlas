# Starts the built app the way a user does (no test switch) and checks the whole life cycle:
# the launcher starts the backend, opens the app window with its own browser profile, and
# when that window is closed the launcher and the backend both quit. Also checks that the
# Windows-only readers work on this machine's real Start Menu and Store folders, and that
# the file-dialog and update scripts are valid Windows PowerShell.
$ErrorActionPreference = 'Stop'
# What went wrong also stands on the run's page, not only in its log
trap { Write-Host "::error::$($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"; break }
$Root = Split-Path -Parent $PSScriptRoot
$App = Join-Path $Root 'dist\ArtifactAtlas'
$Exe = Join-Path $App 'ArtifactAtlas.exe'
$Node = Join-Path $App 'runtime\node.exe'
$DataDir = Join-Path $env:LOCALAPPDATA 'ArtifactAtlas'
$UrlFile = Join-Path $DataDir 'window-url.txt'
$WindowProfile = Join-Path $DataDir 'window'

Write-Host '==> [Launch 1/7] PowerShell scripts the app writes parse under Windows PowerShell'
$Check = Join-Path ([System.IO.Path]::GetTempPath()) ('atlas-scripts-' + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Check | Out-Null
$Src = ([System.Uri](Join-Path $Root 'src\platform')).AbsoluteUri
@"
import fs from 'node:fs';
import { windowsPickerScript } from '$Src/windows-picker.js';
import { windowsSwapScript } from '$Src/self-update-windows.js';
fs.writeFileSync(process.argv[2] + '/pick-app.ps1', windowsPickerScript('app', { startMenuDir: 'C:\\Start Menu' }));
fs.writeFileSync(process.argv[2] + '/pick-folder.ps1', windowsPickerScript('folder'));
fs.writeFileSync(process.argv[2] + '/swap.ps1', windowsSwapScript());
"@ | Set-Content -LiteralPath (Join-Path $Check 'write.mjs') -Encoding UTF8
& $Node (Join-Path $Check 'write.mjs') $Check
foreach ($f in Get-ChildItem $Check -Filter *.ps1) {
  $errors = $null
  [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$errors) | Out-Null
  if ($errors.Count -gt 0) { throw "$($f.Name) does not parse: $($errors[0].Message)" }
  Write-Host "  $($f.Name) parses"
}
Remove-Item -LiteralPath $Check -Recurse -Force

Write-Host '==> [Launch 2/7] Real Start Menu, program icons and Store folders of this machine'
& $Node (Join-Path $Root 'scripts\probe-windows.mjs') $Exe
if ($LASTEXITCODE -ne 0) { throw 'the Windows readers found nothing on this machine' }

Write-Host '==> [Launch 3/7] The summary beside the clock draws, with real logos'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$Any = [System.Reflection.BindingFlags]'NonPublic,Public,Static,Instance'
$Program = [System.Reflection.Assembly]::LoadFrom($Exe)
$Logos = Join-Path $App 'app\src\ui\public\logos'
$Json = '{"version":1,"check":{"everyMinutes":60,"at":"2026-01-10T10:00:00.000Z","needWindow":["ChatGPT"]},"apps":[{"name":"Cline","icon":null,"logo":"cline","scannedAt":"2026-01-10T10:00:00.000Z","bytes":2147483648,"leftoverBytes":1610612736,"week":{"deltaBytes":-1048576000,"since":"2026-01-03T10:00:00.000Z","cleanedUp":true},"deltaBytes":1073741824,"since":"2026-01-01T10:00:00.000Z","cleanedUp":false,"uncompared":null,"changed":{"since":"2026-01-01T10:00:00.000Z","files":400,"newFiles":340,"newBytes":1048576},"removableBytes":1048576,"parts":[{"id":"sessions","bytes":1610612736},{"id":"temp","bytes":536870912}],"grew":{"id":"temp","bytes":268435456,"since":"2026-01-01T10:00:00.000Z"},"history":[{"bytes":1073741824},{"bytes":2147483648}]}],"moreApps":0,"removable":{"bytes":1048576,"apps":1,"onlyApp":"Cline","unknownApps":0},"quarantine":{"heldBytes":5,"readyBytes":0,"scheduledBytes":0,"nextDueAt":null,"waitingBytes":5,"nextReadyAt":"2026-02-02T10:00:00.000Z"}}'
$Summary = $Program.GetType('MenuSummary').GetMethod('Parse', $Any).Invoke($null, @($Json))
if (-not $Summary) { throw 'the summary was not understood' }
foreach ($Logo in Get-ChildItem $Logos -Filter *.svg) {
  $Shape = $Program.GetType('SvgPath').GetMethod('Load', $Any).Invoke($null, @($Logo.FullName))
  $Shape.Flatten() # else the bounds hold the curves' handles too
  $Box = $Shape.GetBounds()
  if ($Shape.PointCount -lt 3 -or $Box.Left -lt -0.5 -or $Box.Top -lt -0.5 -or $Box.Right -gt 24.5 -or $Box.Bottom -gt 24.5) { throw "$($Logo.Name) is not drawn on its 24 unit grid: $Box" }
}
foreach ($Dark in $true, $false) {
  $Colors = $Program.GetType('SummaryColors').GetMethod('Of', $Any).Invoke($null, @($Dark))
  # Reflection takes the plain objects only, not the wrapped ones a cmdlet returns
  $Given = New-Object object[] 6
  $Given[0] = $Summary.PSObject.BaseObject
  $Given[1] = $DataDir.PSObject.BaseObject
  $Given[2] = $Logos.PSObject.BaseObject
  $Given[3] = [DateTime]::UtcNow
  $Given[4] = $Colors.PSObject.BaseObject
  $Given[5] = '99.0.0'
  $Panel = $Program.GetType('SummaryPanel').GetConstructors($Any)[0].Invoke($Given)
  $Picture = New-Object System.Drawing.Bitmap $Panel.Width, $Panel.Height
  $Panel.DrawToBitmap($Picture, (New-Object System.Drawing.Rectangle 0, 0, $Panel.Width, $Panel.Height))
  $Inks = @{}
  for ($x = 0; $x -lt $Picture.Width; $x += 2) { for ($y = 0; $y -lt $Picture.Height; $y += 2) { $Inks[$Picture.GetPixel($x, $y).ToArgb()] = $true } }
  Write-Host "  dark=${Dark}: $($Panel.Width) x $($Panel.Height), $($Inks.Count) colors; $($Panel.AccessibleDescription)"
  if ($Inks.Count -lt 20 -or $Panel.Height -lt 200) { throw 'the summary was drawn empty' }
  if (-not $Panel.AccessibleDescription.Contains('Version 99.0.0 is available')) { throw 'the summary does not name the new version' }
  # A row opens in place, and closes again
  $Closed = $Panel.Height
  $Toggle = $Program.GetType('SummaryPanel').GetMethod('Toggle', $Any)
  $Row = @($Summary.GetType().GetField('Apps', $Any).GetValue($Summary.PSObject.BaseObject)[0].PSObject.BaseObject)
  $null = $Toggle.Invoke($Panel, $Row)
  Write-Host "  opened: $($Panel.Height) high; $($Panel.AccessibleDescription)"
  if ($Panel.Height -lt $Closed + 80 -or -not $Panel.AccessibleDescription.Contains('Session records 1')) { throw 'the row did not open' }
  $null = $Toggle.Invoke($Panel, $Row)
  if ($Panel.Height -ne $Closed) { throw 'the row did not close' }
  # Refresh and what a check left to the window are there only while no window is open
  $ShowRefresh = $Program.GetType('SummaryPanel').GetMethod('ShowRefresh', $Any)
  $null = $ShowRefresh.Invoke($Panel, @($true, $false))
  if ($Panel.Height -le $Closed) { throw 'the summary does not say what needs the window' }
  $null = $ShowRefresh.Invoke($Panel, @($true, $true))
  if ($Panel.AccessibleDescription -ne 'Refreshing') { throw 'the summary does not say that it is refreshing' }
  $Panel.Dispose()
}

# Which app is at work: from the file the backend renews, and nothing from an old one
$Text = '{"version":1,"at":"2026-01-10T11:59:30.000Z","since":"2026-01-10T11:00:00.000Z","apps":[{"name":"Cline","recordAt":"2026-01-10T11:59:28.000Z","sessions":2,"files":12,"newFiles":3,"atLeast":false}]}'
$Noon = [DateTime]::SpecifyKind([DateTime]'2026-01-10 12:00', 'Utc')
$ParseLive = $Program.GetType('LiveApp').GetMethod('Parse', $Any)
$Working = $Program.GetType('SummaryText').GetMethod('Working', $Any)
$Found = $ParseLive.Invoke($null, @($Text, $Noon))
$Said = $Working.Invoke($null, @($Found[0].PSObject.BaseObject, $Noon))
if ($Said -ne "Working now $([char]0xB7) 12 files written") { throw "the summary says of an app at work: '$Said'" }
if ($ParseLive.Invoke($null, @($Text, $Noon.AddMinutes(5))).Count -ne 0) { throw 'an old file says who is at work' }

# The mark for a new version: compared with the version the build wrote into this program
$Mark = $Program.GetType('UpdateMark')
[string]$Running = $Mark.GetMethod('Running', $Any).Invoke($null, @())
$Newer = $Mark.GetMethod('Newer', $Any)
if ($Newer.Invoke($null, @('99.0.0', $Running)) -ne '99.0.0') { throw "no mark for a newer version (running: '$Running')" }
if ($Newer.Invoke($null, @($Running, $Running))) { throw 'a mark for the version that is running' }
$Dot = $Mark.GetMethod('Alone', $Any).Invoke($null, @(16))
if ($Dot.GetPixel(8, 8).R -lt 200 -or $Dot.GetPixel(0, 0).A -ne 0) { throw 'the dot is not drawn' }
$DotIcon = $Mark.GetMethod('IconOf', $Any).Invoke($null, @($Dot.PSObject.BaseObject))

# The key is only in the address the app opened its own window with
function Get-Key($Window) {
  $Key = [regex]::Match($Window.CommandLine, '--app=http://127\.0\.0\.1:\d+/\?token=([0-9a-f]{64})(?:\s|"|$)').Groups[1].Value
  if (-not $Key) { throw 'the window was not opened with a key' }
  $Key
}
function Find-Window {
  for ($i = 0; $i -lt 300; $i++) {
    $Found = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('--app=') -and $_.CommandLine.Contains($WindowProfile) } | Select-Object -First 1
    if ($Found) { return $Found }
    Start-Sleep -Milliseconds 100
  }
  throw 'no app window was opened'
}

Write-Host '==> [Launch 4/7] Starting ArtifactAtlas.exe as a user would'
Remove-Item -LiteralPath $UrlFile -Force -ErrorAction SilentlyContinue
$Launcher = Start-Process -FilePath $Exe -PassThru
$Url = $null
for ($i = 0; $i -lt 600 -and -not $Url; $i++) {
  if (Test-Path $UrlFile) { $Url = (Get-Content $UrlFile -Raw).Trim() }
  else { Start-Sleep -Milliseconds 100 }
}
if (-not $Url) { throw 'the launcher did not start the backend' }
$Health = Invoke-RestMethod -Uri "$Url/api/health"
Write-Host "  backend at $Url, status $($Health.status)"
$Window = Find-Window
Write-Host "  window: $($Window.Name) (pid $($Window.ProcessId))"
$Backend = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.ExecutablePath -eq $Node } | Select-Object -First 1
if (-not $Backend) { throw 'the backend process was not found' }
$Token = Get-Key $Window
if ($Backend.CommandLine.Contains($Token)) { throw 'the key is an argument of the backend' }
if ((Get-Content $UrlFile -Raw).Contains($Token)) { throw 'window-url.txt holds the key' }
# Any other program that asks for the page gets neither the page nor the key
$Status = 0
try { Invoke-WebRequest -Uri "$Url/" -UseBasicParsing | Out-Null } catch { $Status = [int]$_.Exception.Response.StatusCode }
if ($Status -ne 401) { throw "the page opened without the key (status $Status)" }
if (-not (Invoke-WebRequest -Uri "$Url/?token=$Token" -UseBasicParsing).Content.Contains('atlas-api-token')) { throw 'the page did not open with the key' }
Write-Host '  the page opens with the key of the app''s own window only'

# [Taskbar] below is the program's own class, loaded with it above
Write-Host '==> [Launch 5/7] The window is the app''s own in the taskbar, with a list of its own'
$WindowId = $Window.ProcessId
$Id = ''
for ($i = 0; $i -lt 300 -and $Id -ne [Taskbar]::AppId; $i++) {
  foreach ($Handle in [Taskbar]::WindowsOf($WindowId)) { $Id = [Taskbar]::IdOf($Handle) }
  Start-Sleep -Milliseconds 100
}
if ($Id -ne [Taskbar]::AppId) { throw "the window's identity in the taskbar is '$Id'" }
function Find-JumpList {
  $Lists = Join-Path $env:APPDATA 'Microsoft\Windows\Recent\CustomDestinations'
  foreach ($File in Get-ChildItem $Lists -Filter *.customDestinations-ms -ErrorAction SilentlyContinue) {
    try { if ([System.Text.Encoding]::Unicode.GetString([System.IO.File]::ReadAllBytes($File.FullName)).Contains('--open=quarantine') -or
      [System.Text.Encoding]::Unicode.GetString([System.IO.File]::ReadAllBytes($File.FullName), 1, $File.Length - 1).Contains('--open=quarantine')) { return $File.FullName } } catch { }
  }
}
for ($i = 0; $i -lt 100 -and -not (Find-JumpList); $i++) { Start-Sleep -Milliseconds 100 }
$JumpList = Find-JumpList
if (-not $JumpList) {
  # Says why, which the app itself keeps quiet about
  [Taskbar]::SetJumpList($Exe, [Taskbar+Item[]]@((New-Object 'Taskbar+Item' 'Quarantine', '--open=quarantine', 'test')))
  throw 'the taskbar list was not written'
}
Write-Host "  identity $Id, list $(Split-Path -Leaf $JumpList)"
# Only told: a runner may have no taskbar to lay it over
try {
  foreach ($Handle in [Taskbar]::WindowsOf($WindowId)) {
    [Taskbar]::SetOverlay($Handle, $DotIcon.Handle, 'test')
    [Taskbar]::SetOverlay($Handle, [IntPtr]::Zero, $null)
  }
  Write-Host '  the taskbar took the dot for a new version'
} catch { Write-Host "  the taskbar did not take the dot for a new version: $($_.Exception.Message)" }

Write-Host '==> [Launch 6/7] A second start hands its action to the open window'
function Ask([string]$Route, [string]$Body) {
  Invoke-RestMethod -Method Post -Uri "$Url$Route" -Headers @{ 'X-Atlas-Token' = $Token } -ContentType 'application/json' -Body $Body
}
$Second = Start-Process -FilePath $Exe -ArgumentList '--open=quarantine' -PassThru
if (-not $Second.WaitForExit(15000)) { throw 'the second start kept running' }
$Last = $null
for ($i = 0; $i -lt 100 -and $Last -ne 'quarantine'; $i++) { Start-Sleep -Milliseconds 100; $Last = (Ask '/api/shell' '{}').lastAction }
if ($Last -ne 'quarantine') { throw "the action did not arrive (last: '$Last')" }
$Launchers = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $Exe })
if ($Launchers.Count -ne 1) { throw "$($Launchers.Count) copies are running" }

function Close-Window {
  # A window that closes within 4 seconds is taken for one handed to another browser, and the
  # launcher then keeps the app running until the user says so; a user's window stays open longer
  Start-Sleep -Seconds 6
  # All browser processes of this profile, as when the user closes the window
  Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($WindowProfile) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
function Wait-Backend-Gone([int]$ProcessId) {
  for ($i = 0; $i -lt 100 -and (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 100 }
  if (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) { throw 'the backend kept running after its window closed' }
}

Write-Host '==> [Launch 7/7] Closing the window: with the summary on the icon stays, without it all quits'
Ask '/api/settings/menu-bar' '{"on":true}' | Out-Null
# Only the permission: nothing is scanned here, so there is no app to watch
Ask '/api/permissions/home-folder-scan' '{"granted":true}' | Out-Null
Ask '/api/settings/live' '{"on":true}' | Out-Null
function Find-Live { Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.Contains('cli.js" live ') } | Select-Object -First 1 }
if (Find-Live) { throw 'a second process looks while the window is open' }
Close-Window
Wait-Backend-Gone $Backend.ProcessId
Start-Sleep -Seconds 2
if ($Launcher.HasExited) { throw 'the icon beside the clock did not stay' }
if (Test-Path $UrlFile) { throw 'window-url.txt was left behind' }
Write-Host '  the icon stays and the backend stopped'
for ($i = 0; $i -lt 100 -and -not (Find-Live); $i++) { Start-Sleep -Milliseconds 100 }
$Live = Find-Live
if (-not $Live) { throw 'nobody says which app is at work' }
Start-Sleep -Seconds 3
if (-not (Find-Live)) { throw 'the process that says which app is at work ended' }
Write-Host "  which app is at work is looked at without a window ($([math]::Round((Get-Process -Id $Live.ProcessId).WorkingSet64 / 1MB)) MB)"
# The process Refresh starts: once, without a window, a port or a question
& $Node (Join-Path $App 'app\src\cli.js') check --data-dir $DataDir
Write-Host "  a check without a window ended with $LASTEXITCODE"
if ($LASTEXITCODE -notin 0, 3) { throw 'the check without a window failed' }
$Again = Start-Process -FilePath $Exe -PassThru
$Url = $null
for ($i = 0; $i -lt 600 -and -not $Url; $i++) {
  if (Test-Path $UrlFile) { $Url = (Get-Content $UrlFile -Raw).Trim() } else { Start-Sleep -Milliseconds 100 }
}
if (-not $Url) { throw 'starting it again did not open the app' }
if (-not $Again.WaitForExit(15000)) { throw 'the second copy kept running' }
for ($i = 0; $i -lt 100 -and (Find-Live); $i++) { Start-Sleep -Milliseconds 100 }
if (Find-Live) { throw 'two processes look while the window is open' }
$Before = $Token
$Token = Get-Key (Find-Window)
if ($Token -eq $Before) { throw 'the key of the last start was used again' }
Ask '/api/settings/menu-bar' '{"on":false}' | Out-Null
$Backend = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.ExecutablePath -eq $Node } | Select-Object -First 1
Close-Window
if (-not $Launcher.WaitForExit(20000)) { throw 'the launcher kept running after its window closed' }
Wait-Backend-Gone $Backend.ProcessId
if (Test-Path $UrlFile) { throw 'window-url.txt was left behind' }

# As the uninstaller does
Start-Process -FilePath $Exe -ArgumentList '--forget-menus' -Wait
if (Find-JumpList) { throw 'the taskbar list was left behind' }
Write-Host 'WINDOWS_LAUNCH_VERIFIED: OK'
exit 0
