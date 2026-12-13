<#
  Installs (or upgrades) Slice Network Monitor on Windows Server 2016 or later, or Windows 10/11,
  as Windows services. In PowerShell run as administrator:

      irm https://github.com/NickOCorley/network-monitor/releases/latest/download/install.ps1 -OutFile $env:TEMP\nm-install.ps1
      powershell -ExecutionPolicy Bypass -File $env:TEMP\nm-install.ps1

  or from the repository: powershell -ExecutionPolicy Bypass -File .\deploy\windows\install.ps1
  (see deploy/README.md).

  What it does:
    - puts the program in C:\Program Files\NetworkMonitor and the data in C:\ProgramData\NetworkMonitor;
    - on a new install, generates this server's secrets as files in secrets\, which only
      administrators, SYSTEM and the portal's own service account can read;
    - downloads PostgreSQL 17 (EnterpriseDB's Windows binaries) and runs it as the NetworkMonitorDB
      service, listening on 127.0.0.1 only;
    - downloads the newest release's Windows build, checks its SHA-256, and runs it as the
      NetworkMonitor and NetworkMonitorCapture services;
    - opens the portal's port and UDP 514 and 162 (syslog, SNMP traps) in Windows Firewall;
    - sets up the updater (a scheduled task) and the network-monitor command;
    - prints the address and the one-time setup code for creating the admin account.

  There's nothing to edit. Change the port later with `network-monitor config`; everything else is
  on the portal's Settings page. Running it again upgrades the scripts and keeps the secrets, the
  data, the settings and the version.

  Packet capture needs Wireshark (with Npcap) on the server; everything else works without it.
#>
[CmdletBinding()]
param(
  # Install this version (default: the newest release with a Windows build).
  [ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  # Port for the portal (default 8080).
  [ValidateRange(1, 65535)][int]$Port,
  # GitHub repository the releases come from.
  [ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')][string]$Repo,
  # For a private repository: a token that can read its releases (fine-grained, Contents: read-only).
  # Asked for when needed if you leave it out.
  [Security.SecureString]$GitHubToken,
  # Port for PostgreSQL on 127.0.0.1 (new installs only; default 5432).
  [ValidateRange(1, 65535)][int]$DbPort = 5432,
  # Install from this zip (network-monitor-windows-x64-<version>.zip) instead of downloading it.
  [string]$ZipPath,
  # Use this PostgreSQL binaries zip instead of downloading it.
  [string]$PostgresZip,
  [string]$PostgresVersion = "17.12"
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Step([string]$m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Die([string]$m) { Write-Host "Error: $m" -ForegroundColor Red; exit 1 }

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Die "run it in PowerShell as administrator" }
if (-not [Environment]::Is64BitOperatingSystem) { Die "Slice Network Monitor needs 64-bit Windows" }
if ($PSVersionTable.PSVersion.Major -lt 5) { Die "this needs Windows PowerShell 5.1 or later" }

if ($GitHubToken) { $env:NM_GITHUB_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($GitHubToken)) }
$repoName = if ($Repo) { $Repo } else { "NickOCorley/network-monitor" }
if ($ZipPath) {
  $ZipPath = (Resolve-Path -LiteralPath $ZipPath).Path
  if (-not $Version -and (Split-Path $ZipPath -Leaf) -match '^network-monitor-windows-x64-(\d+\.\d+\.\d+)\.zip$') { $Version = $Matches[1] }
  if (-not $Version) { Die "with -ZipPath, give -Version too" }
}

# ------------------------------------------------------------------ the updater script

# network-monitor.ps1 holds everything this installer shares with the updater. Next to this file
# when it's run from the repository; otherwise it's downloaded from the release.
$tool = Join-Path $PSScriptRoot "network-monitor.ps1"
$tempTool = $null
if (-not (Test-Path -LiteralPath $tool)) {
  Step "Downloading the installer's tools from github.com/$repoName"
  $headers = @{ "User-Agent" = "network-monitor-installer"; "Accept" = "application/vnd.github+json" }
  $askedForToken = $false
  while ($true) {
    if ($env:NM_GITHUB_TOKEN) { $headers["Authorization"] = "Bearer $($env:NM_GITHUB_TOKEN.Trim())" }
    try {
      $releases = @(Invoke-RestMethod -Uri "https://api.github.com/repos/$repoName/releases?per_page=50" -Headers $headers -UseBasicParsing -TimeoutSec 30)
      break
    } catch {
      $status = 0
      if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
      if ($status -eq 404 -and -not $askedForToken -and [Environment]::UserInteractive) {
        Write-Host "github.com/$repoName couldn't be read without signing in, so it's probably private."
        Write-Host "Enter a GitHub token that can read it (fine-grained, this repository only, Contents: read-only)."
        $sec = Read-Host "Token (not shown)" -AsSecureString
        $env:NM_GITHUB_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
        $askedForToken = $true
        continue
      }
      Die "couldn't read the releases of github.com/${repoName}: $($_.Exception.Message)"
    }
  }
  $pick = $null
  foreach ($r in $releases) {
    $v = ([string]$r.tag_name) -replace '^v', ''
    if ($r.draft -or $r.prerelease -or $v -notmatch '^\d+\.\d+\.\d+$') { continue }
    if ($Version -and $v -ne $Version) { continue }
    if (@($r.assets | Where-Object { $_.name -eq "network-monitor.ps1" }).Count -eq 0) { continue }
    if (-not $pick -or [version]$v -gt [version](([string]$pick.tag_name) -replace '^v', '')) { $pick = $r }
  }
  if (-not $pick) { Die "no release of github.com/$repoName has a Windows build$(if ($Version) { " for version $Version" })" }
  $get = {
    param($name, $to)
    $asset = @($pick.assets | Where-Object { $_.name -eq $name })[0]
    if (-not $asset) { Die "release $($pick.tag_name) has no $name" }
    $h = $headers.Clone(); $h["Accept"] = "application/octet-stream"
    Invoke-WebRequest -Uri $asset.url -Headers $h -OutFile $to -UseBasicParsing -TimeoutSec 120
  }
  $dir = Join-Path ([IO.Path]::GetTempPath()) ("nm-install-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $dir | Out-Null
  $tempTool = $dir
  & $get "SHA256SUMS-windows.txt" (Join-Path $dir "sums.txt")
  & $get "network-monitor.ps1" (Join-Path $dir "network-monitor.ps1")
  $want = (Get-Content -LiteralPath (Join-Path $dir "sums.txt") | Where-Object { $_ -match '^([0-9a-fA-F]{64})\s+\*?network-monitor\.ps1\s*$' } | ForEach-Object { $Matches[1].ToLower() } | Select-Object -First 1)
  $have = (Get-FileHash -LiteralPath (Join-Path $dir "network-monitor.ps1") -Algorithm SHA256).Hash.ToLower()
  if (-not $want -or $want -ne $have) { Die "network-monitor.ps1 from the release doesn't match its published checksum" }
  $tool = Join-Path $dir "network-monitor.ps1"
}

. $tool  # the functions and paths (InstallDir, DataDir, ...) the updater uses

try {

# ------------------------------------------------------------------------ folders

Step "Installing to $InstallDir (data in $DataDir)"
New-Item -ItemType Directory -Force -Path $InstallDir, $Bin, $Versions, $DataDir, $Secrets, $State, $Requests, (Join-Path $State "app"), $Backups, $Logs, $Captures, $Downloads, (Join-Path $DataDir "tmp") | Out-Null

# Runs a native tool without PowerShell 5.1 turning its stderr into a terminating error.
function Native([scriptblock]$Block) { $ErrorActionPreference = "Continue"; & $Block }

function Icacls([string]$Path, [string[]]$Arguments) {
  $ErrorActionPreference = "Continue"
  $out = & icacls.exe $Path @Arguments /Q 2>&1
  if ($LASTEXITCODE -ne 0) { throw "icacls $Path $($Arguments -join ' '): $out" }
}
# Only SYSTEM and administrators, to start with; the service accounts get what they need below,
# once the services (and so their accounts) exist.
Icacls $DataDir @("/inheritance:r", "/grant:r", "${SidSystem}:(OI)(CI)F", "${SidAdmins}:(OI)(CI)F")

# ---------------------------------------------------------------------- settings

$newInstall = -not (Test-Path -LiteralPath $ConfigFile)
if ($newInstall) {
  if (-not $Version) {
    Write-Atomic $ConfigFile (To-Json ([ordered]@{ repo = $repoName; version = "0.0.0" }))
    $Version = Latest-Version
    if (-not $Version) { Remove-Item -LiteralPath $ConfigFile -Force; Die "no release of github.com/$repoName has a Windows build yet" }
  }
  Write-Atomic $ConfigFile (To-Json ([ordered]@{ repo = $repoName; version = $Version; port = $(if ($Port) { $Port } else { 8080 }); https = $true; dbPort = $DbPort }))
} else {
  Step "Keeping this server's settings and version ($ConfigFile)"
  if ($Port) { Set-Cfg "port" $Port }
  if ($Repo) { Set-Cfg "repo" $Repo }
}

# ----------------------------------------------------------------------- secrets

# Each secret is made once, here, and never leaves this server.
if (-not (Test-Path -LiteralPath (Join-Path $Secrets "postgres_password")) -and (Test-Path -LiteralPath (Join-Path $PgData "PG_VERSION"))) {
  Die "a database from an earlier install is still here ($PgData), but its password file isn't. Put $Secrets back from a backup, or remove the old database folder."
}
$made = @()
foreach ($s in @(@{ n = "postgres_password"; b = 32 }, @{ n = "session_secret"; b = 48 })) {
  $f = Join-Path $Secrets $s.n
  if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).Length -gt 0) { continue }
  $bytes = New-Object byte[] $s.b
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  [IO.File]::WriteAllText($f, (($bytes | ForEach-Object { $_.ToString("x2") }) -join ""), $Utf8)
  $made += $s.n
}
if ($made.Count) { Step "Generated new secrets for this server: $($made -join ', ')" }
if ($env:NM_GITHUB_TOKEN) {
  # Only for the updater (SYSTEM): the portal can't read it.
  $tf = Join-Path $Secrets "github_token"
  [IO.File]::WriteAllText($tf, $env:NM_GITHUB_TOKEN.Trim(), $Utf8)
  Icacls $tf @("/inheritance:r", "/grant:r", "${SidSystem}:F", "${SidAdmins}:F")
}

# --------------------------------------------------------------------- PostgreSQL

function Test-PgRuns {
  $ErrorActionPreference = "Continue"
  try { $null = & (Join-Path $PgBin "postgres.exe") --version 2>&1; return $LASTEXITCODE -eq 0 } catch { return $false }
}

if (-not (Test-Path -LiteralPath (Join-Path $PgBin "postgres.exe"))) {
  $pgZip = $PostgresZip
  if (-not $pgZip) {
    $pgZip = Join-Path $Downloads "postgresql-$PostgresVersion-windows-x64-binaries.zip"
    Step "Downloading PostgreSQL $PostgresVersion (about 370 MB)"
    Invoke-WebRequest -Uri "https://get.enterprisedb.com/postgresql/postgresql-$PostgresVersion-1-windows-x64-binaries.zip" -OutFile $pgZip -UseBasicParsing -TimeoutSec 1800
  }
  Step "Unpacking PostgreSQL"
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($pgZip)
  try {
    # Only the server and its tools: not pgAdmin, StackBuilder, the docs or the debug symbols.
    foreach ($e in $zip.Entries) {
      if ($e.FullName -notmatch '^pgsql/(bin|lib|share)/' -or $e.FullName.EndsWith("/")) { continue }
      $to = Join-Path $InstallDir ($e.FullName -replace '/', '\')
      New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null
      [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $to, $true)
    }
  } finally { $zip.Dispose() }
  if (-not $PostgresZip) { Remove-Item -LiteralPath $pgZip -Force }
}
if (-not (Test-PgRuns)) {
  # PostgreSQL needs the Visual C++ runtime, which a fresh Windows Server may not have.
  Step "Installing the Microsoft Visual C++ runtime (PostgreSQL needs it)"
  $vc = Join-Path $Downloads "vc_redist.x64.exe"
  Invoke-WebRequest -Uri "https://aka.ms/vs/17/release/vc_redist.x64.exe" -OutFile $vc -UseBasicParsing -TimeoutSec 600
  $sig = Get-AuthenticodeSignature -LiteralPath $vc
  if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "O=Microsoft Corporation") { Die "the Visual C++ runtime download isn't signed by Microsoft" }
  Start-Process -FilePath $vc -ArgumentList "/install", "/quiet", "/norestart" -Wait
  Remove-Item -LiteralPath $vc -Force
  if (-not (Test-PgRuns)) { Die "PostgreSQL ($PgBin\postgres.exe) doesn't run on this server" }
}

if (-not (Test-Path -LiteralPath (Join-Path $PgData "PG_VERSION"))) {
  Step "Creating the database"
  New-Item -ItemType Directory -Force -Path $PgData | Out-Null
  # initdb drops administrator rights before it runs (PostgreSQL refuses to run as an administrator),
  # so it needs this account's own access to the folder, and the password in a file it can read.
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  Icacls $PgData @("/grant", "*${me}:(OI)(CI)F", "${SidNetworkService}:(OI)(CI)F")
  $pw = Join-Path ([IO.Path]::GetTempPath()) ("nm-pw-" + [Guid]::NewGuid().ToString("N"))
  [IO.File]::WriteAllText($pw, ([IO.File]::ReadAllText((Join-Path $Secrets "postgres_password"))).Trim(), $Utf8)
  try {
    $ErrorActionPreference = "Continue"
    & (Join-Path $PgBin "initdb.exe") -D $PgData -U netmon "--pwfile=$pw" -E UTF8 --no-locale -A scram-sha-256 2>&1 | ForEach-Object { "  $_" } | Write-Host
    $code = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
  } finally { Remove-Item -LiteralPath $pw -Force -ErrorAction SilentlyContinue }
  if ($code -ne 0) { Die "initdb failed (above)" }
  Icacls $PgData @("/remove:g", "*$me", "/T")
  # Only this server can connect.
  Add-Content -LiteralPath (Join-Path $PgData "postgresql.conf") -Encoding ASCII -Value "`r`n# Slice Network Monitor`r`nlisten_addresses = '127.0.0.1'`r`nport = $(DbPort)`r`n"
}
Icacls $PgData @("/grant", "${SidNetworkService}:(OI)(CI)F")
if (-not (Service-Exists $DbService)) {
  Native { & (Join-Path $PgBin "pg_ctl.exe") register -N $DbService -U "NT AUTHORITY\NetworkService" -D $PgData -S auto -w 2>&1 | Out-Null }
  if ($LASTEXITCODE -ne 0) { Die "couldn't register the $DbService service" }
  Native { & sc.exe description $DbService "PostgreSQL database of Slice Network Monitor (127.0.0.1:$(DbPort) only)." | Out-Null }
}
Start-Service -Name $DbService
$ready = $false
for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
  Native { & (Join-Path $PgBin "pg_isready.exe") -h 127.0.0.1 -p (DbPort) -q 2>&1 | Out-Null }
  if ($LASTEXITCODE -eq 0) { $ready = $true } else { Start-Sleep -Seconds 1 }
}
if (-not $ready) { Die "PostgreSQL didn't start. See Event Viewer > Windows Logs > Application (source PostgreSQL)" }
$exists = With-PgPassword { & (Join-Path $PgBin "psql.exe") -h 127.0.0.1 -p (DbPort) -U netmon -d postgres -tAc "select 1 from pg_database where datname = 'netmon'" }
if ("$exists".Trim() -ne "1") {
  With-PgPassword { & (Join-Path $PgBin "createdb.exe") -h 127.0.0.1 -p (DbPort) -U netmon netmon }
  if ($LASTEXITCODE -ne 0) { Die "couldn't create the netmon database" }
}

# ------------------------------------------------------------------- the program

$ver = Installed-Version
Step "Getting Slice Network Monitor $ver"
try { $appDir = Ensure-AppVersion $ver $(if ($ZipPath -and $Version -eq $ver) { $ZipPath } else { "" }) } catch { if ($newInstall) { Remove-Item -LiteralPath $ConfigFile -Force }; throw }

# Stop what's running before replacing the service wrappers and scripts it uses.
Stop-AppServices
Copy-Item -LiteralPath (Join-Path $appDir "winsw.exe") -Destination (Join-Path $Bin "$WebService.exe") -Force
Copy-Item -LiteralPath (Join-Path $appDir "winsw.exe") -Destination (Join-Path $Bin "$CaptureService.exe") -Force
Copy-Item -LiteralPath $tool -Destination (Join-Path $Bin "network-monitor.ps1") -Force
[IO.File]::WriteAllText((Join-Path $Bin "network-monitor.cmd"), "@powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""%~dp0network-monitor.ps1"" %*`r`n", [Text.Encoding]::ASCII)
foreach ($doc in @("README.md")) { $p = Join-Path $appDir "deploy\$doc"; if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $InstallDir $doc) -Force } }
$machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
if (($machinePath -split ';') -notcontains $Bin) { [Environment]::SetEnvironmentVariable("Path", ($machinePath.TrimEnd(';') + ";" + $Bin), "Machine") }

