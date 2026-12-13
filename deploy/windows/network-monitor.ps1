<#
  network-monitor: manage Slice Network Monitor on this Windows server: status, settings, updates,
  backups, setup code. The Windows counterpart of deploy/network-monitor (Linux).

  install.ps1 puts it in C:\Program Files\NetworkMonitor\bin (on the PATH, with network-monitor.cmd),
  so in PowerShell run as administrator:

      network-monitor status
      network-monitor update

  Nothing here is edited by hand. This server's settings (port, HTTPS, version, repository) are in
  C:\ProgramData\NetworkMonitor\install.json, changed with `network-monitor config`; the secrets are
  files in secrets\ that the installer generated; the service definitions (bin\*.xml) are written
  from install.json by this script.

  What runs:
    NetworkMonitorDB       PostgreSQL 17 (pgsql\), data in C:\ProgramData\NetworkMonitor\pgdata,
                           listening on 127.0.0.1 only, as NT AUTHORITY\NetworkService
    NetworkMonitor         the portal and poller (node https.mjs), as NT SERVICE\NetworkMonitor
    NetworkMonitorCapture  packet capture (node capture.mjs, Wireshark's dumpcap), as
                           NT SERVICE\NetworkMonitorCapture
  The two Node services are run by WinSW (bin\NetworkMonitor.exe, bin\NetworkMonitorCapture.exe).
  Each version of the app is a folder in versions\, and current\ points at the one in use.

  It is also the updater. A scheduled task ("Slice Network Monitor updater", as SYSTEM) runs
  `network-monitor watch`, which picks up requests the portal drops in state\requests and looks for
  new versions every 6 hours. The portal can only ask; this script decides. It installs only versions
  published as releases of its own repository that are newer than the running one, checks the
  download against the release's SHA-256, backs up the database first, and puts the old version back
  if the new one doesn't become healthy.
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)][string]$Command = "help",
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @()
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue" # Invoke-WebRequest is many times slower with its progress bar
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$script:UpdaterVersion = "win-1"
$script:InstallDir = if ($env:NM_INSTALL_DIR) { $env:NM_INSTALL_DIR } else { Join-Path $env:ProgramFiles "NetworkMonitor" }
$script:DataDir = if ($env:NM_DATA_DIR) { $env:NM_DATA_DIR } else { Join-Path $env:ProgramData "NetworkMonitor" }
$script:ConfigFile = Join-Path $DataDir "install.json"
$script:Secrets = Join-Path $DataDir "secrets"
$script:State = Join-Path $DataDir "state"
$script:Requests = Join-Path $State "requests"
$script:TlsDir = Join-Path $State "app\tls"
$script:Backups = Join-Path $DataDir "backups"
$script:Logs = Join-Path $DataDir "logs"
$script:Captures = Join-Path $DataDir "captures"
$script:Downloads = Join-Path $DataDir "downloads"
$script:Versions = Join-Path $InstallDir "versions"
$script:CurrentLink = Join-Path $InstallDir "current"
# Careful with names here: PowerShell's variables are case-insensitive and visible to the functions
# a function calls, so a local $current (a version) would hide $CurrentLink if it were $Current.
$script:Bin = Join-Path $InstallDir "bin"
$script:PgBin = Join-Path $InstallDir "pgsql\bin"
$script:PgData = Join-Path $DataDir "pgdata"

$script:DefaultRepo = "NickOCorley/network-monitor"
$script:AssetPrefix = "network-monitor-windows-x64-"
$script:SumsAsset = "SHA256SUMS-windows.txt"
$script:WebService = "NetworkMonitor"
$script:CaptureService = "NetworkMonitorCapture"
$script:DbService = "NetworkMonitorDB"
$script:TaskName = "Slice Network Monitor updater"
$script:KeepBackups = 10
$script:KeepVersions = 3
$script:HealthTimeout = 300
$script:Semver = '^\d+\.\d+\.\d+$'
$script:Utf8 = New-Object System.Text.UTF8Encoding $false # the portal's JSON.parse doesn't accept a BOM

# Well-known accounts by SID, so this works on Windows in any language.
$script:SidSystem = "*S-1-5-18"
$script:SidAdmins = "*S-1-5-32-544"
$script:SidNetworkService = "*S-1-5-20"
$script:WebAccount = "NT SERVICE\$WebService"
$script:CaptureAccount = "NT SERVICE\$CaptureService"

