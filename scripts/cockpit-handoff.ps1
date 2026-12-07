[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$File
)

$ErrorActionPreference = "Stop"

if ($File) {
    if ((Get-Item -LiteralPath $File).Length -gt 65536) { throw 'Handoff payload exceeds 64 KiB.' }
    $raw = Get-Content -LiteralPath $File -Raw -Encoding UTF8
} else {
    $buffer = New-Object 'char[]' 65537
    $length = [Console]::In.ReadBlock($buffer, 0, $buffer.Length)
    $raw = [string]::new($buffer, 0, $length)
}

if ([Text.Encoding]::UTF8.GetByteCount($raw) -gt 65536) { throw 'Handoff payload exceeds 64 KiB.' }

if ([string]::IsNullOrWhiteSpace($raw)) {
    [Console]::Error.WriteLine("Handoff payload is empty; nothing was staged.")
    exit 1
}

try {
    $null = $raw | ConvertFrom-Json
} catch {
    [Console]::Error.WriteLine("Handoff payload is not valid JSON; nothing was staged.")
    exit 1
}

$inboxDir = Join-Path $env:USERPROFILE ".local\share\clearpath\inbox"
$legacyInbox = Join-Path $env:USERPROFILE ".local\share\native-isp-vps\inbox"
if (!(Test-Path -LiteralPath $inboxDir -PathType Container) -and (Test-Path -LiteralPath $legacyInbox -PathType Container)) {
    $inboxDir = $legacyInbox
}
New-Item -ItemType Directory -Path $inboxDir -Force | Out-Null

function Restrict-ToCurrentUser([string]$TargetPath, [bool]$IsDirectory) {
    $acl = New-Object System.Security.AccessControl.FileSecurity
    if ($IsDirectory) {
        $acl = New-Object System.Security.AccessControl.DirectorySecurity
    }
    $acl.SetAccessRuleProtection($true, $false)
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $inheritance = if ($IsDirectory) {
        [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    } else {
        [System.Security.AccessControl.InheritanceFlags]::None
    }
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        $sid,
        [System.Security.AccessControl.FileSystemRights]::FullControl,
        $inheritance,
        [System.Security.AccessControl.PropagationFlags]::None,
        [System.Security.AccessControl.AccessControlType]::Allow
    )
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $TargetPath -AclObject $acl
}

Restrict-ToCurrentUser -TargetPath $inboxDir -IsDirectory $true

$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$stamp = "node-$ts-$PID"
$tmpFile = Join-Path $inboxDir ".$stamp.partial"
$outFile = Join-Path $inboxDir "$stamp.json"

try {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($tmpFile, $raw, $utf8NoBom)
    Restrict-ToCurrentUser -TargetPath $tmpFile -IsDirectory $false
    Move-Item -LiteralPath $tmpFile -Destination $outFile -Force
} catch {
    if (Test-Path -LiteralPath $tmpFile) {
        Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
    }
    throw
}

Write-Output "Handoff payload staged at $outFile (current-user ACL). Clearpath will import secrets into local storage and shred the file automatically."
