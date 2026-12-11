<#
.SYNOPSIS
  Installs (or upgrades) Slice Network Monitor on an Ubuntu or Debian server, from this PC, over SSH.

.DESCRIPTION
  Copies this deploy folder to the server and runs install.sh there with sudo, then removes the copy.
  Works while the GitHub repository is private: nothing is downloaded from GitHub except the image.

  You'll be asked for the SSH password (twice, unless you use an SSH key) and for the sudo password.

.EXAMPLE
  .\deploy\deploy.ps1 admin@192.168.1.50

.EXAMPLE
  .\deploy\deploy.ps1 admin@netmon01 -Port 8443 -Lan

.EXAMPLE
  .\deploy\deploy.ps1 admin@netmon01 -SshPort 2222 -IdentityFile ~\.ssh\netmon
#>
param(
  # The server, as user@host. The user needs sudo there.
  [Parameter(Mandatory = $true, Position = 0)] [string] $Server,
  # Port for the portal (default 8080).
  [int] $Port,
  # Use the server's own network, so the portal sees MAC addresses and vendors on its subnets.
  [switch] $Lan,
  # Install this version instead of the newest one.
  [string] $Version,
  # SSH port on the server, if it isn't 22.
  [int] $SshPort,
  # Private key to sign in with.
  [string] $IdentityFile,
  # Extra ssh -o options, such as "StrictHostKeyChecking=accept-new".
  [string[]] $SshOption
)

# No $ErrorActionPreference = 'Stop': in Windows PowerShell it turns anything ssh prints on stderr
# ("Connection to … closed.") into a failure when output is redirected. Problems are thrown below.

foreach ($tool in 'ssh', 'scp') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool wasn't found. Add the OpenSSH client: Settings > System > Optional features > OpenSSH Client."
  }
}
if ($Server -notmatch '^([A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+$') { throw "Give the server as user@host, like admin@192.168.1.50." }
if ($Version -and $Version -notmatch '^\d+\.\d+\.\d+$') { throw "-Version must look like 1.2.3." }
if ($Port -and ($Port -lt 1 -or $Port -gt 65535)) { throw "-Port must be from 1 to 65535." }

$installArgs = @()
if ($Port) { $installArgs += "--port $Port" }
if ($Lan) { $installArgs += '--lan' }
if ($Version) { $installArgs += "--version $Version" }

$common = @()
if ($IdentityFile) { $common += '-i', $IdentityFile }
foreach ($o in $SshOption) { $common += '-o', $o }
$sshArgs = $common
$scpArgs = $common
if ($SshPort) { $sshArgs += '-p', "$SshPort"; $scpArgs += '-P', "$SshPort" }

# A new folder in the user's home on the server, with a random name.
$dir = 'slice-nm-deploy-' + [guid]::NewGuid().ToString('N').Substring(0, 12)

Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  Write-Host "==> Copying the installer to $Server"
  & scp @scpArgs -q -r deploy "${Server}:$dir"
  if ($LASTEXITCODE -ne 0) { throw "Couldn't copy the installer to $Server (scp exit code $LASTEXITCODE)." }
}
finally {
  Pop-Location
}

Write-Host "==> Installing (sudo may ask for your password on the server)"
$remote = "sudo bash $dir/install.sh $($installArgs -join ' '); rc=`$?; rm -rf $dir; exit `$rc"
& ssh @sshArgs -t $Server $remote
exit $LASTEXITCODE
