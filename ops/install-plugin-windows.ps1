<#
.SYNOPSIS
    One-command installer for the Obsidian Brain Companion plugin on Windows.

.DESCRIPTION
    Copies manifest.json, main.js, and styles.css into <VaultPath>\.obsidian\plugins\brain-companion\,
    writes data.json with Tailscale server URL, bearer token (from vps-credentials.txt), stable deviceId,
    and zero-secret exclusion defaults, and enables "brain-companion" in community-plugins.json.

.EXAMPLE
    .\ops\install-plugin-windows.ps1

.EXAMPLE
    .\ops\install-plugin-windows.ps1 -VaultPath "D:\Obsidian" -DeviceName "aditya-rtx-4070-super"
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [string]$VaultPath = "D:\Obsidian",

    [Parameter(Mandatory = $false)]
    [string]$Token,

    [Parameter(Mandatory = $false)]
    [string]$ServerUrl = "http://100.80.220.71:8787",

    [Parameter(Mandatory = $false)]
    [string]$DeviceName,

    [Parameter(Mandatory = $false)]
    [string]$DeviceId,

    [Parameter(Mandatory = $false)]
    [string]$PluginSourceDir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Content
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

Write-Host ""
Write-Host "=== Obsidian Living Brain — Windows Companion Installer ===" -ForegroundColor Cyan

# 1. Locate built brain-companion plugin artifacts
if ([string]::IsNullOrWhiteSpace($PluginSourceDir)) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $repoCandidate = Join-Path (Split-Path -Parent $scriptDir) "brain-companion"
    if (Test-Path (Join-Path $repoCandidate "manifest.json")) {
        $PluginSourceDir = $repoCandidate
    } elseif (Test-Path (Join-Path $scriptDir "manifest.json")) {
        $PluginSourceDir = $scriptDir
    } else {
        $PluginSourceDir = (Get-Location).Path
    }
}

$requiredFiles = @("manifest.json", "main.js", "styles.css")
foreach ($file in $requiredFiles) {
    $srcPath = Join-Path $PluginSourceDir $file
    if (-not (Test-Path $srcPath)) {
        throw "Missing required plugin file: $srcPath. Run 'npm run build' in brain-companion/ or pass -PluginSourceDir."
    }
}

# 2. Prompt for Obsidian Vault path if not passed explicitly
if (-not $PSBoundParameters.ContainsKey("VaultPath")) {
    $defaultVault = if ([string]::IsNullOrWhiteSpace($VaultPath)) { "D:\Obsidian" } else { $VaultPath }
    $inputVault = Read-Host "Obsidian Vault folder path [$defaultVault]"
    $VaultPath = if ([string]::IsNullOrWhiteSpace($inputVault)) { $defaultVault } else { $inputVault.Trim().Trim('"') }
}

if (-not (Test-Path $VaultPath -PathType Container)) {
    throw "Vault directory does not exist: $VaultPath"
}

# 3. Prompt for Tailscale server URL & device name if interactive
if (-not $PSBoundParameters.ContainsKey("ServerUrl")) {
    $inputUrl = Read-Host "Tailscale braind URL [$ServerUrl]"
    if (-not [string]::IsNullOrWhiteSpace($inputUrl)) {
        $ServerUrl = $inputUrl.Trim().TrimEnd("/")
    }
}

if ([string]::IsNullOrWhiteSpace($DeviceName)) {
    $defaultName = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { "obsidian-windows" }
    $inputName = Read-Host "Device display name [$defaultName]"
    $DeviceName = if ([string]::IsNullOrWhiteSpace($inputName)) { $defaultName } else { $inputName.Trim() }
}