function Say([string]$m) { Write-Host $m }
$script:LogFile = $null # set by `watch`: the scheduled task has nowhere to show output
function Log([string]$m) {
  $line = "[updater] $(Get-Date -Format s) $m"
  Write-Host $line
  if ($script:LogFile) {
    try {
      if ((Test-Path -LiteralPath $script:LogFile) -and (Get-Item -LiteralPath $script:LogFile).Length -gt 5MB) { Move-Item -LiteralPath $script:LogFile -Destination "$($script:LogFile).old" -Force }
      [IO.File]::AppendAllText($script:LogFile, "$line`r`n", $Utf8)
    } catch {}
  }
}
function Fail([string]$m) { throw "network-monitor: $m" }
function NowUtc { (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ") }

function Test-Admin {
  $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Need-Admin { if (-not (Test-Admin)) { Fail "run this in PowerShell as administrator" } }

# ------------------------------------------------------------------------- files

# Writes text by rename, so a file (or link) put there by someone else is replaced, never written through.
function Write-Atomic([string]$Path, [string]$Text) {
  $dir = Split-Path $Path -Parent
  $tmp = Join-Path $dir (".tmp." + [Guid]::NewGuid().ToString("N"))
  [IO.File]::WriteAllText($tmp, $Text, $Utf8)
  # Windows refuses to replace a file while something else has it open (the portal reading it,
  # antivirus scanning it): try again for a moment.
  for ($i = 0; ; $i++) {
    try { Move-Item -LiteralPath $tmp -Destination $Path -Force; return } catch {
      if ($i -ge 9) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; throw }
      Start-Sleep -Milliseconds (100 * ($i + 1))
    }
  }
}

function Read-Json([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  try { return [IO.File]::ReadAllText($Path) | ConvertFrom-Json } catch { return $null }
}

function To-Json($o) { return ($o | ConvertTo-Json -Depth 6) }
function To-JsonLine($o) { return ($o | ConvertTo-Json -Depth 6 -Compress) }

function Write-State([string]$Name, [string]$Text) { Write-Atomic (Join-Path $State $Name) $Text }

# ---------------------------------------------------------------------- install.json

function Get-Config {
  $c = Read-Json $ConfigFile
  if ($null -eq $c) { Fail "$ConfigFile is missing: run install.ps1 first" }
  return $c
}

function Cfg([string]$Key, $Default = $null) {
  $c = Read-Json $ConfigFile
  if ($null -ne $c -and ($c.PSObject.Properties.Name -contains $Key) -and $null -ne $c.$Key -and "$($c.$Key)" -ne "") { return $c.$Key }
  return $Default
}

function Set-Cfg([string]$Key, $Value) {
  $c = Get-Config
  if ($c.PSObject.Properties.Name -contains $Key) { $c.$Key = $Value } else { $c | Add-Member -NotePropertyName $Key -NotePropertyValue $Value }
  Write-Atomic $ConfigFile (To-Json $c)
}

function Repo {
  $r = [string](Cfg "repo" $DefaultRepo)
  if ($r -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { Fail "the repository in $ConfigFile must look like owner/name (got '$r')" }
  return $r
}
function Installed-Version { return [string](Cfg "version" "") }
function Port { return [int](Cfg "port" 8080) }
function DbPort { return [int](Cfg "dbPort" 5432) }
function Https-On { return -not ((Cfg "https" $true) -eq $false) }
function Valid-Port($p) { return ("$p" -match '^\d+$') -and [int]$p -ge 1 -and [int]$p -le 65535 }

function Address {
  $scheme = if (Https-On) { "https" } else { "http" }
  $ip = (Get-ServerAddresses | Select-Object -First 1)
  if (-not $ip) { $ip = $env:COMPUTERNAME }
  return "${scheme}://${ip}:$(Port)"
}

function Get-ServerAddresses {
  try {
    return @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
      Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.AddressState -eq "Preferred" } |
      Sort-Object InterfaceMetric | ForEach-Object { $_.IPAddress })
  } catch { return @() }
}

# This server's names and addresses, for the portal's self-signed HTTPS certificate.
function Tls-Names {
  $names = New-Object System.Collections.Generic.List[string]
  $names.Add($env:COMPUTERNAME.ToLower())
  try { $fqdn = [Net.Dns]::GetHostEntry("").HostName.ToLower(); if ($fqdn) { $names.Add($fqdn) } } catch {}
  foreach ($a in Get-ServerAddresses) { $names.Add($a) }
  return (($names | Where-Object { $_ -match '^[A-Za-z0-9.:-]{1,253}$' } | Select-Object -Unique -First 20) -join ",")
}

# ---------------------------------------------------------------------- GitHub

function GitHub-Token {
  $f = Join-Path $Secrets "github_token"
  if (Test-Path -LiteralPath $f) { $t = ([IO.File]::ReadAllText($f)).Trim(); if ($t) { return $t } }
  if ($env:NM_GITHUB_TOKEN) { return $env:NM_GITHUB_TOKEN.Trim() }
  return $null
}

function GitHub-Headers([string]$Accept = "application/vnd.github+json") {
  $h = @{ "User-Agent" = "network-monitor-updater"; "Accept" = $Accept; "X-GitHub-Api-Version" = "2022-11-28" }
  $t = GitHub-Token
  if ($t) { $h["Authorization"] = "Bearer $t" }
  return $h
}

# Published releases of the repository that have a Windows build, newest version first.
function Get-WindowsReleases {
  $url = "https://api.github.com/repos/$(Repo)/releases?per_page=50"
  $list = Invoke-RestMethod -Uri $url -Headers (GitHub-Headers) -TimeoutSec 30 -UseBasicParsing
  $out = @()
  foreach ($r in @($list)) {
    if ($r.draft -or $r.prerelease) { continue }
    $v = ([string]$r.tag_name) -replace '^v', ''
    if ($v -notmatch $Semver) { continue }
    $zip = @($r.assets | Where-Object { $_.name -eq "$AssetPrefix$v.zip" })
    $sums = @($r.assets | Where-Object { $_.name -eq $SumsAsset })
    if ($zip.Count -eq 1 -and $sums.Count -eq 1) { $out += [pscustomobject]@{ Version = $v; Release = $r } }
  }
  return @($out | Sort-Object { [version]$_.Version } -Descending)
}

function Latest-Version {
  $r = @(Get-WindowsReleases)
  if ($r.Count -eq 0) { return $null }
  return $r[0].Version
}

function Get-Release([string]$Version) {
  $r = @(Get-WindowsReleases | Where-Object { $_.Version -eq $Version })
  if ($r.Count -eq 0) { Fail "version $Version has no Windows build in the releases of $(Repo)" }
  return $r[0].Release
}

function Download-Asset($Asset, [string]$To) {
  # The API URL works for private repositories too (with a token); GitHub redirects to the file.
  Invoke-WebRequest -Uri $Asset.url -Headers (GitHub-Headers "application/octet-stream") -OutFile $To -TimeoutSec 600 -UseBasicParsing
}

# SHA-256 of each file in a release, from its SHA256SUMS-windows.txt ("<hash>  <name>" lines).
function Get-ReleaseSums($Release) {
  $asset = @($Release.assets | Where-Object { $_.name -eq $SumsAsset })[0]
  $tmp = Join-Path $Downloads ("sums." + [Guid]::NewGuid().ToString("N"))
  Download-Asset $asset $tmp
  $sums = @{}
  foreach ($line in [IO.File]::ReadAllLines($tmp)) {
    if ($line -match '^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$') { $sums[$Matches[2]] = $Matches[1].ToLower() }
  }
  Remove-Item -LiteralPath $tmp -Force
  return $sums
}

# Downloads, checks and unpacks a version into versions\<version>, unless it's already there.
function Ensure-AppVersion([string]$Version, [string]$ZipPath = "") {
  $dest = Join-Path $Versions $Version
  if (Test-Path -LiteralPath (Join-Path $dest ".complete")) { return $dest }
  New-Item -ItemType Directory -Force -Path $Versions, $Downloads | Out-Null
  $zip = $ZipPath
  if (-not $zip) {
    $release = Get-Release $Version
    $name = "$AssetPrefix$Version.zip"
    $sums = Get-ReleaseSums $release
    if (-not $sums.ContainsKey($name)) { Fail "the release's $SumsAsset has no checksum for $name" }
    $zip = Join-Path $Downloads $name
    Log "downloading $name"
    Download-Asset (@($release.assets | Where-Object { $_.name -eq $name })[0]) $zip
    $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
    if ($hash -ne $sums[$name]) {
      Remove-Item -LiteralPath $zip -Force
      Fail "$name doesn't match its published SHA-256 checksum; it wasn't installed"
    }
  }
  $partial = "$dest.partial"
  if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Recurse -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $partial)
  if (-not (Test-Path -LiteralPath (Join-Path $partial "node.exe")) -or -not (Test-Path -LiteralPath (Join-Path $partial "https.mjs"))) {
    Remove-Item -LiteralPath $partial -Recurse -Force
    Fail "the download for $Version isn't a Windows build of the portal (no node.exe or https.mjs)"
  }
  New-Item -ItemType File -Path (Join-Path $partial ".complete") | Out-Null
  if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
  Move-Item -LiteralPath $partial -Destination $dest
  if (-not $ZipPath) { Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue }
  return $dest
}

# ------------------------------------------------------------------- the services

function Xml([string]$s) { return [Security.SecurityElement]::Escape($s) }

function Service-Path {
  $dirs = @(
    $CurrentLink,
    (Join-Path $env:ProgramFiles "Wireshark"),
    (Join-Path $env:ProgramFiles "OpenSSL-Win64\bin"),
    (Join-Path $env:SystemRoot "System32"),
    $env:SystemRoot,
    (Join-Path $env:SystemRoot "System32\Wbem"),
    (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0")
  )
  return ($dirs -join ";")
}

function Service-Xml([string]$Id, [string]$Name, [string]$Description, [string]$Script, [hashtable]$Env, [string[]]$Depends) {
  $envLines = ($Env.Keys | Sort-Object | ForEach-Object { "  <env name=""$(Xml $_)"" value=""$(Xml ([string]$Env[$_]))"" />" }) -join "`r`n"
  $depLines = ($Depends | ForEach-Object { "  <depend>$(Xml $_)</depend>" }) -join "`r`n"
  return @"
<!-- Written by network-monitor from install.json. Don't edit it: it's rewritten on every update. -->
<service>
  <id>$Id</id>
  <name>$(Xml $Name)</name>
  <description>$(Xml $Description)</description>
  <executable>$(Xml (Join-Path $CurrentLink "node.exe"))</executable>
  <arguments>$Script</arguments>
  <workingdirectory>$(Xml $CurrentLink)</workingdirectory>
  <startmode>Automatic</startmode>
$depLines
  <onfailure action="restart" delay="10 sec" />
  <onfailure action="restart" delay="30 sec" />
  <onfailure action="restart" delay="60 sec" />
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>15 sec</stoptimeout>
  <logpath>$(Xml $Logs)</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>3</keepFiles>
  </log>
$envLines
</service>
"@
}

# Writes bin\NetworkMonitor.xml and bin\NetworkMonitorCapture.xml from install.json. The secrets never
# appear in them: the portal reads the files in secrets\ (SESSION_SECRET_FILE, POSTGRES_PASSWORD_FILE).
function Write-ServiceFiles {
  $ver = Installed-Version
  if ($ver -notmatch $Semver) { Fail "$ConfigFile has no valid version" }
  $tmp = Join-Path $DataDir "tmp"
  $web = @{
    NODE_ENV = "production"
    NEXT_TELEMETRY_DISABLED = "1"
    PORT = "$(Port)"
    HOSTNAME = "0.0.0.0"
    # No password here: the app reads it from the file below.
    DATABASE_URL = "postgres://netmon@127.0.0.1:$(DbPort)/netmon"
    POSTGRES_PASSWORD_FILE = (Join-Path $Secrets "postgres_password")
    SESSION_SECRET_FILE = (Join-Path $Secrets "session_secret")
    APP_VERSION = $ver
    NM_HTTPS = $(if (Https-On) { "on" } else { "off" })
    NM_TLS_NAMES = (Tls-Names)
    # Shared with the updater. The portal can write only to requests\ and app\ in it.
    NM_STATE_DIR = $State
    NM_CAPTURE_DIR = $Captures
    PATH = (Service-Path)
    TEMP = $tmp
    TMP = $tmp
  }
  $cap = @{ NM_CAPTURE_DIR = $Captures; PATH = (Service-Path); TEMP = $tmp; TMP = $tmp }
  Write-Atomic (Join-Path $Bin "$WebService.xml") (Service-Xml $WebService "Slice Network Monitor" "The portal and background poller of Slice Network Monitor (HTTPS on port $(Port))." "https.mjs" $web @($DbService))
  Write-Atomic (Join-Path $Bin "$CaptureService.xml") (Service-Xml $CaptureService "Slice Network Monitor packet capture" "Records packet captures for Slice Network Monitor with Wireshark's dumpcap." "capture.mjs" $cap @($WebService))
}

function Service-Exists([string]$Name) { return $null -ne (Get-Service -Name $Name -ErrorAction SilentlyContinue) }

function Stop-AppServices {
  foreach ($s in @($CaptureService, $WebService)) {
    if (Service-Exists $s) { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }
  }
  foreach ($s in @($CaptureService, $WebService)) {
    if (Service-Exists $s) { try { (Get-Service -Name $s).WaitForStatus("Stopped", [TimeSpan]::FromSeconds(60)) } catch { Log "$s didn't stop within a minute" } }
  }
}

function Start-AppServices {
  Start-Service -Name $DbService -ErrorAction SilentlyContinue
  Start-Service -Name $WebService
  Start-Service -Name $CaptureService -ErrorAction SilentlyContinue
}

# The portal answers this one path over plain HTTP from the server itself, even with HTTPS on.
function Test-Healthy {
  try {
    $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$(Port)/api/oz/health")
    $req.Proxy = $null
    $req.Timeout = 5000
    $req.AllowAutoRedirect = $false
    $res = $req.GetResponse()
    $ok = [int]$res.StatusCode -eq 200
    $res.Close()
    return $ok
  } catch { return $false }
}

function Wait-Healthy([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Healthy) { return $true }
    Start-Sleep -Seconds 3
  }
  return $false
}

# Points current\ at versions\<version>. current\ is a junction: removing it never touches the version.
function Set-CurrentVersion([string]$Version) {
  $ErrorActionPreference = "Continue" # for cmd.exe's own messages; failures are checked below
  if (-not [IO.Path]::IsPathRooted($CurrentLink)) { Fail "internal error: the current-version link isn't an absolute path ($CurrentLink)" }
  $target = Join-Path $Versions $Version
  if (-not (Test-Path -LiteralPath (Join-Path $target ".complete"))) { Fail "versions\$Version isn't installed" }
  if (Test-Path -LiteralPath $CurrentLink) {
    $item = Get-Item -LiteralPath $CurrentLink -Force
    if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Fail "$CurrentLink should be a junction, but it's a real folder; move it away and try again" }
    cmd.exe /c rmdir "$CurrentLink" 2>&1 | Out-Null
    if (Test-Path -LiteralPath $CurrentLink) { Fail "couldn't remove the old $CurrentLink junction" }
  }
  cmd.exe /c mklink /J "$CurrentLink" "$target" 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "couldn't point $CurrentLink at $target" }
}

