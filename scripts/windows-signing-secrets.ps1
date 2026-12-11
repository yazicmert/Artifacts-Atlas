# Says whether Windows code signing is set up, from the names of the secrets the workflow
# passes in as environment variables; their values are never printed. Writes enabled=true or
# enabled=false to $GITHUB_OUTPUT. None set: signing is skipped with a notice (the owner has
# not set it up). Some set: stops with an error naming the missing ones, so a release meant
# to be signed is never published unsigned by mistake. See packaging/windows/README.md.
$ErrorActionPreference = 'Stop'
$Names = @(
  'WINDOWS_SIGNING_TENANT_ID',
  'WINDOWS_SIGNING_CLIENT_ID',
  'WINDOWS_SIGNING_CLIENT_SECRET',
  'WINDOWS_SIGNING_ENDPOINT',
  'WINDOWS_SIGNING_ACCOUNT',
  'WINDOWS_SIGNING_PROFILE'
)
$Missing = @($Names | Where-Object { -not [Environment]::GetEnvironmentVariable($_) })
foreach ($Name in $Names) {
  if ($Missing -contains $Name) { Write-Host "  missing: $Name" } else { Write-Host "  set:     $Name" }
}
function Set-Output([string]$Value) {
  # UTF-8 without a byte-order mark, under Windows PowerShell 5.1 too
  if ($env:GITHUB_OUTPUT) { [System.IO.File]::AppendAllText($env:GITHUB_OUTPUT, "enabled=$Value`n") }
}
if ($Missing.Count -eq $Names.Count) {
  Write-Host '::notice title=Windows signing skipped::No Windows signing secrets are set, so ArtifactAtlas.exe and the installer are not signed. See packaging/windows/README.md to set it up.'
  Set-Output 'false'
  exit 0
}
if ($Missing.Count -gt 0) {
  Write-Host "::error title=Windows signing half set up::These Windows signing secrets are missing: $($Missing -join ', '). Add them, or remove the others to build unsigned."
  exit 1
}
$Endpoint = $env:WINDOWS_SIGNING_ENDPOINT
if ($Endpoint -notmatch '^https://[a-z0-9]+\.codesigning\.azure\.net/?$') {
  Write-Host '::error title=Windows signing endpoint::WINDOWS_SIGNING_ENDPOINT must be the regional Artifact Signing endpoint, such as https://eus.codesigning.azure.net/'
  exit 1
}
Write-Host 'Windows signing is set up; ArtifactAtlas.exe and the installer will be signed.'
Set-Output 'true'
exit 0
