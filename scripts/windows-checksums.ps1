# Writes dist\SHA256SUMS-Windows.txt: the SHA-256 of each Windows download that is in dist\
# (the ZIP and, once built, the installer). Run again after a file is signed, since signing
# changes its digest. Same line format as shasum, with Unix line endings, so the release can
# join it to the Mac list and check it with `shasum -a 256 -c`. Works under Windows
# PowerShell 5.1 and PowerShell 7.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'

$Lines = ''
foreach ($Name in 'ArtifactAtlas-Windows.zip', 'ArtifactAtlas-Windows-Setup.exe') {
  $File = Join-Path $Dist $Name
  if (Test-Path -LiteralPath $File) {
    $Hash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLower()
    $Lines += "$Hash  $Name`n"
  }
}
if (-not $Lines) { throw "No Windows download in $Dist" }
[System.IO.File]::WriteAllText((Join-Path $Dist 'SHA256SUMS-Windows.txt'), $Lines)
Get-Content (Join-Path $Dist 'SHA256SUMS-Windows.txt')