function Prune-Versions {
  $keep = @((Installed-Version))
  $all = @(Get-ChildItem -LiteralPath $Versions -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $Semver } | Sort-Object { [version]$_.Name } -Descending)
  $kept = 0
  foreach ($d in $all) {
    if ($keep -contains $d.Name) { continue }
    $kept++
    if ($kept -ge $KeepVersions) { Remove-Item -LiteralPath $d.FullName -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Get-ChildItem -LiteralPath $Versions -Directory -Filter "*.partial" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

# ----------------------------------------------------------------------- database

# Runs a PostgreSQL tool with the password in its environment (not on the command line). Native
# tools' stderr isn't an error here: PowerShell 5.1 would otherwise stop on their first warning.
function With-PgPassword([scriptblock]$Block) {
  $ErrorActionPreference = "Continue"
  $old = $env:PGPASSWORD
  $env:PGPASSWORD = ([IO.File]::ReadAllText((Join-Path $Secrets "postgres_password"))).Trim()
  try { & $Block } finally { $env:PGPASSWORD = $old }
}

# Dumps the database to backups\ and returns the file. Keeps the newest $KeepBackups dumps.
function Backup-Database([string]$Label) {
  New-Item -ItemType Directory -Force -Path $Backups | Out-Null
  $file = Join-Path $Backups ("{0}-{1}.dump" -f (Get-Date -Format "yyyyMMdd-HHmmss"), $Label)
  $code = With-PgPassword {
    & (Join-Path $PgBin "pg_dump.exe") -h 127.0.0.1 -p (DbPort) -U netmon -d netmon -Fc -f "$file.part" 2>&1 | ForEach-Object { Log "pg_dump: $_" }
    $LASTEXITCODE
  }
  if ($code -ne 0) { Remove-Item -LiteralPath "$file.part" -Force -ErrorAction SilentlyContinue; return $null }
  Move-Item -LiteralPath "$file.part" -Destination $file -Force
  Get-ChildItem -LiteralPath $Backups -Filter "*.dump" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepBackups | Remove-Item -Force
  return $file
}

# ------------------------------------------------------------------------- check

function Do-Check {
  $current = Installed-Version
  $latest = $null
  $err = $null
  try { $latest = Latest-Version } catch { $err = "Couldn't read the published versions from GitHub: $($_.Exception.Message)" }
  if (-not $latest -and -not $err) { $err = "No release of $(Repo) has a Windows build yet." }
  if (-not $latest) { $prev = Read-Json (Join-Path $State "status.json"); if ($prev) { $latest = $prev.latest } }
  Write-State "status.json" (To-Json ([ordered]@{ current = $current; latest = $latest; checkedAt = (NowUtc); image = "github.com/$(Repo) (Windows)"; updater = $UpdaterVersion; error = $err }))
  if ($err) { Log $err } else { Log "installed $current, newest published $latest" }
}

function Status-AgeMinutes {
  $s = Read-Json (Join-Path $State "status.json")
  if (-not $s -or -not $s.checkedAt) { return 99999 }
  try { return [int]((Get-Date).ToUniversalTime() - ([datetime]::Parse($s.checkedAt)).ToUniversalTime()).TotalMinutes } catch { return 99999 }
}

# ------------------------------------------------------------------------ install

function Write-Result([bool]$Ok, [string]$From, [string]$To, [string]$Message, [string]$Backup = "") {
  $r = [ordered]@{ ok = $Ok; from = $From; to = $To; at = (NowUtc); message = $Message; backup = $(if ($Backup) { $Backup } else { $null }) }
  Write-State "last-result.json" (To-Json $r)
  # The newest 50 results, one per line, so the portal can log each one even if several happen
  # while it's restarting.
  $hist = @()
  $f = Join-Path $State "results.jsonl"
  if (Test-Path -LiteralPath $f) { $hist = @([IO.File]::ReadAllLines($f) | Where-Object { $_ } | Select-Object -Last 49) }
  Write-State "results.jsonl" ((($hist + (To-JsonLine $r)) -join "`n") + "`n")
  Log $Message
}

function Is-Newer([string]$A, [string]$B) { return ($B -notmatch $Semver) -or ([version]$A -gt [version]$B) }

function Install-Version([string]$Target, [string]$By = "the command line", [bool]$Force = $false) {
  try { Install-VersionInner $Target $By $Force } finally { Remove-Item -LiteralPath (Join-Path $State "installing.json") -Force -ErrorAction SilentlyContinue }
}

function Install-VersionInner([string]$Target, [string]$By, [bool]$Force) {
  $current = Installed-Version
  if ($Target -notmatch $Semver) { Log "ignored an install request for '$Target': not a version number"; return }
  if (-not (Is-Newer $Target $current) -and -not $Force) { Log "skipped ${Target}: $current is already installed and isn't older"; return }

  Log "installing $Target (was $current), requested by $By"
  Write-State "installing.json" (To-Json ([ordered]@{ to = $Target; from = $current; startedAt = (NowUtc) }))

  try { Ensure-AppVersion $Target | Out-Null } catch {
    Write-Result $false $current $Target "Couldn't download ${Target}: $($_.Exception.Message). Nothing was changed."
    return
  }
  $backup = Backup-Database "before-$Target"
  if (-not $backup) { Write-Result $false $current $Target "The database backup failed, so nothing was changed."; return }

  Stop-AppServices
  Set-CurrentVersion $Target
  Set-Cfg "version" $Target
  Write-ServiceFiles
  try { Start-AppServices } catch { Log "starting ${Target}: $($_.Exception.Message)" }
  if (Wait-Healthy $HealthTimeout) {
    Write-Result $true $current $Target "Version $Target is running." $backup
    Prune-Versions
  } else {
    Log "$Target didn't become healthy; putting $current back"
    Show-LogTail 40
    Stop-AppServices
    Set-CurrentVersion $current
    Set-Cfg "version" $current
    Write-ServiceFiles
    try { Start-AppServices } catch { Log "starting ${current}: $($_.Exception.Message)" }
    if (Wait-Healthy $HealthTimeout) {
      Write-Result $false $current $Target "$Target didn't start, so $current was put back. If anything looks wrong, restore the backup taken before the update." $backup
    } else {
      Write-Result $false $current $Target "$Target didn't start, and $current doesn't either now (the update may have changed the database). Restore the backup taken before the update: network-monitor restore $backup" $backup
    }
  }
  Do-Check
}

# ----------------------------------------------------------------------- requests

function Process-Requests {
  $checked = $false
  if (Test-Path -LiteralPath $Requests) {
    foreach ($f in @(Get-ChildItem -LiteralPath $Requests -Force -ErrorAction SilentlyContinue)) {
      # Only plain small .json files are read. Bad ones are removed unread; anything else once
      # it's a minute old (the portal may be mid-write).
      $plain = -not $f.PSIsContainer -and -not ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)
      if (-not $plain -or $f.Extension -ne ".json" -or $f.Length -gt 4096) {
        if (($plain -and $f.Extension -eq ".json") -or ((Get-Date) - $f.LastWriteTime).TotalMinutes -gt 1) {
          Remove-Item -LiteralPath $f.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
        continue
      }
      # The portal writes in one go; give a file that new a moment to be complete.
      if (((Get-Date) - $f.LastWriteTime).TotalSeconds -lt 2) { Start-Sleep -Seconds 2 }
      $req = Read-Json $f.FullName
      Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue
      if (-not $req) { continue }
      $by = "the portal"
      if ($req.PSObject.Properties.Name -contains "by" -and $req.by) { $by = (([string]$req.by) -replace '[^A-Za-z0-9 ._@-]', ''); if ($by.Length -gt 64) { $by = $by.Substring(0, 64) } }
      switch ([string]$req.action) {
        "check" { Do-Check; $checked = $true }
        "install" { Install-Version ([string]$req.version) $by; $checked = $true }
        default { Log "ignored a request with an unknown action" }
      }
    }
  }
  if (-not $checked -and (Status-AgeMinutes) -ge 360) { Do-Check }
}

# Only one updater run at a time (the watcher, and a command someone typed).
function Lock([bool]$Wait) {
  # SYSTEM (the scheduled task) and administrators (a command typed in PowerShell) share it; by
  # default a mutex SYSTEM creates can't be opened by anyone else.
  $sec = New-Object Security.AccessControl.MutexSecurity
  foreach ($sid in @("S-1-5-18", "S-1-5-32-544")) {
    $id = New-Object Security.Principal.SecurityIdentifier $sid
    $sec.AddAccessRule((New-Object Security.AccessControl.MutexAccessRule($id, [Security.AccessControl.MutexRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)))
  }
  $created = $false
  $script:Mutex = New-Object Threading.Mutex($false, "Global\SliceNetworkMonitorUpdater", [ref]$created, $sec)
  try { $got = $script:Mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $got = $true }
  if (-not $got) {
    if (-not $Wait) { return $false }
    Say "Waiting for another update run to finish..."
    try { [void]$script:Mutex.WaitOne() } catch [Threading.AbandonedMutexException] {}
  }
  return $true
}
function Unlock { if ($script:Mutex) { try { $script:Mutex.ReleaseMutex() } catch {} } }

# The scheduled task's loop: requests within seconds, a check for new versions every 6 hours.
function Watch {
  $script:LogFile = Join-Path $Logs "updater.log"
  Log "updater $UpdaterVersion watching $Requests"
  while ($true) {
    try {
      if (Lock $false) { try { Process-Requests } finally { Unlock } }
    } catch { Log "error: $($_.Exception.Message)" }
    Start-Sleep -Seconds 5
  }
}

# -------------------------------------------------------------------------- commands

function Show-LogTail([int]$Lines) {
  foreach ($n in @("$WebService.out.log", "$WebService.err.log")) {
    $f = Join-Path $Logs $n
    if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Tail $Lines -Encoding UTF8 | ForEach-Object { Write-Host "  $_" } }
  }
}

function Service-State([string]$Name) {
  $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
  if ($s) { return [string]$s.Status } else { return "not installed" }
}

function Cmd-Status {
  $s = Read-Json (Join-Path $State "status.json")
  $latest = if ($s -and $s.latest) { $s.latest } else { "unknown" }
  $at = if ($s -and $s.checkedAt) { $s.checkedAt } else { "never" }
  Say "Installed:       $(Installed-Version)"
  Say "Newest:          $latest (checked $at)"
  Say "Releases:        github.com/$(Repo)"
  Say "Address:         $(Address)"
  $r = Read-Json (Join-Path $State "last-result.json")
  if ($r) { Say "Last update:     $($r.at): $($r.message)" }
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Say "Updater:         $UpdaterVersion, $(if ($task) { $task.State } else { 'not installed' })"
  Say ""
  Say "Services:"
  Say "  $DbService       $(Service-State $DbService)"
  Say "  $WebService         $(Service-State $WebService)"
  Say "  $CaptureService  $(Service-State $CaptureService)$(if (-not (Test-Path (Join-Path $env:ProgramFiles 'Wireshark\dumpcap.exe'))) { ' (Wireshark is not installed: no packet capture)' })"
}

function Cmd-SetupCode {
  $f = Join-Path $State "app\setup-code"
  if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).Length -gt 0) {
    Say "Setup code: $(([IO.File]::ReadAllText($f)).Trim())"
    Say "Open $(Address)/setup and enter it."
  } else {
    Say "No setup code: the admin account already exists (or the portal hasn't started yet)."
  }
}

