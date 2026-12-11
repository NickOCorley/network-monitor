<#
.SYNOPSIS
    Prepares a Hyper-V host for the network monitor: OpenSSH Server, its firewall rule, PowerShell
    as the SSH shell, a monitoring account in the local "Hyper-V Administrators" group, and
    remote WMI access for that group.

.DESCRIPTION
    Run once on each Hyper-V host, in an elevated Windows PowerShell window (Run as administrator).
    It is safe to run again: every step checks what is already in place.

    When it finishes it prints what to enter in the monitor (Devices > the host > SSH settings):
    the username, the password (if it made one), and the host key fingerprints to compare with the
    one the monitor saves on its first connection.

    The account is NOT an administrator. Hyper-V Administrators can read and manage virtual
    machines; the monitor only reads (Get-VM, Get-VMNetworkAdapter, Get-VHD, Get-VMSnapshot).

.PARAMETER UserName
    The account the monitor logs in with. Default: netmon.
    A local account is created if it doesn't exist. For a domain account, give DOMAIN\name or
    name@domain.com: it must already exist, and is only added to the Hyper-V Administrators group.

.PARAMETER Password
    Password for a new local account, as a SecureString (Read-Host -AsSecureString). Leave it out
    and a strong password is generated and shown once at the end.

.PARAMETER ResetPassword
    The local account already exists: give it a new password (generated unless -Password is given).

.PARAMETER MonitorAddress
    IP address of the network monitor (several allowed). When given, the SSH firewall rule only
    accepts connections from these addresses. Leave it out to keep the rule open to any address.

.PARAMETER KeepDefaultShell
    Don't make PowerShell the default SSH shell. The monitor works either way; PowerShell is
    friendlier when you open the monitor's SSH terminal on this host.

.EXAMPLE
    .\Enable-HyperVMonitoring.ps1 -MonitorAddress 10.0.10.5

.EXAMPLE
    .\Enable-HyperVMonitoring.ps1 -UserName 'CORP\svc-netmon'

.NOTES
    Downloaded scripts are blocked by the execution policy. Either unblock it first:
        Unblock-File .\Enable-HyperVMonitoring.ps1
    or run it with:
        powershell.exe -ExecutionPolicy Bypass -File .\Enable-HyperVMonitoring.ps1
#>
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [string]$UserName = 'netmon',
    [securestring]$Password,
    [switch]$ResetPassword,
    [string[]]$MonitorAddress,
    [switch]$KeepDefaultShell
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Well-known SID of the built-in "Hyper-V Administrators" group (the name is translated on
# non-English Windows, the SID is not).
$HyperVAdminsSid = 'S-1-5-32-578'
$FirewallRuleName = 'OpenSSH-Server-In-TCP'

function Write-Step([string]$Text) { Write-Host "`n$Text" -ForegroundColor Cyan }
function Write-Done([string]$Text) { Write-Host "  $Text" -ForegroundColor Green }
function Write-Change([string]$Text) { Write-Host "  $Text" -ForegroundColor Yellow }
function Write-Problem([string]$Text) { Write-Host "  $Text" -ForegroundColor Red }

function New-StrongPassword {
    # 24 characters with upper, lower, digit and symbol, from the OS random number generator.
    # Symbols are ones that are easy to paste and never need quoting.
    $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_.!#%+='.ToCharArray()
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 24
    do {
        $rng.GetBytes($bytes)
        $text = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
    } until ($text -cmatch '[A-Z]' -and $text -cmatch '[a-z]' -and $text -match '\d' -and $text -match '[-_.!#%+=]')
    $rng.Dispose()
    return $text
}

Write-Host 'Preparing this Hyper-V host for the network monitor...' -ForegroundColor Cyan

if ($PSVersionTable.PSEdition -eq 'Core') {
    Write-Problem 'Run this in Windows PowerShell 5.1 (powershell.exe), not PowerShell 7: the local account commands need it.'
    exit 1
}
if ($UserName -notmatch '[\\@]' -and $UserName.Length -gt 20) {
    # Checked before changing anything: Windows refuses local account names over 20 characters.
    Write-Problem "Local account names can be at most 20 characters; '$UserName' has $($UserName.Length)."
    exit 1
}
if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
    Write-Problem 'The Hyper-V PowerShell module is not installed, so the monitor will not be able to list VMs.'
    Write-Problem 'Install it with: Install-WindowsFeature Hyper-V-PowerShell   (it comes with the Hyper-V role)'
}