Set-CurrentVersion $ver
Write-ServiceFiles

foreach ($svc in @($WebService, $CaptureService)) {
  if (-not (Service-Exists $svc)) {
    Native { & (Join-Path $Bin "$svc.exe") install 2>&1 | Out-Null }
    if ($LASTEXITCODE -ne 0) { Die "couldn't install the $svc service" }
  }
  # Its own virtual account (NT SERVICE\<name>): no password, and only the rights given below.
  Native { & sc.exe config $svc obj= "NT SERVICE\$svc" 2>&1 | Out-Null }
  if ($LASTEXITCODE -ne 0) { Die "couldn't set the $svc service's account" }
  Native { & sc.exe sidtype $svc unrestricted 2>&1 | Out-Null }
}

# What each service may touch. The portal may write only its requests, its own files (setup code,
# HTTPS certificate), the captures' control file, and its logs; the rest of state\ is the updater's.
Icacls $Secrets @("/grant", "${WebAccount}:(OI)R")
Icacls $State @("/grant", "${WebAccount}:(OI)(CI)RX")
Icacls $Requests @("/grant", "${WebAccount}:(OI)(CI)M")
Icacls (Join-Path $State "app") @("/grant", "${WebAccount}:(OI)(CI)M")
foreach ($d in @($Captures, $Logs, (Join-Path $DataDir "tmp"))) { Icacls $d @("/grant", "${WebAccount}:(OI)(CI)M", "${CaptureAccount}:(OI)(CI)M") }