function Cmd-ConfigShow {
  Say "Port:             $(Port)"
  Say "Database port:    $(DbPort) (127.0.0.1 only)"
  Say "Releases:         github.com/$(Repo)"
  Say "Version:          $(Installed-Version)"
  if (Https-On) { Say "HTTPS:            on (http:// is redirected to https://; certificate: Settings > HTTPS certificate)" } else { Say "HTTPS:            off (plain HTTP, for a reverse proxy that does HTTPS)" }
  Say "Syslog and traps: UDP 514 and 162, received by the portal itself (Settings > Syslog and traps)"
  Say "Server time zone: $([TimeZoneInfo]::Local.Id) (the portal can use another: Settings > Checks and history)"
  Say ""
  Say "Change with: network-monitor config port <number>"
  Say "             network-monitor config https on|off"
}

function Update-Firewall {
  $port = Port
  Get-NetFirewallRule -Group "Slice Network Monitor" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -Group "Slice Network Monitor" -DisplayName "Slice Network Monitor (portal, TCP $port)" -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow | Out-Null
  New-NetFirewallRule -Group "Slice Network Monitor" -DisplayName "Slice Network Monitor (syslog, UDP 514)" -Direction Inbound -Protocol UDP -LocalPort 514 -Action Allow | Out-Null
  New-NetFirewallRule -Group "Slice Network Monitor" -DisplayName "Slice Network Monitor (SNMP traps, UDP 162)" -Direction Inbound -Protocol UDP -LocalPort 162 -Action Allow | Out-Null
}

