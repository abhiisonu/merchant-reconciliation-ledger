param(
  [string]$OutFile = ".\backups\reconcilex-$(Get-Date -Format 'yyyyMMdd-HHmmss').dump"
)
$ErrorActionPreference = 'Stop'
$destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
$partial = "$destination.$([guid]::NewGuid()).tmp"

# Stream bytes directly so Windows PowerShell cannot re-encode the archive.
$dump = New-Object System.Diagnostics.Process
$dump.StartInfo.FileName = 'docker'
$dump.StartInfo.WorkingDirectory = Split-Path $PSScriptRoot
$dump.StartInfo.Arguments = 'compose exec -T db pg_dump -U reconcilex -d reconcilex --format=custom'
$dump.StartInfo.UseShellExecute = $false
$dump.StartInfo.RedirectStandardOutput = $true
try {
  $stream = [IO.File]::Open($partial, 'CreateNew', 'Write')
  try {
    [void]$dump.Start()
    $dump.StandardOutput.BaseStream.CopyTo($stream)
    $dump.WaitForExit()
    if ($dump.ExitCode -ne 0 -or $stream.Length -eq 0) { throw 'pg_dump failed' }
  } finally {
    $stream.Dispose()
  }
  # Publish only complete backups and never overwrite a previous archive.
  [IO.File]::Move($partial, $destination)
  Write-Host "Backup written to $destination"
} finally {
  $dump.Dispose()
  [IO.File]::Delete($partial)
}