Step "Opening the portal's port $(Port) and UDP 514 and 162 in Windows Firewall"
Update-Firewall

# --------------------------------------------------------------------- updater

$taskAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$(Join-Path $Bin 'network-monitor.ps1')"" watch"
# At startup, and every 5 minutes in case it stopped (a second copy isn't started while one runs).
$every5 = New-ScheduledTaskTrigger -Daily -At "00:00"
$every5.Repetition = (New-ScheduledTaskTrigger -Once -At "00:00" -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 1)).Repetition
$taskSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$taskPrincipal = New-ScheduledTaskPrincipal -UserId "S-1-5-18" -LogonType ServiceAccount -RunLevel Highest
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
Register-ScheduledTask -TaskName $TaskName -Description "Installs new versions of Slice Network Monitor when the portal asks, and looks for them every 6 hours." -Action $taskAction -Trigger @((New-ScheduledTaskTrigger -AtStartup), $every5) -Settings $taskSettings -Principal $taskPrincipal | Out-Null

# ------------------------------------------------------------------------- start

Step "Starting the portal"
Start-AppServices
if (-not (Wait-Healthy 300)) {
  Show-LogTail 30
  Die "the portal didn't become healthy. See the log above, or: network-monitor logs"
}
Start-ScheduledTask -TaskName $TaskName # and its first check for updates