# Applies a change to install.json, restarts, and goes back to the old settings if the portal
# doesn't come up with the new ones.
function Cmd-Config([string]$Key, [string]$Value) {
  switch ($Key) {
    "" { Cmd-ConfigShow; return }
    "port" { if (-not (Valid-Port $Value)) { Fail "usage: network-monitor config port <1-65535>" }; $json = [int]$Value }
    "https" {
      if ($Value -in @("on", "true")) { $json = $true } elseif ($Value -in @("off", "false")) { $json = $false } else { Fail "usage: network-monitor config https on|off" }
    }
    default { Fail "unknown setting '$Key' (port or https)" }
  }
  Need-Admin
  [void](Lock $true)
  try {
    $old = [IO.File]::ReadAllText($ConfigFile)
    Set-Cfg $Key $json
    Write-ServiceFiles
    Update-Firewall
    Say "Restarting with the new setting..."
    Stop-AppServices
    try { Start-AppServices } catch {}
    if (Wait-Healthy 180) { Say "Done. The portal is at $(Address)"; return }
    Show-LogTail 20
    Say "The portal didn't start with that setting; putting the old one back."
    Write-Atomic $ConfigFile $old
    Write-ServiceFiles
    Update-Firewall
    Stop-AppServices
    try { Start-AppServices } catch {}
    if (Wait-Healthy 180) { Fail "nothing was changed; the portal is still at $(Address)" }
    Fail "the old setting didn't come back up either. See: network-monitor logs"
  } finally { Unlock }
}

