<#
  Builds the Windows release files from a finished `npm run build` (output: "standalone"):

    network-monitor-windows-x64-<version>.zip   the portal, ready to run: node.exe, server.js and its
                                                node_modules, .next/static, public, https.mjs,
                                                capture.mjs, self-signed.mjs, winsw.exe (the service
                                                wrapper) and deploy\ (scripts and README)
    install.ps1, network-monitor.ps1            the installer and updater, also on their own
    SHA256SUMS-windows.txt                      SHA-256 of the three above; the installer and the
                                                updater check downloads against it

  node.exe is the Node.js this runs with (actions/setup-node), so the build and the runtime match.

  Usage: .github/scripts/package-windows.ps1 -Version 1.2.3 [-Out dist]
#>
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  [string]$Out = "dist"
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# WinSW runs node.exe as a Windows service. Pinned to a release and its SHA-256.
$WinswUrl = "https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe"
$WinswSha256 = "05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da"

$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$standalone = Join-Path $root ".next\standalone"
if (-not (Test-Path (Join-Path $standalone "server.js"))) { throw "no .next\standalone\server.js: run npm run build first" }

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$stage = Join-Path $Out "stage"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

Copy-Item -Path (Join-Path $standalone "*") -Destination $stage -Recurse -Force
# Hidden folders (.next) aren't matched by "*" in Windows PowerShell; copy it explicitly.
if (Test-Path (Join-Path $standalone ".next")) { Copy-Item -Path (Join-Path $standalone ".next") -Destination $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stage ".next") | Out-Null
Copy-Item -Path (Join-Path $root ".next\static") -Destination (Join-Path $stage ".next\static") -Recurse -Force
Copy-Item -Path (Join-Path $root "public") -Destination (Join-Path $stage "public") -Recurse -Force
foreach ($f in @("https.mjs", "capture.mjs", "self-signed.mjs")) { Copy-Item (Join-Path $root "server\$f") (Join-Path $stage $f) }
Copy-Item (Get-Command node).Source (Join-Path $stage "node.exe")

$winsw = Join-Path $stage "winsw.exe"
Invoke-WebRequest -Uri $WinswUrl -OutFile $winsw -UseBasicParsing
$hash = (Get-FileHash $winsw -Algorithm SHA256).Hash.ToLower()
if ($hash -ne $WinswSha256) { throw "WinSW's SHA-256 is $hash, expected $WinswSha256" }

$deploy = Join-Path $stage "deploy"
New-Item -ItemType Directory -Path $deploy | Out-Null
Copy-Item (Join-Path $root "deploy\windows\install.ps1") $deploy
Copy-Item (Join-Path $root "deploy\windows\network-monitor.ps1") $deploy
Copy-Item (Join-Path $root "deploy\README.md") $deploy

# Quick check that it runs: the bundled node.exe and the certificate maker.
& (Join-Path $stage "node.exe") --input-type=module -e "import { makeSelfSignedPem } from 'file:///$($stage -replace '\\', '/')/self-signed.mjs'; makeSelfSignedPem(['localhost']); console.log('package check ok')"
if ($LASTEXITCODE -ne 0) { throw "the packaged node.exe couldn't run self-signed.mjs" }

$zipName = "network-monitor-windows-x64-$Version.zip"
$zip = Join-Path $Out $zipName
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $false)
Remove-Item $stage -Recurse -Force

Copy-Item (Join-Path $root "deploy\windows\install.ps1") (Join-Path $Out "install.ps1")
Copy-Item (Join-Path $root "deploy\windows\network-monitor.ps1") (Join-Path $Out "network-monitor.ps1")
$sums = foreach ($n in @($zipName, "install.ps1", "network-monitor.ps1")) { "{0}  {1}" -f (Get-FileHash (Join-Path $Out $n) -Algorithm SHA256).Hash.ToLower(), $n }
[IO.File]::WriteAllText((Join-Path $Out "SHA256SUMS-windows.txt"), (($sums -join "`n") + "`n"))
Get-ChildItem $Out | ForEach-Object { Write-Host ("{0,12:N0}  {1}" -f $_.Length, $_.Name) }
