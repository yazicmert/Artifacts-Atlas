# End-to-end check of the Windows installer, with the freshly built dist\ArtifactAtlas-Windows-Setup.exe.
# Runs under Windows PowerShell 5.1, which is what users have. No network is used. Installs
# silently (no administrator rights) into a temporary folder with spaces and Turkish letters,
# checks the files, the Start Menu shortcut (read with the app's own shortcut reader) and the
# uninstall entry under HKCU, starts the installed copy in smoke-test mode, updates it in
# place with the in-app updater's helper (which must keep the uninstaller and set the listed
# version), then uninstalls silently and checks that the app, its shortcut and its entry are
# gone while the user's data folder is left alone.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'
$Setup = Join-Path $Dist 'ArtifactAtlas-Windows-Setup.exe'
$Node = Join-Path $Dist 'ArtifactAtlas\runtime\node.exe'
$Version = (Get-Content (Join-Path $Dist 'ArtifactAtlas\app\package.json') -Raw | ConvertFrom-Json).version
$Src = ([System.Uri](Join-Path $Dist 'ArtifactAtlas\app\src')).AbsoluteUri
$Key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{F2973FD4-72F3-4DB3-8417-C147B86E457A}_is1'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Artifact Atlas.lnk'
$DataDir = Join-Path $env:LOCALAPPDATA 'ArtifactAtlas'
$KeepMarker = Join-Path $DataDir ('installer-test-keep-' + [System.Guid]::NewGuid().ToString('N') + '.txt')
# Built from character codes, since Windows PowerShell 5.1 reads this file as ANSI
$Turkish = 'Kurulum ' + [char]0x0131 + [char]0x015F + [char]0x011F + [char]0x00FC + [char]0x00E7 + [char]0x00F6
# Under the profile's own AppData\Local, not %TEMP%, which a runner gives as a short (8.3) path
$Work = Join-Path $env:LOCALAPPDATA ('Atlas ' + $Turkish + ' ' + [System.Guid]::NewGuid().ToString('N'))
$Install = Join-Path $Work 'Programs\ArtifactAtlas'
New-Item -ItemType Directory -Force -Path $Work | Out-Null
Write-Host "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition)), version under test $Version"

# A log the update helper may be writing: a locked file reads as not yet (Windows refuses the
# read while the writer holds it), so a wait never fails on that alone
function Read-LogText([string]$Path) {
  for ($try = 0; $try -lt 20; $try++) {
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    try {
      # Shared for writing: reading it must not stand in the helper's way
      $Stream = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
      try { return (New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::UTF8)).ReadToEnd() } finally { $Stream.Dispose() }
    } catch { Start-Sleep -Milliseconds 100 }
  }
  return ''
}

function Wait-Until([scriptblock]$Condition, [int]$Seconds) {
  # By the clock and not by rounds, whose length differs from run to run
  $Clock = [System.Diagnostics.Stopwatch]::StartNew()
  while ($Clock.Elapsed.TotalSeconds -lt $Seconds) { if (& $Condition) { return $true }; Start-Sleep -Milliseconds 100 }
  return [bool](& $Condition)
}