function Cmd-Restore([string]$File) {
  if (-not $File -or -not (Test-Path -LiteralPath $File)) { Fail "usage: network-monitor restore $Backups\<file>.dump" }
  Say "This replaces everything in the database with the backup $File."
  Say "Anything recorded since that backup is lost."
  if ((Read-Host "Type restore to continue") -ne "restore") { Fail "cancelled" }
  Stop-AppServices
  $code = With-PgPassword {
    & (Join-Path $PgBin "pg_restore.exe") --clean --if-exists --no-owner -h 127.0.0.1 -p (DbPort) -U netmon -d netmon "$File"
    $LASTEXITCODE
  }
  Start-AppServices
  if ($code -ne 0) { Say "pg_restore reported problems (above); the portal is starting anyway." } else { Say "Restored. The portal is starting." }
}

# Shows the HTTPS certificate the portal serves, or (reset) deletes it so the portal makes a new
# self-signed one: the way back in when an installed certificate has expired and browsers refuse it.
function Cmd-Certificate([string]$Sub) {
  $certFile = Join-Path $TlsDir "cert.pem"
  switch ($Sub) {
    "" {
      if (-not (Test-Path -LiteralPath $certFile)) { Fail "no certificate yet (HTTPS is $(if (Https-On) { 'on' } else { 'off' }); the portal makes one when it starts)" }
      $meta = Read-Json (Join-Path $TlsDir "meta.json")
      $c = New-Object Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $certFile
      $sha = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($c.RawData)).Replace("-", ":")
      $san = $c.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.17" } | ForEach-Object { $_.Format($false) }
      Say "Type:        $(if ($meta -and $meta.source) { $meta.source } else { 'self-signed' })"
      Say "Issued to:   $($c.Subject)"
      Say "Issued by:   $($c.Issuer)"
      Say "Expires:     $($c.NotAfter)"
      Say "Names:       $san"
      Say "SHA-256:     $sha"
    }
    "reset" {
      Need-Admin
      [void](Lock $true)
      try {
        Say "This deletes the portal's HTTPS certificate (and key). It makes a new self-signed one on restart."
        if ((Read-Host "Type reset to continue") -ne "reset") { Fail "cancelled" }
        foreach ($n in @("cert.pem", "key.pem", "meta.json")) { Remove-Item -LiteralPath (Join-Path $TlsDir $n) -Force -ErrorAction SilentlyContinue }
        Write-ServiceFiles
        Restart-Service -Name $WebService -Force
        if (-not (Wait-Healthy 180)) { Fail "the portal didn't come back up. See: network-monitor logs" }
        Say "Done: the portal at $(Address) uses a new self-signed certificate."
        Say "Browsers that saw the old one by name may refuse it for a while (HSTS): use the IP address meanwhile."
      } finally { Unlock }
    }
    default { Fail "usage: network-monitor certificate [reset]" }
  }
}