# Another version on an existing server: the updater backs up the database first, and puts the
# current version back if the new one doesn't start.
if (-not $newInstall -and $Version -and $Version -ne (Installed-Version)) {
  Step "Switching to $Version"
  [void](Lock $true)
  try { Install-Version $Version "the installer" $true } finally { Unlock }
  $r = Read-Json (Join-Path $State "last-result.json")
  if (-not $r -or -not $r.ok -or $r.to -ne $Version) { Die $(if ($r) { $r.message } else { "the update to $Version failed" }) }
}

$url = Address
Write-Host ""
Step "Slice Network Monitor $(Installed-Version) is running at $url"
if (Https-On) {
  Write-Host ""
  Write-Host "  It uses a self-signed HTTPS certificate for now, so your browser warns the first time: continue"
  Write-Host "  to the site. Install your own certificate under Settings > HTTPS certificate."
  Write-Host "  (This one's fingerprint: network-monitor certificate)"
}
for ($i = 0; $i -lt 10 -and -not (Test-Path -LiteralPath (Join-Path $State "app\setup-code")); $i++) { Start-Sleep -Seconds 1 }
$codeFile = Join-Path $State "app\setup-code"
if ((Test-Path -LiteralPath $codeFile) -and (Get-Item -LiteralPath $codeFile).Length -gt 0) {
  Write-Host ""
  Write-Host "  Create the admin account: open $url/setup"
  Write-Host "  Setup code: $(([IO.File]::ReadAllText($codeFile)).Trim())"
  Write-Host ""
  Write-Host "  (Show the code again with: network-monitor setup-code)"
} elseif ($newInstall) {
  Write-Host "  Show the setup code with: network-monitor setup-code"
}
if (-not (Test-Path -LiteralPath (Join-Path $env:ProgramFiles "Wireshark\dumpcap.exe"))) {
  Write-Host ""
  Write-Host "  Packet capture needs Wireshark with Npcap on this server: https://www.wireshark.org/download.html"
  Write-Host "  (Install Npcap without 'restrict to administrators'.) Captures start working once it's there."
}
Write-Host ""
Write-Host "  Manage it with: network-monitor help   (in a new PowerShell window, as administrator)"

} catch {
  Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if ($tempTool) { Remove-Item -LiteralPath $tempTool -Recurse -Force -ErrorAction SilentlyContinue }
}