try {
  Write-Host '==> [Installer 1/6] The installer matches its SHA-256'
  $Line = Get-Content (Join-Path $Dist 'SHA256SUMS-Windows.txt') | Where-Object { $_ -match '  ArtifactAtlas-Windows-Setup\.exe$' } | Select-Object -First 1
  if (-not $Line) { throw 'SHA256SUMS-Windows.txt does not list ArtifactAtlas-Windows-Setup.exe' }
  $Actual = (Get-FileHash -LiteralPath $Setup -Algorithm SHA256).Hash.ToLower()
  if ($Line.Split(' ')[0] -ne $Actual) { throw "SHA-256 mismatch: listed $($Line.Split(' ')[0]), actual $Actual" }
  if ($env:EXPECT_WINDOWS_SIGNATURE -eq 'true') {
    $Signature = Get-AuthenticodeSignature -LiteralPath $Setup
    if ($Signature.Status -ne 'Valid') { throw "the installer is not validly signed ($($Signature.Status))" }
    Write-Host "  signed by: $($Signature.SignerCertificate.Subject)"
  }
  if (Test-Path -LiteralPath $Key) { throw 'an Artifact Atlas install is already registered on this machine; the check needs a clean profile' }
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  Set-Content -LiteralPath $KeepMarker -Value 'user data'

  Write-Host '==> [Installer 2/6] Installing silently, per user'
  $InstallLog = Join-Path $Work 'install.log'
  $Run = Start-Process -FilePath $Setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/DIR="' + $Install + '"'), ('/LOG="' + $InstallLog + '"') -Wait -PassThru
  if ($Run.ExitCode -ne 0) { if (Test-Path $InstallLog) { Get-Content $InstallLog | Select-Object -Last 30 }; throw "the installer failed (exit code $($Run.ExitCode))" }

  Write-Host '==> [Installer 3/6] Files, shortcut and uninstall entry'
  foreach ($Required in 'ArtifactAtlas.exe', 'runtime\node.exe', 'app\src\cli.js', 'app\package.json', 'LICENSE.txt', 'README.txt', 'unins000.exe') {
    if (-not (Test-Path -LiteralPath (Join-Path $Install $Required))) { throw "not installed: $Required" }
  }
  $Installed = (Get-Content -LiteralPath (Join-Path $Install 'app\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  if ($Installed -ne $Version) { throw "installed version $Installed, expected $Version" }
  if ($env:EXPECT_WINDOWS_SIGNATURE -eq 'true') {
    $Signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $Install 'ArtifactAtlas.exe')
    if ($Signature.Status -ne 'Valid') { throw "the installed ArtifactAtlas.exe is not validly signed ($($Signature.Status))" }
  }
  if (-not (Test-Path -LiteralPath $Key)) { throw 'no uninstall entry under HKCU' }
  $Entry = Get-ItemProperty -LiteralPath $Key
  Write-Host "  entry: $($Entry.DisplayName) $($Entry.DisplayVersion) at $($Entry.InstallLocation)"
  if ($Entry.DisplayVersion -ne $Version) { throw "listed version $($Entry.DisplayVersion), expected $Version" }
  if ([System.IO.Path]::GetFullPath([string]$Entry.InstallLocation).TrimEnd('\') -ne [System.IO.Path]::GetFullPath($Install)) { throw "listed folder $($Entry.InstallLocation), expected $Install" }
  if (-not ([string]$Entry.UninstallString).Contains((Join-Path $Install 'unins000.exe'))) { throw "unexpected uninstaller: $($Entry.UninstallString)" }
  if (-not (Test-Path -LiteralPath $Shortcut)) { throw "no Start Menu shortcut at $Shortcut" }
  # The shortcut is read with the app's own reader, as its application list does
  $Reader = Join-Path $Work 'read-shortcut.mjs'
  @"
import fs from 'node:fs';
import { parseWindowsShortcutTarget } from '$Src/discovery/windows-apps.js';
console.log(parseWindowsShortcutTarget(fs.readFileSync(process.argv[2])) || '');
"@ | Set-Content -LiteralPath $Reader -Encoding UTF8
  $Target = (& $Node $Reader $Shortcut | Out-String).Trim()
  Write-Host "  shortcut: $Shortcut -> $Target"
  if ($Target -ine (Join-Path $Install 'ArtifactAtlas.exe')) { throw "the shortcut points at $Target" }

  Write-Host '==> [Installer 4/6] Starting the installed copy (smoke test)'
  $Smoke = Start-Process -FilePath (Join-Path $Install 'ArtifactAtlas.exe') -ArgumentList '--smoke-test' -Wait -PassThru
  if ($Smoke.ExitCode -ne 0) { throw "the installed copy did not start (exit code $($Smoke.ExitCode))" }

  Write-Host '==> [Installer 5/6] The in-app update replaces the installed copy in place'
  # Stale listed version and a file only the old copy had, to see the helper's work
  Set-ItemProperty -LiteralPath $Key -Name 'DisplayVersion' -Value '0.0.1'
  Set-Content -LiteralPath (Join-Path $Install 'app\OLD_COPY_MARKER') -Value 'old'
  $Staging = Join-Path $Work 'staging'
  New-Item -ItemType Directory -Force -Path $Staging | Out-Null
  Copy-Item -LiteralPath (Join-Path $Dist 'ArtifactAtlas-Windows.zip') -Destination $Staging
  $Fake = Start-Process -FilePath (Join-Path $Install 'runtime\node.exe') -ArgumentList '-e', '"setTimeout(() => {}, 300000)"' -PassThru -WindowStyle Hidden
  $Runner = Join-Path $Work 'run-update.mjs'
  @"
import { resolveWindowsInstallTarget, stageVerifiedWindowsPackage, launchWindowsSwap } from '$Src/platform/self-update-windows.js';
const [zip, staging, install, pid, version] = process.argv.slice(2);
const target = resolveWindowsInstallTarget({ installDir: install });
if (!target.ok || target.relocates || target.targetPath !== install) { console.error('the installed copy is not updated in place', JSON.stringify(target)); process.exit(1); }
const staged = stageVerifiedWindowsPackage({ zipPath: zip, stagingDir: staging, expectedVersion: version });
await launchWindowsSwap({ installDir: target.targetPath, stagedDir: staged, appPid: Number(pid), stagingDir: staging, relaunch: false });
"@ | Set-Content -LiteralPath $Runner -Encoding UTF8
  & $Node $Runner (Join-Path $Staging 'ArtifactAtlas-Windows.zip') $Staging $Install $Fake.Id $Version
  if ($LASTEXITCODE -ne 0) { throw "staging failed ($LASTEXITCODE)" }
  $Log = Join-Path $Staging 'update.log'
  $Done = Wait-Until { (Read-LogText $Log).Contains('update finished') } 180
  Start-Sleep -Milliseconds 300
  $LogText = Read-LogText $Log
  if ($LogText) { Write-Host $LogText }
  if (-not $Done) {
    # Where it stopped: whether the helper still runs, what it printed, and what stands where
    Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | ForEach-Object { Write-Host "  running: $($_.ProcessId) $($_.CommandLine)" }
    foreach ($Place in $Staging, (Join-Path $Staging 'previous'), $Install) { Write-Host "  in ${Place}: $((Get-ChildItem -LiteralPath $Place -Force -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name) -join ', ')" }
    Write-Host (Read-LogText (Join-Path $Staging 'helper-output.txt'))
  }
  if (-not $Done -or -not $LogText.Contains('update finished with status 0')) { throw 'the update helper did not finish with status 0' }
  if (Test-Path -LiteralPath (Join-Path $Install 'app\OLD_COPY_MARKER')) { throw 'the old copy is still installed' }
  if (-not (Test-Path -LiteralPath (Join-Path $Install 'unins000.exe'))) { throw 'the update removed the uninstaller' }
  $Listed = (Get-ItemProperty -LiteralPath $Key).DisplayVersion
  if ($Listed -ne $Version) { throw "after the update the listed version is $Listed, expected $Version" }
  # A file a newer version adds is not in the uninstall log; uninstalling must still remove it
  Set-Content -LiteralPath (Join-Path $Install 'app\src\ADDED_BY_UPDATE.js') -Value '// new'

  Write-Host '==> [Installer 6/6] Uninstalling silently'
  $Uninstall = Start-Process -FilePath (Join-Path $Install 'unins000.exe') -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait -PassThru
  if ($Uninstall.ExitCode -ne 0) { throw "the uninstaller failed (exit code $($Uninstall.ExitCode))" }
  # The uninstaller finishes from a copy of itself in the temp folder
  $Gone = Wait-Until { -not (Test-Path -LiteralPath $Key) -and -not (Test-Path -LiteralPath $Install) } 60
  if (Test-Path -LiteralPath $Install) { Get-ChildItem -LiteralPath $Install -Recurse -Force | Select-Object -First 20 | ForEach-Object { Write-Host "  left: $($_.FullName)" } }
  if (-not $Gone) { throw 'the app folder or its uninstall entry is still there' }
  if (Test-Path -LiteralPath $Shortcut) { throw 'the Start Menu shortcut is still there' }
  if (-not (Test-Path -LiteralPath $KeepMarker)) { throw "uninstalling removed the user's data folder" }
  Write-Host 'WINDOWS_INSTALLER_VERIFIED: OK'
}
finally {
  if ($Fake) { Stop-Process -Id $Fake.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $KeepMarker -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