function Cmd-Update([string]$Target) {
  Need-Admin
  [void](Lock $true)
  try {
    $force = $false
    if (-not $Target) {
      $Target = Latest-Version
      if (-not $Target) { Fail "no release of $(Repo) has a Windows build yet" }
    }
    if (-not (Is-Newer $Target (Installed-Version))) {
      if (-not $Rest -or $Rest.Count -eq 0) { Say "Already up to date ($(Installed-Version))."; return }
      $force = $true
    }
    Install-Version $Target "$env:USERNAME (command line)" $force
    $r = Read-Json (Join-Path $State "last-result.json")
    if ($r) { Say $r.message }
  } finally { Unlock }
}

# Removes the services, the updater task, the firewall rules and the program. The data (database,
# secrets, backups, captures) is kept unless -DeleteData is given and confirmed.
function Cmd-Uninstall([bool]$DeleteData) {
  Need-Admin
  $ErrorActionPreference = "Continue"
  Say "This removes Slice Network Monitor's services, updater and program files from this server."
  if ($DeleteData) { Say "It also DELETES ALL ITS DATA in ${DataDir}: the database, secrets, backups and captures." }
  else { Say "Its data stays in $DataDir (database, secrets, backups); reinstalling picks it up again." }
  $word = if ($DeleteData) { "delete" } else { "uninstall" }
  if ((Read-Host "Type $word to continue") -ne $word) { Fail "cancelled" }
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*network-monitor.ps1*watch*" -and $_.ProcessId -ne $PID } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  foreach ($svc in @($CaptureService, $WebService)) {
    if (Service-Exists $svc) {
      Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue
      $exe = Join-Path $Bin "$svc.exe"
      if (Test-Path -LiteralPath $exe) { & $exe uninstall 2>&1 | Out-Null } else { & sc.exe delete $svc 2>&1 | Out-Null }
    }
  }
  if (Service-Exists $DbService) {
    Stop-Service -Name $DbService -Force -ErrorAction SilentlyContinue
    & sc.exe delete $DbService 2>&1 | Out-Null
  }
  Get-NetFirewallRule -Group "Slice Network Monitor" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $kept = @($machinePath -split ';' | Where-Object { $_ -and $_ -ne $Bin })
  [Environment]::SetEnvironmentVariable("Path", ($kept -join ';'), "Machine")
  # current\ is a junction: remove the link itself before deleting the folder it's in.
  if (Test-Path -LiteralPath $CurrentLink) { cmd.exe /c rmdir "$CurrentLink" 2>&1 | Out-Null }
  Start-Sleep -Seconds 2 # let the services' processes exit
  Remove-Item -LiteralPath $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  if ($DeleteData) { Remove-Item -LiteralPath $DataDir -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $InstallDir) { Say "Some files in $InstallDir couldn't be removed (in use?); delete the folder after a restart." }
  if ($DeleteData -and (Test-Path -LiteralPath $DataDir)) { Say "Some files in $DataDir couldn't be removed; delete the folder after a restart." }
  Say "Slice Network Monitor is uninstalled."
}