# --------------------------------------------------------------------------------------------
# 1. OpenSSH Server
# --------------------------------------------------------------------------------------------
Write-Step '1. OpenSSH Server'
if (Get-Service sshd -ErrorAction SilentlyContinue) {
    # Windows Server 2025 ships it already; older versions install it as a capability.
    Write-Done 'Already installed.'
} else {
    $capability = Get-WindowsCapability -Online | Where-Object Name -like 'OpenSSH.Server*' | Select-Object -First 1
    if (-not $capability) { throw 'This version of Windows does not offer OpenSSH Server. Windows Server 2019 or later is needed.' }
    Write-Change "Installing $($capability.Name) (this can take a few minutes)..."
    try {
        Add-WindowsCapability -Online -Name $capability.Name | Out-Null
    } catch {
        Write-Problem "Install failed: $($_.Exception.Message)"
        Write-Problem 'On servers that get updates from WSUS, Windows may need to reach Windows Update for optional features,'
        Write-Problem 'or install it from the Features on Demand ISO: Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 -Source <path>'
        throw
    }
    Write-Done 'Installed.'
}

# --------------------------------------------------------------------------------------------
# 2. The sshd service: starts with Windows, running now
# --------------------------------------------------------------------------------------------
Write-Step '2. sshd service'
Set-Service -Name sshd -StartupType Automatic
if ((Get-Service sshd).Status -ne 'Running') {
    Start-Service sshd
    Write-Change 'Started, and set to start with Windows.'
} else {
    Write-Done 'Running, and set to start with Windows.'
}

# --------------------------------------------------------------------------------------------
# 3. Firewall rule for port 22
# --------------------------------------------------------------------------------------------
Write-Step '3. Firewall'
$rule = Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue
if (-not $rule) {
    New-NetFirewallRule -Name $FirewallRuleName -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
    Write-Change 'Created an inbound rule for TCP port 22.'
} elseif ($rule.Enabled -ne 'True') {
    Enable-NetFirewallRule -Name $FirewallRuleName
    Write-Change 'Enabled the existing inbound rule for TCP port 22.'
} else {
    Write-Done 'The inbound rule for TCP port 22 is enabled.'
}
if ($MonitorAddress) {
    Set-NetFirewallRule -Name $FirewallRuleName -RemoteAddress $MonitorAddress
    Write-Change "SSH is now only accepted from: $($MonitorAddress -join ', ')"
} else {
    $remote = (Get-NetFirewallRule -Name $FirewallRuleName | Get-NetFirewallAddressFilter).RemoteAddress
    Write-Done "SSH is accepted from: $($remote -join ', '). Use -MonitorAddress to allow only the monitor."
}

# --------------------------------------------------------------------------------------------
# 4. PowerShell as the default SSH shell
# --------------------------------------------------------------------------------------------
Write-Step '4. Default SSH shell'
$psPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
if ($KeepDefaultShell) {
    Write-Done 'Left as it is (-KeepDefaultShell).'
} else {
    if (-not (Test-Path 'HKLM:\SOFTWARE\OpenSSH')) { New-Item -Path 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null }
    $current = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -ErrorAction SilentlyContinue).DefaultShell
    if ($current -eq $psPath) {
        Write-Done 'Already Windows PowerShell.'
    } else {
        New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -Value $psPath -PropertyType String -Force | Out-Null
        Write-Change 'Set to Windows PowerShell.'
    }
}

# --------------------------------------------------------------------------------------------
# 5. Monitoring account in Hyper-V Administrators
# --------------------------------------------------------------------------------------------
Write-Step "5. Account '$UserName'"
$isDomainAccount = $UserName -match '[\\@]'
$newPassword = $null
$generated = $false

