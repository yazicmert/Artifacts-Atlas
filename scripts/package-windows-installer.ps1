# ==============================================================================
# Artifact Atlas - Windows installer
# Produces:
#   dist\ArtifactAtlas-Windows-Setup.exe   a per-user installer (no administrator rights)
#   dist\SHA256SUMS-Windows.txt            SHA-256 of the ZIP and of the installer
#
# Built from the same app folder as the ZIP (dist\ArtifactAtlas, made by
# package-windows.ps1), with Inno Setup 6 (packaging\windows\ArtifactAtlas.iss). Inno Setup is
# used only here, at build time; GitHub's Windows runners have it installed. Elsewhere,
# install Inno Setup 6 or set ISCC to the path of its ISCC.exe.
# ==============================================================================
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'
$AppDir = Join-Path $Dist 'ArtifactAtlas'
$Iss = Join-Path $Root 'packaging\windows\ArtifactAtlas.iss'
$SetupPath = Join-Path $Dist 'ArtifactAtlas-Windows-Setup.exe'

Write-Host '==> [1/3] Checking the app folder the ZIP was made from'
foreach ($Required in 'ArtifactAtlas.exe', 'runtime\node.exe', 'app\src\cli.js', 'app\package.json', 'LICENSE.txt', 'README.txt') {
  if (-not (Test-Path (Join-Path $AppDir $Required))) { throw "Missing from $AppDir : $Required (run package-windows.ps1 first)" }
}
# The version comes from the packaged app, so the installer and the ZIP always agree
$AppVersion = (Get-Content (Join-Path $AppDir 'app\package.json') -Raw | ConvertFrom-Json).version
$NumericVersion = (($AppVersion -replace '[^0-9.].*$', '').Split('.') + @('0', '0', '0', '0'))[0..3] -join '.'
$Architectures = if ($env:TARGET_ARCH -eq 'arm64') { 'arm64' } else { 'x64compatible' }
Write-Host "  version $AppVersion ($NumericVersion), architectures $Architectures"

Write-Host '==> [2/3] Finding Inno Setup 6 (ISCC.exe)'
$Candidates = @()
if ($env:ISCC) { $Candidates += $env:ISCC }
$OnPath = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
if ($OnPath) { $Candidates += $OnPath.Source }
foreach ($Base in ${env:ProgramFiles(x86)}, $env:ProgramFiles, (Join-Path $env:LOCALAPPDATA 'Programs')) {
  if ($Base) { $Candidates += (Join-Path $Base 'Inno Setup 6\ISCC.exe') }
}
$Iscc = $Candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $Iscc) { throw 'Inno Setup 6 was not found. Install it (https://jrsoftware.org/isinfo.php) or set ISCC to the path of ISCC.exe.' }
Write-Host "  $Iscc"

Write-Host '==> [3/3] Building ArtifactAtlas-Windows-Setup.exe'
Remove-Item -LiteralPath $SetupPath -Force -ErrorAction SilentlyContinue
& $Iscc '/Qp' "/O$Dist" "/DAppVersion=$AppVersion" "/DNumericVersion=$NumericVersion" "/DAppFolder=$AppDir" "/DArchitectures=$Architectures" $Iss
if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed with exit code $LASTEXITCODE" }
if (-not (Test-Path -LiteralPath $SetupPath)) { throw "ISCC.exe did not write $SetupPath" }

& (Join-Path $PSScriptRoot 'windows-checksums.ps1') | Out-Null
Write-Host '==================================================================='
Write-Host '  Windows installer complete'
Write-Host '==================================================================='
Get-Item -LiteralPath $SetupPath | Format-Table Name, Length
Get-Content (Join-Path $Dist 'SHA256SUMS-Windows.txt')