function Usage {
  @"
Usage: network-monitor <command>        (in PowerShell as administrator)

  status            Installed and newest versions, and the services
  update [x.y.z]    Install the newest version now (or the one given)
  check             Look for new versions
  setup-code        Show the one-time code for the first-run setup page
  backup            Back up the database now (to $Backups)
  restore <file>    Replace the database with a backup
  config            Show this server's settings
  config port <n>   Serve the portal on another port
  config https on|off
                    HTTPS on the portal's port (the default), or plain HTTP behind your own
                    reverse proxy
  certificate       Show the HTTPS certificate the portal serves (fingerprint, expiry)
  certificate reset Delete it; the portal makes a new self-signed one
  restart           Restart the portal
  logs              Follow the portal's log
  watch             Process requests from the portal (the scheduled task runs this)
  uninstall [-DeleteData]
                    Remove the services, updater and program (and with -DeleteData, the database,
                    secrets, backups and captures too)
"@ | Write-Host
}

# Dot-sourced (by install.ps1): only define the functions.
if ($MyInvocation.InvocationName -eq ".") { return }

try {
  switch ($Command) {
    "status" { Cmd-Status }
    "check" { Need-Admin; [void](Lock $true); try { Do-Check } finally { Unlock }; Cmd-Status }
    { $_ -in @("update", "upgrade") } { Cmd-Update $(if ($Rest.Count) { $Rest[0] } else { "" }) }
    "run" { Need-Admin; if (Lock $false) { try { Process-Requests } finally { Unlock } } }
    "watch" { Need-Admin; Watch }
    "setup-code" { Need-Admin; Cmd-SetupCode }
    "backup" { Need-Admin; $f = Backup-Database "manual"; if ($f) { Say "Saved $f" } else { Fail "the backup failed" } }
    "restore" { Need-Admin; [void](Lock $true); try { Cmd-Restore $(if ($Rest.Count) { $Rest[0] } else { "" }) } finally { Unlock } }
    "config" { Cmd-Config $(if ($Rest.Count -ge 1) { $Rest[0] } else { "" }) $(if ($Rest.Count -ge 2) { $Rest[1] } else { "" }) }
    { $_ -in @("certificate", "cert") } { Cmd-Certificate $(if ($Rest.Count) { $Rest[0] } else { "" }) }
    "write-services" { Need-Admin; Write-ServiceFiles }
    "restart" { Need-Admin; Write-ServiceFiles; Stop-AppServices; Start-AppServices; Say "Restarted. The portal is at $(Address)" }
    "logs" { Need-Admin; Get-Content -LiteralPath (Join-Path $Logs "$WebService.out.log") -Tail 200 -Wait -Encoding UTF8 }
    "version" { Say "network-monitor updater $UpdaterVersion" }
    "uninstall" { Cmd-Uninstall ($Rest -contains "-DeleteData") }
    { $_ -in @("help", "-h", "--help", "/?") } { Usage }
    default { Usage; exit 1 }
  }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