# 4. Prompt securely for brain-companion bearer token (from vps-credentials.txt)
if ([string]::IsNullOrWhiteSpace($Token)) {
    $secureToken = Read-Host "Paste brain-companion bearer token (from vps-credentials.txt)" -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
    try {
        $Token = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}

$Token = $Token.Trim()
if ([string]::IsNullOrWhiteSpace($Token)) {
    throw "A non-empty brain-companion bearer token is required."
}

# 5. Copy plugin files into <VaultPath>\.obsidian\plugins\brain-companion\
$obsidianDir = Join-Path $VaultPath ".obsidian"
$pluginsDir = Join-Path $obsidianDir "plugins"
$targetDir = Join-Path $pluginsDir "brain-companion"

New-Item -ItemType Directory -Path $targetDir -Force | Out-Null

foreach ($file in $requiredFiles) {
    Copy-Item -Path (Join-Path $PluginSourceDir $file) -Destination (Join-Path $targetDir $file) -Force
}

# 6. Preserve existing deviceId / sync cursor if upgrading an existing data.json
$dataJsonPath = Join-Path $targetDir "data.json"
$lastSyncSeq = 0
$knownHashes = @{}

if (Test-Path $dataJsonPath) {
    try {
        $existing = Get-Content -Path $dataJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ([string]::IsNullOrWhiteSpace($DeviceId) -and $existing.settings -and $existing.settings.deviceId) {
            $DeviceId = [string]$existing.settings.deviceId
        }
        if ($null -ne $existing.lastSyncSeq) {
            $lastSyncSeq = [int64]$existing.lastSyncSeq
        }
        if ($null -ne $existing.knownHashes) {
            $existing.knownHashes.PSObject.Properties | ForEach-Object {
                $knownHashes[$_.Name] = [string]$_.Value
            }
        }
    } catch {
        Write-Warning "Existing data.json could not be parsed; writing fresh configuration."
    }
}

if ([string]::IsNullOrWhiteSpace($DeviceId)) {
    $DeviceId = [guid]::NewGuid().ToString()
}

$excludedPrefixes = @(
    "Keys/",
    "Notes/Keys/",
    "Finance/",
    "Notes/Finance/",
    ".obsidian/",
    ".trash/",
    "_system/_trash/",
    ".git/",
    ".stfolder/",
    ".evomem.db",
    "Notes/.obsidian/",
    "Notes/.stfolder/"
)

$pluginData = [ordered]@{
    settings = [ordered]@{
        serverUrl        = $ServerUrl.TrimEnd("/")
        bearerToken      = $Token
        deviceId         = $DeviceId
        deviceName       = $DeviceName
        autoSync         = $true
        syncIntervalSec  = 60
        excludedPrefixes = $excludedPrefixes
    }
    lastSyncSeq = $lastSyncSeq
    knownHashes = $knownHashes
}

$dataJsonContent = ($pluginData | ConvertTo-Json -Depth 6) + "`n"
Write-Utf8NoBom -Path $dataJsonPath -Content $dataJsonContent

# Clear token from memory
$Token = $null

# 7. Safely enable "brain-companion" in .obsidian\community-plugins.json
$communityPluginsPath = Join-Path $obsidianDir "community-plugins.json"
$enabledPlugins = New-Object System.Collections.Generic.List[string]

if (Test-Path $communityPluginsPath) {
    $rawPlugins = Get-Content -Path $communityPluginsPath -Raw -Encoding UTF8
    if (-not [string]::IsNullOrWhiteSpace($rawPlugins)) {
        $parsedPlugins = $rawPlugins | ConvertFrom-Json
        foreach ($item in @($parsedPlugins)) {
            if (-not [string]::IsNullOrWhiteSpace([string]$item)) {
                [void]$enabledPlugins.Add([string]$item)
            }
        }
    }
}

if (-not $enabledPlugins.Contains("brain-companion")) {
    [void]$enabledPlugins.Add("brain-companion")
}

$pluginsJson = (ConvertTo-Json -InputObject @($enabledPlugins.ToArray()) -Depth 2) + "`n"
Write-Utf8NoBom -Path $communityPluginsPath -Content $pluginsJson

Write-Host ""
Write-Host "Installed Brain Companion successfully!" -ForegroundColor Green
Write-Host "  Plugin folder : $targetDir"
Write-Host "  Server URL    : $ServerUrl"
Write-Host "  Device Name   : $DeviceName ($DeviceId)"
Write-Host "  Enabled in    : $communityPluginsPath"
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Yellow
Write-Host "  1. Ensure Tailscale is connected on this Windows PC."
Write-Host "  2. Restart or reload Obsidian (Ctrl+P -> 'Reload app without saving')."
Write-Host "  3. Confirm 'Brain: Synced' in the bottom-right status bar."
Write-Host ""
Write-Host "Android quick tip:" -ForegroundColor DarkCyan
Write-Host "  Copy the 4 files from '$targetDir' (manifest.json, main.js, styles.css, data.json)"
Write-Host "  into '<AndroidVault>/.obsidian/plugins/brain-companion/' (updating deviceName & deviceId)"
Write-Host "  and enable Brain Companion in Obsidian Settings -> Community Plugins."
Write-Host ""
