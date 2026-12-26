# End-to-end check of the in-place updater on Windows, with the freshly built package in
# dist\. Runs under Windows PowerShell 5.1, which is what users have. No network is used:
# the "download" is the local ZIP and the "running app" is a sleeping process. Verifies that
# the ZIP unpacks with the system tar.exe, that the staged package is checked, that the swap
# replaces only the app's own entries, that the swapped copy starts, and that a bad request
# changes nothing.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'
$Node = Join-Path $Dist 'ArtifactAtlas\runtime\node.exe'
$Version = (Get-Content (Join-Path $Dist 'ArtifactAtlas\app\package.json') -Raw | ConvertFrom-Json).version
# A folder name with Turkish letters and spaces, as under a user name such as "Muhammet Yildiz"
# with dotless i: built from character codes, since Windows PowerShell 5.1 reads this file as ANSI
$Turkish = 'G' + [char]0x00FC + 'ncelleme ' + [char]0x0131 + [char]0x015F + [char]0x011F + [char]0x00E7 + [char]0x00F6
$Work = Join-Path ([System.IO.Path]::GetTempPath()) ('Atlas ' + $Turkish + ' ' + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Work | Out-Null
Write-Host "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition)), version under test $Version"

try {
  Write-Host '==> [Update 1/5] Installing a copy to replace, with a file of the user beside it'
  $Install = Join-Path $Work 'Programs\ArtifactAtlas'
  New-Item -ItemType Directory -Force -Path (Split-Path $Install) | Out-Null
  Copy-Item -LiteralPath (Join-Path $Dist 'ArtifactAtlas') -Destination $Install -Recurse
  Set-Content -LiteralPath (Join-Path $Install 'app\OLD_COPY_MARKER') -Value 'old'
  Set-Content -LiteralPath (Join-Path $Install 'my-notes.txt') -Value 'not part of the app'
  $Staging = Join-Path $Work 'staging'
  New-Item -ItemType Directory -Force -Path $Staging | Out-Null
  Copy-Item -LiteralPath (Join-Path $Dist 'ArtifactAtlas-Windows.zip') -Destination $Staging

  # The "running app" is the installed copy's own runtime, so its files are in use, as in a real update
  $Fake = Start-Process -FilePath (Join-Path $Install 'runtime\node.exe') -ArgumentList '-e', '"setTimeout(() => {}, 300000)"' -PassThru -WindowStyle Hidden

  Write-Host '==> [Update 2/5] Unpacking with tar.exe, checking name and version, starting the helper'
  $Runner = Join-Path $Work 'run-update.mjs'
  $Src = ([System.Uri](Join-Path $Dist 'ArtifactAtlas\app\src\platform\self-update-windows.js')).AbsoluteUri
  @"
import { stageVerifiedWindowsPackage, launchWindowsSwap } from '$Src';
const [zip, staging, install, pid, version] = process.argv.slice(2);
let refused = false;
try { stageVerifiedWindowsPackage({ zipPath: zip, stagingDir: staging, expectedVersion: '99.0.0' }); }
catch (err) { refused = /UPDATE_VERSION_MISMATCH/.test(err.message); if (!refused) console.error(err.message); }
if (!refused) { console.error('a wrong version was not refused'); process.exit(1); }
const staged = stageVerifiedWindowsPackage({ zipPath: zip, stagingDir: staging, expectedVersion: version });
console.log('staged', staged);
await launchWindowsSwap({ installDir: install, stagedDir: staged, appPid: Number(pid), stagingDir: staging, relaunch: true });
"@ | Set-Content -LiteralPath $Runner -Encoding UTF8
  & $Node $Runner (Join-Path $Staging 'ArtifactAtlas-Windows.zip') $Staging $Install $Fake.Id $Version
  if ($LASTEXITCODE -ne 0) { throw "staging failed ($LASTEXITCODE)" }

  Write-Host '==> [Update 3/5] Waiting for the helper'
  $Log = Join-Path $Staging 'update.log'
  # The helper may be writing the log while it is read; a locked file counts as not yet and is
  # read again a moment later (Windows refuses the read while the writer holds it)
  function Read-UpdateLog {
    for ($try = 0; $try -lt 20; $try++) {
      if (-not (Test-Path -LiteralPath $Log)) { return $null }
      try {
        # Shared for writing: reading it must not stand in the helper's way
        $Stream = New-Object System.IO.FileStream($Log, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
        try { return (New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::UTF8)).ReadToEnd() } finally { $Stream.Dispose() }
      } catch { Start-Sleep -Milliseconds 100 }
    }
    return $null
  }
  $LogText = $null
  # By the clock and not by rounds, whose length differs from run to run. The helper waits half a
  # minute for the app, which here never quits by itself: about 35 seconds in all
  $Clock = [System.Diagnostics.Stopwatch]::StartNew()
  $InstalledAfter = $null
  while ($Clock.Elapsed.TotalSeconds -lt 180) {
    $LogText = Read-UpdateLog
    if ($LogText -and -not $InstalledAfter -and $LogText.Contains('installed')) { $InstalledAfter = [int]$Clock.Elapsed.TotalSeconds }
    if ($LogText -and $LogText.Contains('update finished')) { break }
    Start-Sleep -Milliseconds 100
  }
  Write-Host "  installed after $InstalledAfter s, helper done or given up after $([int]$Clock.Elapsed.TotalSeconds) s"
  # Read once more so the last lines the helper wrote are shown too
  Start-Sleep -Milliseconds 300
  $Final = Read-UpdateLog
  if ($Final) { $LogText = $Final }
  if ($LogText) { Write-Host $LogText } else { Write-Host 'no update.log was written' }
  $Output = Join-Path $Staging 'helper-output.txt'
  if (Test-Path $Output) { Write-Host '--- helper output ---'; Get-Content $Output }
  if (-not $LogText -or -not $LogText.Contains('update finished')) {
    # Which of its steps it stopped at, and whether it is still there
    Write-Host '--- staging folder ---'
    Get-ChildItem -LiteralPath $Staging -Force | ForEach-Object { Write-Host "  $($_.Name)" }
    Write-Host "--- helper still running: $([bool](Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('swap.ps1') }))"
  }
  if (-not $LogText -or -not $LogText.Contains('update finished with status 0')) { throw 'the helper did not finish with status 0' }
  if (Get-Process -Id $Fake.Id -ErrorAction SilentlyContinue) { throw 'the running app was not stopped' }
  if (Test-Path (Join-Path $Install 'app\OLD_COPY_MARKER')) { throw 'the old copy is still installed' }
  if (-not (Test-Path (Join-Path $Install 'my-notes.txt'))) { throw 'a file that is not part of the app was removed' }
  if (Test-Path (Join-Path $Staging 'previous')) { throw 'the previous copy was not cleaned up' }

  # The helper reopened the updated app, from the install folder
  $NewExe = Join-Path $Install 'ArtifactAtlas.exe'
  $Reopened = $null
  for ($i = 0; $i -lt 200 -and -not $Reopened; $i++) {
    $Reopened = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $NewExe } | Select-Object -First 1
    if (-not $Reopened) { Start-Sleep -Milliseconds 100 }
  }
  if (-not $Reopened) { throw 'the updated app was not reopened' }
  Write-Host "  reopened: $NewExe (pid $($Reopened.ProcessId))"
  Start-Sleep -Seconds 3
  # Close it again: the launcher, its backend and its window
  Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($Install)) -or ($_.CommandLine -and $_.CommandLine.Contains((Join-Path $env:LOCALAPPDATA 'ArtifactAtlas\window'))) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
  Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA 'ArtifactAtlas\window-url.txt') -Force -ErrorAction SilentlyContinue

  Write-Host '==> [Update 4/5] Starting the swapped copy (smoke test)'
  $Smoke = Start-Process -FilePath (Join-Path $Install 'ArtifactAtlas.exe') -ArgumentList '--smoke-test' -Wait -PassThru
  if ($Smoke.ExitCode -ne 0) { throw "the swapped copy did not start (exit code $($Smoke.ExitCode))" }

  Write-Host '==> [Update 5/5] A staged path outside the staging folder must change nothing'
  Set-Content -LiteralPath (Join-Path $Install 'app\NEW_COPY_MARKER') -Value 'new'
  $Script = Join-Path $Staging 'swap.ps1'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Script -InstallDir $Install -StagedDir (Join-Path $Work 'Elsewhere\ArtifactAtlas') -AppPid 999999 -Staging $Staging -Relaunch 0
  if ($LASTEXITCODE -ne 2) { throw "an unexpected staged path was accepted (exit code $LASTEXITCODE)" }
  if (-not (Test-Path (Join-Path $Install 'app\NEW_COPY_MARKER'))) { throw 'a refused request changed the install' }

  Write-Host 'WINDOWS_IN_PLACE_UPDATE_VERIFIED: OK'
}
finally {
  if ($Fake) { Stop-Process -Id $Fake.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
}
# The refusal check above leaves exit code 2 behind on purpose
exit 0
