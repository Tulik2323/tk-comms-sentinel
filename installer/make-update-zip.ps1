<#
.SYNOPSIS
  Zip one version folder into the package the in-app updater downloads.

.DESCRIPTION
  VersionDir is package\versions\<version>\ (backend with production
  node_modules + frontend\dist). The archive holds versions\<version>\...,
  which is the layout installer\scripts\update.ps1 expects after extraction.
  An existing OutFile is overwritten. ASCII-only for PS 5.1.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [string] $VersionDir,
  [Parameter(Mandatory = $true)] [string] $OutFile
)

$ErrorActionPreference = 'Stop'

$root    = (Resolve-Path -LiteralPath $VersionDir).Path.TrimEnd('\')
$version = Split-Path -Leaf $root
foreach ($required in @('backend\server.js', 'frontend\dist\index.html')) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $required))) {
    throw "$root does not look like a version folder ($required missing)"
  }
}
# .NET resolves relative paths against the process directory, not the PowerShell location.
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$stream = [System.IO.File]::Open($out, [System.IO.FileMode]::Create)
try {
  $zip = New-Object System.IO.Compression.ZipArchive($stream, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($file in Get-ChildItem -LiteralPath $root -Recurse -File -Force) {
      $relative = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
      [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip, $file.FullName, "versions/$version/$relative",
        [System.IO.Compression.CompressionLevel]::Optimal)
    }
  } finally {
    $zip.Dispose()
  }
} finally {
  $stream.Dispose()
}

$sizeMB = [math]::Round((Get-Item -LiteralPath $out).Length / 1MB, 1)
Write-Host "Update package ready: $out  ($sizeMB MB)"
