# Restore trusted custom-format archives only. The target must be a new database.
param(
  [Parameter(Mandatory=$true)][string]$BackupFile,
  [Parameter(Mandatory=$true)][ValidatePattern('\A[a-z_][a-z0-9_]{0,62}\z')][string]$TargetDatabase
)
$ErrorActionPreference = 'Stop'
if ($TargetDatabase -in 'rupeetrace','postgres','template0','template1') {
  throw 'Choose a new database name for the restore.'
}
$source = (Resolve-Path -LiteralPath $BackupFile).ProviderPath
$stream = [IO.File]::OpenRead($source)
$restore = New-Object System.Diagnostics.Process
try {
  $header = New-Object byte[] 5
  if ($stream.Read($header, 0, 5) -ne 5 -or [Text.Encoding]::ASCII.GetString($header) -cne 'PGDMP') {
    throw 'Expected a PostgreSQL custom-format backup.'
  }
  $stream.Position = 0
  # createdb atomically refuses an existing name. Never drop or clean a database.
  Push-Location -LiteralPath (Split-Path $PSScriptRoot)
  try {
    docker compose exec -T db createdb -U rupeetrace --template=template0 $TargetDatabase
    if ($LASTEXITCODE -ne 0) { throw "Could not create $TargetDatabase. Restore cancelled." }
  } finally {
    Pop-Location
  }

  $restore.StartInfo.FileName = 'docker'
  $restore.StartInfo.WorkingDirectory = Split-Path $PSScriptRoot
  $restore.StartInfo.Arguments = "compose exec -T db pg_restore -U rupeetrace -d $TargetDatabase --single-transaction --exit-on-error"
  $restore.StartInfo.UseShellExecute = $false
  $restore.StartInfo.RedirectStandardInput = $true
  [void]$restore.Start()
  try {
    $stream.CopyTo($restore.StandardInput.BaseStream)
  } finally {
    $restore.StandardInput.Close()
    $restore.WaitForExit()
  }
  if ($restore.ExitCode -ne 0) { throw "Restore failed. Inspect the new database $TargetDatabase." }
  Write-Host "Restored $source into $TargetDatabase"
} finally {
  $restore.Dispose()
  $stream.Dispose()
}