if ($isDomainAccount) {
    Write-Done 'Domain account: not created here (it must already exist in Active Directory).'
} else {
    if ((Get-CimInstance Win32_ComputerSystem).DomainRole -ge 4) {
        throw 'This server is a domain controller, which has no local accounts. Run again with a domain account: -UserName ''DOMAIN\name''.'
    }
    $local = Get-LocalUser -Name $UserName -ErrorAction SilentlyContinue
    if (-not $local -or $ResetPassword) {
        if ($Password) {
            $newPassword = $Password
        } else {
            $plain = New-StrongPassword
            $newPassword = ConvertTo-SecureString $plain -AsPlainText -Force
            $generated = $true
        }
    }
    if (-not $local) {
        New-LocalUser -Name $UserName -Password $newPassword -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires `
            -FullName 'Network monitor' -Description 'Network monitor: reads Hyper-V VMs over SSH' | Out-Null
        Write-Change 'Created the local account (password never expires).'
    } else {
        if ($ResetPassword) {
            Set-LocalUser -Name $UserName -Password $newPassword -PasswordNeverExpires $true
            Write-Change 'Set a new password.'
        } else {
            Write-Done 'The local account already exists; its password was left as it is (-ResetPassword sets a new one).'
        }
        if (-not $local.Enabled) {
            Enable-LocalUser -Name $UserName
            Write-Change 'Enabled the account (it was disabled).'
        }
    }
}

try {
    Add-LocalGroupMember -SID $HyperVAdminsSid -Member $UserName
    Write-Change 'Added to the Hyper-V Administrators group.'
} catch [Microsoft.PowerShell.Commands.MemberExistsException] {
    Write-Done 'Already in the Hyper-V Administrators group.'
} catch [Microsoft.PowerShell.Commands.PrincipalNotFoundException] {
    throw "Couldn't find '$UserName'. For a domain account, check the spelling and that this server can reach a domain controller."
}

# --------------------------------------------------------------------------------------------
# 6. WMI access for Hyper-V Administrators
# --------------------------------------------------------------------------------------------
# An SSH login counts as a network logon, so WMI treats its queries as remote: they need
# "Remote Enable". The Hyper-V commands (Get-VM, Get-VMHost) read basic server information
# from root\cimv2 when they connect, and without this entry they fail with "You do not have
# the required permission ... authorization policy" even for Hyper-V Administrators. Installing
# the Hyper-V role normally adds the entry; it can be missing after hardening or a rebuild.
Write-Step '6. WMI access'
$WmiEnable = 0x1         # WBEM_ENABLE
$WmiRemoteEnable = 0x20  # WBEM_REMOTE_ACCESS
$wmiNeeded = $WmiEnable -bor $WmiRemoteEnable
$wmiPath = @{ Namespace = 'root\cimv2'; Path = '__SystemSecurity=@' }
$got = Invoke-WmiMethod @wmiPath -Name GetSecurityDescriptor
if ($got.ReturnValue -ne 0) { throw "Couldn't read the permissions of WMI namespace root\cimv2 (error $($got.ReturnValue))." }
$descriptor = $got.Descriptor
# Work on one copy of the list and write it back whole: reading .DACL again can give a fresh copy.
$dacl = @($descriptor.DACL | Where-Object { $_ })
# Only an entry set on root\cimv2 itself, not one inherited from root, can be changed here.
$entry = $dacl | Where-Object {
    $_ -and $_.AceType -eq 0 -and -not ($_.AceFlags -band 0x10) -and $_.Trustee.SIDString -eq $HyperVAdminsSid
} | Select-Object -First 1
if ($entry -and ($entry.AccessMask -band $wmiNeeded) -eq $wmiNeeded) {
    Write-Done 'Hyper-V Administrators can already use WMI (root\cimv2) remotely.'
} else {
    if ($entry) {
        $entry.AccessMask = $entry.AccessMask -bor $wmiNeeded
    } else {
        $trustee = ([wmiclass]'Win32_Trustee').CreateInstance()
        $trustee.SIDString = $HyperVAdminsSid
        $ace = ([wmiclass]'Win32_ACE').CreateInstance()
        $ace.AccessMask = $wmiNeeded
        $ace.AceFlags = 0   # this namespace only
        $ace.AceType = 0    # allow
        $ace.Trustee = $trustee
        $dacl += $ace.PSObject.ImmediateBaseObject
    }
    $descriptor.DACL = [System.Management.ManagementBaseObject[]]@($dacl | ForEach-Object { $_.PSObject.ImmediateBaseObject })
    $set = Invoke-WmiMethod @wmiPath -Name SetSecurityDescriptor -ArgumentList $descriptor.PSObject.ImmediateBaseObject
    if ($set.ReturnValue -ne 0) { throw "Couldn't change the permissions of WMI namespace root\cimv2 (error $($set.ReturnValue))." }
    Write-Change 'Allowed Hyper-V Administrators to use WMI (root\cimv2) remotely: Enable and Remote Enable, nothing else.'
}

# --------------------------------------------------------------------------------------------
# Summary: what to enter in the monitor
# --------------------------------------------------------------------------------------------
$addresses = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -ExpandProperty IPAddress)
$keygen = "$env:SystemRoot\System32\OpenSSH\ssh-keygen.exe"
$fingerprints = @()
if (Test-Path $keygen) {
    foreach ($pub in Get-ChildItem "$env:ProgramData\ssh\ssh_host_*_key.pub" -ErrorAction SilentlyContinue) {
        $fingerprints += (& $keygen -l -f $pub.FullName) -join ''
    }
}

Write-Host "`nSetup complete." -ForegroundColor Green
Write-Host 'In the network monitor, open this host under Devices, then in its SSH panel ("SSH and Hyper-V"):' -ForegroundColor Cyan
Write-Host "  Host addresses : $($addresses -join ', ')"
Write-Host "  Username       : $UserName"
if ($generated) {
    Write-Host "  Password       : $plain" -ForegroundColor Yellow
    Write-Host '                   Shown only now. Paste it into the monitor; it stores it encrypted.' -ForegroundColor Yellow
} elseif ($newPassword) {
    Write-Host '  Password       : the one you gave with -Password'
} elseif ($isDomainAccount) {
    Write-Host "  Password       : the domain account's password"
} else {
    Write-Host '  Password       : unchanged (run again with -ResetPassword for a new one)'
}
Write-Host '  Then turn on "Hyper-V virtual machines" and save.'
if ($fingerprints) {
    Write-Host "`nHost key fingerprints (the monitor shows one under Host key after its first login; it should be in this list):" -ForegroundColor Cyan
    $fingerprints | ForEach-Object { Write-Host "  $_" }
}
