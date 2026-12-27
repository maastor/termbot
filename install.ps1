# termBot installer for Windows. Installs termBot and the Maestro server into %USERPROFILE%\.termbot
# and puts `termbot` on your user PATH. Safe to re-run: upgrades in place and keeps your data.
#
#   irm https://raw.githubusercontent.com/maastor/termbot/main/install.ps1 | iex
#   & ([scriptblock]::Create((irm <url>/install.ps1))) -Uninstall
#
# Private forks: set $env:GITHUB_TOKEN (or TERMBOT_GITHUB_TOKEN / GH_TOKEN) or sign in with `gh auth login`.
# Tokens are only sent to api.github.com / github.com and are never printed or saved.
[CmdletBinding()]
param(
  [switch]$Uninstall,
  [switch]$KeepData,
  [string]$From = $env:TERMBOT_SOURCE,
  [string]$ServerFrom = $env:TERMBOT_SERVER_SOURCE,
  [string]$Version = $(if ($env:TERMBOT_VERSION) { $env:TERMBOT_VERSION } else { 'latest' }),
  [switch]$Source = [bool]$env:TERMBOT_FROM_SOURCE,
  [switch]$NoServer = ($env:TERMBOT_NO_SERVER -eq '1'),
  [switch]$AllowUnsigned = ($env:TERMBOT_ALLOW_UNSIGNED -eq '1'),
  [switch]$RequireAuthenticode = ($env:TERMBOT_REQUIRE_AUTHENTICODE -eq '1')
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = if ($env:TERMBOT_REPO) { $env:TERMBOT_REPO } else { 'maastor/termbot' }
$ServerRepo = if ($env:TERMBOT_SERVER_REPO) { $env:TERMBOT_SERVER_REPO } else { 'maastor/maestro' }
# Default Maestro source ref for -Source installs (server.compat.json; `npm run pin` updates it). TERMBOT_SERVER_REF overrides.
$DefaultServerRef = 'main'
$ServerRef = if ($env:TERMBOT_SERVER_REF) { $env:TERMBOT_SERVER_REF } else { $DefaultServerRef }
# Trusted release keys (base64 SPKI, comma separated). scripts/release/keygen.mjs --install keeps this in step with src/update/keys.ts.
$ReleasePubkeys = "MCowBQYDK2VwAyEADKByr4qleMgprr2Ca0LTWVZH6nYIM3kMUbyu8Vkk7Ow="
$Root = if ($env:TERMBOT_ROOT) { $env:TERMBOT_ROOT } else { Join-Path $HOME '.termbot' }
$Bin = Join-Path $Root 'bin'

function Say($m) { Write-Host "==> $m" }
function Warn($m) { Write-Host "warning: $m" -ForegroundColor Yellow }
function Die($m) { throw "termbot installer: $m" }

function Stop-TermbotServer {
  $shim = Join-Path $Bin 'termbot.cmd'
  if (Test-Path $shim) { try { & $shim server stop *> $null } catch {} }
  $run = Join-Path $Root 'run\server.json'
  if (Test-Path $run) {
    try { $p = (Get-Content $run -Raw | ConvertFrom-Json).pid; Stop-Process -Id $p -Force -ErrorAction SilentlyContinue } catch {}
    Remove-Item $run -Force -ErrorAction SilentlyContinue
  }
}

function Set-UserPath([bool]$add) {
  $cur = [Environment]::GetEnvironmentVariable('Path', 'User'); if (-not $cur) { $cur = '' }
  $parts = $cur.Split(';') | Where-Object { $_ -and ($_.TrimEnd('\') -ne $Bin.TrimEnd('\')) }
  if ($add) { $parts = @($Bin) + $parts }
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
  if ($add -and -not ($env:Path.Split(';') -contains $Bin)) { $env:Path = "$Bin;$env:Path" }
}

function Get-UpdateLock($path) {
  try {
    $stream = [IO.File]::Open($path, 'CreateNew', 'Write', 'None')
  } catch [IO.IOException] {
    $owner = (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).pid
    if (-not $owner -or (Get-Process -Id $owner -ErrorAction SilentlyContinue)) {
      Die "Another install or update is in progress ($path)."
    }
    Remove-Item -LiteralPath $path -Force
    $stream = [IO.File]::Open($path, 'CreateNew', 'Write', 'None')
  }
  try {
    $payload = @{ pid = $PID; startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
    $stream.Write($bytes, 0, $bytes.Length)
  } finally { $stream.Dispose() }
}

New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Lock = Join-Path $Root 'update.lock'
$Tmp = $null
$KeepWork = $false
$oldPort = $env:TERMBOT_SERVER_PORT
$oldData = $env:TERMBOT_SERVER_DATA
Get-UpdateLock $Lock
try {
if ($Uninstall) {
  Say "Uninstalling termBot from $Root"
  Stop-TermbotServer
  Set-UserPath $false
  if (Test-Path $Root) {
    if ($KeepData -and (Test-Path (Join-Path $Root 'data'))) {
      Get-ChildItem $Root | Where-Object { $_.Name -ne 'data' } | Remove-Item -Recurse -Force
      Say "Kept your data in $Root\data"
    } else { Remove-Item $Root -Recurse -Force }
  }
  Say 'termBot is uninstalled.'
  return
}

$arch = if ([Environment]::Is64BitOperatingSystem) { if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' } } else { Die '32-bit Windows is not supported.' }
foreach ($d in 'bin', 'logs', 'run', 'data') { New-Item -ItemType Directory -Force -Path (Join-Path $Root $d) | Out-Null }
$Tmp = Join-Path $Root (".install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Tmp | Out-Null
$record = Join-Path $Root 'install.json'
$old = $null
if (Test-Path -LiteralPath $record) {
  $old = Get-Content -Raw -LiteralPath $record | ConvertFrom-Json
  if (-not $PSBoundParameters.ContainsKey('NoServer') -and -not $env:TERMBOT_NO_SERVER) {
    $NoServer = $old.noServer -eq $true -or ($null -eq $old.noServer -and $old.server.version -eq '' -and -not (Test-Path (Join-Path $Root 'server')))
  }
}
$AppRel = if (Test-Path (Join-Path $Root 'app')) { 'app-' + [Guid]::NewGuid().ToString('N') } else { 'app' }
$AppPath = Join-Path $Root $AppRel

# Explicit env token only upfront; `gh auth token` is only consulted if public download fails (e.g., private fork).
$Token = @($env:TERMBOT_GITHUB_TOKEN, $env:GITHUB_TOKEN, $env:GH_TOKEN) | Where-Object { $_ } | Select-Object -First 1
function Enable-GhToken {
  if ($script:Token) { return $true }
  if (Get-Command gh -ErrorAction SilentlyContinue) {
    try { $t = (& gh auth token 2>$null); if ($t) { $script:Token = $t.Trim(); return $true } } catch {}
  }
  return $false
}
function Resolve-PublicTag($repo, $ver) {
  if ($ver -ne 'latest') { return $ver }
  $uri = [Uri]"https://github.com/$repo/releases/latest"
  $req = [System.Net.HttpWebRequest]::Create($uri)
  $req.Method = 'HEAD'
  $req.AllowAutoRedirect = $false
  $req.UserAgent = 'termbot-installer'
  $resp = $null
  try {
    $resp = [System.Net.HttpWebResponse]$req.GetResponse()
  } catch [System.Net.WebException] {
    if ($_.Exception.Response) { $resp = [System.Net.HttpWebResponse]$_.Exception.Response } else { return $null }
  }
  try {
    $code = [int]$resp.StatusCode
    if ($code -ge 300 -and $code -lt 400) {
      $loc = $resp.Headers['Location']
      if (-not $loc) { return $null }
      $locUri = [Uri]::new($uri, $loc)
      if ($locUri.Scheme -ne 'https') { return $null }
      if ($locUri.AbsolutePath -match '/releases/tag/([^/?#\s]+)$') { return $Matches[1] }
    }
    return $null
  } finally {
    if ($resp) { $resp.Dispose() }
  }
}
function Get-PublicFile($url, $out, [switch]$Optional) {
  $uri = [Uri]$url
  if ($uri.Scheme -ne 'https') { Die "Refusing non-HTTPS public download URL: $url" }
  $req = [System.Net.HttpWebRequest]::Create($uri)
  $req.AllowAutoRedirect = $false
  $req.UserAgent = 'termbot-installer'
  $resp = $null
  try {
    $resp = [System.Net.HttpWebResponse]$req.GetResponse()
  } catch [System.Net.WebException] {
    if ($_.Exception.Response) { $resp = [System.Net.HttpWebResponse]$_.Exception.Response } else { throw }
  }
  try {
    $code = [int]$resp.StatusCode
    if ($code -ge 300 -and $code -lt 400) {
      $loc = $resp.Headers['Location']
      if (-not $loc) { throw "Redirect without Location header from $url" }
      $locUri = [Uri]::new($uri, $loc)
      if ($locUri.Scheme -ne 'https') { Die "Refusing non-HTTPS redirect: $locUri" }
      $resp.Dispose(); $resp = $null
      try {
        Invoke-WebRequest -UseBasicParsing -Uri $locUri.AbsoluteUri -OutFile $out
        return $true
      } catch {
        if ($Optional -and $_.Exception.Response -and ([int]$_.Exception.Response.StatusCode -eq 404)) {
          Remove-Item $out -Force -ErrorAction SilentlyContinue
          return $false
        }
        throw
      }
    }
    if ($code -eq 404 -and $Optional) {
      Remove-Item $out -Force -ErrorAction SilentlyContinue
      return $false
    }
    if ($code -lt 200 -or $code -ge 300) { throw "HTTP $code from $url" }
    $inStream = $resp.GetResponseStream()
    $fs = [IO.File]::Create($out)
    try { $inStream.CopyTo($fs) } finally { $fs.Dispose(); $inStream.Dispose() }
    return $true
  } finally {
    if ($resp) { $resp.Dispose() }
  }
}
function Get-GH($url, $out, $accept = 'application/vnd.github+json') {
  $uri = [Uri]$url
  if ($uri.Scheme -ne 'https' -or ($uri.Host -ne 'api.github.com' -and $uri.Host -ne 'github.com')) {
    Die "Refusing to send GitHub credentials to unexpected URL: $url"
  }
  $req = [System.Net.HttpWebRequest]::Create($uri)
  $req.AllowAutoRedirect = $false
  $req.Accept = $accept
  $req.UserAgent = 'termbot-installer'
  if ($Token) { $req.Headers['Authorization'] = "Bearer $Token" }
  $resp = $null
  try {
    $resp = [System.Net.HttpWebResponse]$req.GetResponse()
  } catch [System.Net.WebException] {
    if ($_.Exception.Response) { $resp = [System.Net.HttpWebResponse]$_.Exception.Response } else { throw }
  }
  try {
    $code = [int]$resp.StatusCode
    if ($code -ge 300 -and $code -lt 400) {
      $loc = $resp.Headers['Location']
      if (-not $loc) { Die "Redirect without Location header from $url" }
      $locUri = [Uri]::new($uri, $loc)
      if ($locUri.Scheme -ne 'https') { Die "Refusing non-HTTPS redirect from GitHub: $locUri" }
      # Follow redirect WITHOUT Authorization header so tokens never leave GitHub
      Invoke-WebRequest -UseBasicParsing -Uri $locUri.AbsoluteUri -OutFile $out
      return
    }
    if ($code -lt 200 -or $code -ge 300) {
      throw "HTTP $code from $url"
    }
    $inStream = $resp.GetResponseStream()
    $fs = [IO.File]::Create($out)
    try { $inStream.CopyTo($fs) } finally { $fs.Dispose(); $inStream.Dispose() }
  } finally {
    if ($resp) { $resp.Dispose() }
  }
}

function Verify-BinaryArchive([string]$archivePath, [string]$assetName, [string]$metaDir) {
  $allKeys = $ReleasePubkeys
  if ($env:TERMBOT_UPDATE_TRUSTED_KEYS) {
    $allKeys = if ($allKeys) { "$allKeys,$($env:TERMBOT_UPDATE_TRUSTED_KEYS)" } else { $env:TERMBOT_UPDATE_TRUSTED_KEYS }
  }
  $gotHash = (Get-FileHash $archivePath -Algorithm SHA256).Hash.ToLower()
  $gotSize = (Get-Item $archivePath).Length

  if ($metaDir -and (Test-Path (Join-Path $metaDir 'SHA256SUMS'))) {
    $sumLine = Get-Content (Join-Path $metaDir 'SHA256SUMS') | Where-Object { $_ -match "^\s*([0-9a-fA-F]{64})\s+$([regex]::Escape($assetName))\s*$" } | Select-Object -First 1
    if ($sumLine) {
      $expected = ($sumLine.Trim() -split '\s+')[0].ToLower()
      if ($gotHash -ne $expected) { Die "Checksum mismatch for $assetName (expected $expected, got $gotHash)." }
      Say "Verified $assetName checksum (SHA256SUMS)"
    }
  }

  $mf = if ($metaDir) { Join-Path $metaDir 'manifest.json' } else { '' }
  $sf = if ($metaDir) { Join-Path $metaDir 'manifest.json.sig' } else { '' }
  $hasManifest = $metaDir -and (Test-Path $mf) -and (Test-Path $sf)

  if (-not $hasManifest) {
    if ($env:TERMBOT_REQUIRE_SIGNATURE -eq '1') {
      Die 'Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1), but manifest.json and manifest.json.sig were not found.'
    }
    if ($AllowUnsigned) {
      Warn "No manifest.json + manifest.json.sig found for $assetName; continuing without Ed25519 signature verification (-AllowUnsigned)."
      return
    }
    Die "Refusing to install unsigned binary archive $assetName (manifest.json and manifest.json.sig not found). Re-run with -AllowUnsigned (or TERMBOT_ALLOW_UNSIGNED=1) for SHA-256-only / unsigned installs."
  }

  $js = Get-Command node -ErrorAction SilentlyContinue
  if (-not $js) { $js = Get-Command bun -ErrorAction SilentlyContinue }
  if ($js) {
    $verifier = @'
const crypto = require('node:crypto');
const fs = require('node:fs');
const [mfPath, sfPath, archivePath, assetName, keysCsv, expectedVersion] = process.argv.slice(2);
const keys = keysCsv.split(',').map((k) => k.trim()).filter(Boolean);
const fail = (m) => { console.error(m); process.exit(1); };
if (!keys.length) fail('no trusted release public keys configured');
const bytes = fs.readFileSync(mfPath);
let sig;
try { sig = JSON.parse(fs.readFileSync(sfPath, 'utf8')); } catch { fail('manifest.json.sig is not valid JSON'); }
if (!sig || sig.alg !== 'ed25519' || typeof sig.keyId !== 'string' || typeof sig.sig !== 'string') fail('manifest.json.sig has an unknown format');
const key = keys.find((k) => crypto.createHash('sha256').update(Buffer.from(k, 'base64')).digest('hex').slice(0, 16) === sig.keyId);
if (!key) fail(`release is signed with an unknown key (${sig.keyId})`);
let ok = false;
try {
  ok = crypto.verify(null, bytes, crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig.sig, 'base64'));
} catch { ok = false; }
if (!ok) fail('Ed25519 signature does not match manifest.json');
let m;
try { m = JSON.parse(bytes.toString('utf8')); } catch { fail('manifest.json is not valid JSON'); }
if (m.schema !== 1 || m.product !== 'termbot' || typeof m.version !== 'string' || !Array.isArray(m.assets)) fail(`manifest is invalid or for product ${m && m.product}`);
if (expectedVersion && expectedVersion !== 'latest') {
  const want = expectedVersion.replace(/^v/, '');
  if (m.version !== want) fail(`signed manifest version (${m.version}) does not match requested version (${want})`);
}
const a = m.assets.find((x) => x && x.name === assetName);
if (!a) fail(`${assetName} is not listed in the signed manifest`);
const buf = fs.readFileSync(archivePath);
if (buf.length !== a.size || crypto.createHash('sha256').update(buf).digest('hex') !== a.sha256) fail(`${assetName} does not match the signed manifest`);
process.stdout.write(sig.keyId);
'@
    $vfile = Join-Path $Tmp 'verify-manifest.cjs'
    Set-Content -Path $vfile -Value $verifier -Encoding UTF8
    $kid = & $js.Source $vfile $mf $sf $archivePath $assetName $allKeys $Version
    if ($LASTEXITCODE) { Die 'Release signature verification failed.' }
    Say "Verified $assetName Ed25519 signature (key $kid)"
  } else {
    $m = Get-Content $mf -Raw | ConvertFrom-Json
    if ($m.schema -ne 1 -or $m.product -ne 'termbot' -or -not $m.assets) { Die 'manifest.json has an invalid schema or product.' }
    if ($Version -and $Version -ne 'latest') {
      $wantVer = $Version -replace '^v', ''
      if ($m.version -ne $wantVer) { Die "manifest version ($($m.version)) does not match requested version ($wantVer)." }
    }
    $a = $m.assets | Where-Object { $_.name -eq $assetName } | Select-Object -First 1
    if (-not $a -or $a.size -ne $gotSize -or $a.sha256.ToLower() -ne $gotHash) { Die "$assetName does not match manifest.json." }
    if ($env:TERMBOT_REQUIRE_SIGNATURE -eq '1') { Die 'Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1) but node or bun is not installed.' }
    if ($AllowUnsigned) {
      Warn "Verified SHA-256 checksum for $assetName, but neither node nor bun is available to verify manifest.json.sig (-AllowUnsigned)."
      return
    }
    Die "Cannot verify Ed25519 release signature for ${assetName}: neither node nor bun is installed. Install Node.js, or re-run with -AllowUnsigned (TERMBOT_ALLOW_UNSIGNED=1) for SHA-256-only verification."
  }
}

function Test-AuthenticodePolicy([string]$Status, [bool]$Strict) {
  switch ($Status) {
    'Valid' { return @{ Action = 'pass'; Reason = 'Valid Authenticode signature.' } }
    'NotSigned' {
      if ($Strict) { return @{ Action = 'fail'; Reason = 'Binary is not Authenticode-signed and -RequireAuthenticode is set.' } }
      return @{ Action = 'warn'; Reason = 'Binary is not Authenticode-signed (continuing after Ed25519 manifest verification).' }
    }
    'HashMismatch' { return @{ Action = 'fail'; Reason = 'Authenticode signature HashMismatch (binary may be tampered).' } }
    'NotTrusted' { return @{ Action = 'fail'; Reason = 'Authenticode signature NotTrusted (untrusted publisher certificate).' } }
    'Revoked' { return @{ Action = 'fail'; Reason = 'Authenticode signature Revoked (certificate has been revoked).' } }
    default { return @{ Action = 'fail'; Reason = "Unexpected Authenticode status: $Status." } }
  }
}

function Verify-AuthenticodeFile([string]$FilePath, [string]$Label) {
  if (-not (Test-Path $FilePath)) { return }
  $sig = Get-AuthenticodeSignature -FilePath $FilePath
  $status = [string]$sig.Status
  $policy = Test-AuthenticodePolicy -Status $status -Strict ([bool]$RequireAuthenticode)
  if ($policy.Action -eq 'pass') {
    $subj = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '(unknown signer)' }
    Say "Verified Authenticode signature for $Label ($subj)"
    return
  }
  if ($policy.Action -eq 'warn') {
    Warn "$Label`: $($policy.Reason)"
    return
  }
  Die "$Label`: $($policy.Reason)"
}

function Expand-Any($src, $dest) {
  if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
  New-Item -ItemType Directory -Path $dest | Out-Null
  if ((Get-Item $src).PSIsContainer) {
    robocopy $src $dest /E /XD node_modules data dist release .tmp /NFL /NDL /NJH /NJS /NP | Out-Null
    return
  }
  $x = Join-Path $Tmp ('x' + [Guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $x | Out-Null
  if ($src -like '*.zip') { Expand-Archive -Path $src -DestinationPath $x -Force } else { tar --no-same-owner -xzf $src -C $x; if ($LASTEXITCODE) { Die "Couldn't extract $src" } }
  $items = @(Get-ChildItem $x)
  $top = if ($items.Count -eq 1 -and $items[0].PSIsContainer) { $items[0].FullName } else { $x }
  Get-ChildItem $top -Force | Move-Item -Destination $dest
  Remove-Item $x -Recurse -Force
}
function Swap-In($new, $target) {
  $old = "$target.old"
  if (Test-Path $old) { Remove-Item $old -Recurse -Force }
  if (Test-Path $target) { Move-Item $target $old }
  Move-Item $new $target
  if (Test-Path $old) { Remove-Item $old -Recurse -Force }
}
function Write-Shim($cmdline) {
  $c = "@echo off`r`nrem termBot launcher (installer)`r`nset `"TERMBOT_ROOT=$Root`"`r`n$cmdline %*`r`n"
  Set-Content -Path (Join-Path $Tmp 'termbot.cmd') -Value $c -Encoding ASCII -NoNewline
}
function Resolve-Src($s, $repo, $ref, $name) {
  if (-not $s) { $f = Join-Path $Tmp "$name.tar.gz"; Enable-GhToken | Out-Null; try { Get-GH "https://api.github.com/repos/$repo/tarball/$ref" $f } catch { Die "Couldn't download $repo@$ref. If it is private, set GITHUB_TOKEN or run 'gh auth login'." }; return $f }
  if ($s -match '^https?://') { $f = Join-Path $Tmp ($name + [IO.Path]::GetExtension($s)); Invoke-WebRequest -UseBasicParsing $s -OutFile $f; return $f }
  if (-not (Test-Path $s)) { Die "Not found: $s" }
  return (Resolve-Path $s).Path
}

$Kind = ''; $Installed = ''
$asset = "termbot-windows-$arch.zip"
$FromBinary = ''
$MetaDir = ''
if ($From -and (Test-Path $From -PathType Container) -and (Test-Path (Join-Path $From $asset))) {
  $FromBinary = Join-Path (Resolve-Path $From).Path $asset
  $MetaDir = (Resolve-Path $From).Path
} elseif ($From -like '*-windows-*.zip') {
  $FromBinary = $From
}

if ($Source -and $env:TERMBOT_REQUIRE_SIGNATURE -eq '1') {
  Die 'Refusing -Source install when TERMBOT_REQUIRE_SIGNATURE=1 (source builds are not Ed25519-signed).'
}

# 1. prebuilt binaries (no Node needed)
if (-not $Source) {
  $archive = $null
  if ($FromBinary) {
    $archive = Resolve-Src $FromBinary '' '' 'bin'
    if (-not $MetaDir -and -not ($FromBinary -match '^https?://')) { $MetaDir = Split-Path -Parent $archive }
  }
  elseif ($From) {
    if ($env:TERMBOT_REQUIRE_SIGNATURE -eq '1') {
      Die "Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1), but $From does not contain prebuilt $asset."
    }
    Die "No prebuilt $asset found in $From. Pass a signed release folder/archive containing $asset, or re-run with -Source to explicitly build from unsigned source."
  }
  else {
    Say "Looking for the termBot $Version release for windows-$arch"
    if (-not $Token) {
      # Public-first: un-rate-limited direct release URLs over HTTPS (no token, no api.github.com).
      $pubTag = Resolve-PublicTag $Repo $Version
      if ($pubTag) {
        $relDir = Join-Path $Tmp 'rel'; New-Item -ItemType Directory -Force -Path $relDir | Out-Null
        $MetaDir = $relDir
        Say "Downloading $asset ($pubTag)"
        $candidate = Join-Path $relDir $asset
        try {
          if (Get-PublicFile "https://github.com/$Repo/releases/download/$pubTag/$asset" $candidate) {
            $archive = $candidate
            $Version = $pubTag
            foreach ($meta in 'SHA256SUMS', 'manifest.json', 'manifest.json.sig') {
              Get-PublicFile "https://github.com/$Repo/releases/download/$pubTag/$meta" (Join-Path $relDir $meta) -Optional | Out-Null
            }
          }
        } catch {
          if ($archive) { Die "Failed to download release metadata from $($pubTag): $($_.Exception.Message)" }
          Remove-Item $relDir -Recurse -Force -ErrorAction SilentlyContinue
          $MetaDir = ''
        }
      }
      if (-not $archive) {
        if (-not (Enable-GhToken)) {
          Die "Couldn't download prebuilt $asset for $Repo ($Version). If this is a private fork, set GITHUB_TOKEN or run 'gh auth login'; or re-run with -Source to build from unsigned source."
        }
      }
    }
    if (-not $archive) {
      $rel = if ($Version -eq 'latest') { "https://api.github.com/repos/$Repo/releases/latest" } else { "https://api.github.com/repos/$Repo/releases/tags/$Version" }
      $j = Join-Path $Tmp 'release.json'
      try {
        Get-GH $rel $j
      } catch {
        Die "Couldn't fetch release metadata for $Repo ($Version). Re-run with -Source to explicitly build from unsigned source (requires Node.js 22.13+)."
      }
      $assets = (Get-Content $j -Raw | ConvertFrom-Json).assets
      $a = $assets | Where-Object { $_.name -eq $asset } | Select-Object -First 1
      if (-not $a) {
        Die "No prebuilt $asset found in release $Version of $Repo. Re-run with -Source to explicitly build from unsigned source (requires Node.js 22.13+)."
      }
      $relDir = Join-Path $Tmp 'rel'; New-Item -ItemType Directory -Force -Path $relDir | Out-Null
      $MetaDir = $relDir
      Say "Downloading $asset"
      $archive = Join-Path $relDir $asset
      Get-GH "https://api.github.com/repos/$Repo/releases/assets/$($a.id)" $archive 'application/octet-stream'
      foreach ($meta in 'SHA256SUMS', 'manifest.json', 'manifest.json.sig') {
        $ma = $assets | Where-Object { $_.name -eq $meta } | Select-Object -First 1
        if ($ma) { Get-GH "https://api.github.com/repos/$Repo/releases/assets/$($ma.id)" (Join-Path $relDir $meta) 'application/octet-stream' }
      }
    }
  }
  if (-not $archive) { Die "Failed to obtain prebuilt $asset. Re-run with -Source to explicitly build from unsigned source." }
  Verify-BinaryArchive $archive $asset $MetaDir
  $new = Join-Path $Tmp 'bin-new'; Expand-Any $archive $new
  if (-not (Test-Path (Join-Path $new 'bin\termbot.exe'))) { Die "$archive is not a termBot release archive." }
  Verify-AuthenticodeFile (Join-Path $new 'bin\termbot.exe') 'termbot.exe'
  $legacyMaestroExe = Join-Path $new 'server\maestro.exe'
  if (Test-Path $legacyMaestroExe) { Verify-AuthenticodeFile $legacyMaestroExe 'maestro.exe' }
  $server = Join-Path $new 'server'
  if ((Test-Path $server) -and -not $NoServer) { Move-Item $server (Join-Path $Tmp 'server-new') }
  elseif (Test-Path $server) { Remove-Item $server -Recurse -Force }
  $app = $new
  Write-Shim "`"$AppPath\bin\termbot.exe`""
  $Installed = (& (Join-Path $app 'bin\termbot.exe') --version).Trim()
  if ($LASTEXITCODE) { Die 'Staged termBot --version failed.' }
  $expectedVersion = $Version -replace '^v', ''
  if ($Version -eq 'latest' -and $MetaDir -and (Test-Path (Join-Path $MetaDir 'manifest.json'))) {
    $expectedVersion = (Get-Content -Raw (Join-Path $MetaDir 'manifest.json') | ConvertFrom-Json).version
  }
  if ($expectedVersion -ne 'latest' -and $Installed -cne $expectedVersion) { Die "Staged version $Installed does not match $expectedVersion." }
  $Kind = 'binary'
}

# 2. source / npm tarball (needs Node 22.13+)
if (-not $Installed) {
  if ($env:TERMBOT_REQUIRE_SIGNATURE -eq '1') {
    Die 'Refusing unsigned source build when TERMBOT_REQUIRE_SIGNATURE=1.'
  }
  if (-not $Source) {
    Die 'No prebuilt binary was installed. Re-run with -Source to explicitly build from unsigned source.'
  }
  $node = Get-Command node -ErrorAction SilentlyContinue
  $ok = $false
  if ($node) { $v = [version](& node -p 'process.versions.node'); $ok = ($v.Major -gt 22) -or ($v.Major -eq 22 -and $v.Minor -ge 13) }
  if (-not $ok) {
    $pn = Join-Path $Root 'node\node.exe'
    if (-not (Test-Path $pn)) {
      Say "Node.js 22.13+ not found: installing a private copy in $Root\node"
      $base = 'https://nodejs.org/dist/latest-v24.x'
      $sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content
      $line = ($sums -split "`n") | Where-Object { $_ -match "node-v[0-9.]+-win-$arch\.zip$" } | Select-Object -First 1
      $sum, $file = $line -split '\s+'
      $zip = Join-Path $Tmp $file; Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile $zip
      if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $sum.ToLower()) { Die 'Node.js download failed its checksum.' }
      $nn = Join-Path $Tmp 'node-new'; Expand-Any $zip $nn; Swap-In $nn (Join-Path $Root 'node')
    }
    $env:Path = "$(Join-Path $Root 'node');$env:Path"
  }
  $nodeExe = (Get-Command node).Source
  Say "Using Node $(& node -v) ($nodeExe)"
  $src = Resolve-Src $From $Repo 'main' 'termbot'
  if ($src -like '*.tgz') { $tgz = $src }
  else {
    Say 'Building termBot from source'
    $ts = Join-Path $Tmp 'termbot-src'; Expand-Any $src $ts
    Push-Location $ts
    try {
      npm ci --no-audit --no-fund --loglevel=error | Out-Null
      if ($LASTEXITCODE) { Die 'npm ci failed for termBot.' }
      npm pack --silent --pack-destination $Tmp | Out-Null
      if ($LASTEXITCODE) { Die 'npm pack failed for termBot.' }
    } finally { Pop-Location }
    $tgz = (Get-ChildItem $Tmp -Filter 'termbot-*.tgz' | Select-Object -First 1).FullName
  }
  Say 'Installing termBot'
  $app = Join-Path $Tmp 'app-new'
  npm install -g --prefix $app --no-audit --no-fund --loglevel=error $tgz | Out-Null
  if ($LASTEXITCODE) { Die 'npm install failed.' }
  Write-Shim "`"$nodeExe`" `"$AppPath\node_modules\termbot\bin\termbot.js`""
  $Installed = (& $nodeExe (Join-Path $app 'node_modules\termbot\bin\termbot.js') --version).Trim()
  if ($LASTEXITCODE) { Die 'Staged termBot --version failed.' }
  $Kind = 'source'
  if (-not $NoServer) {
    $ss = Resolve-Src $ServerFrom $ServerRepo $ServerRef 'server'
    Say 'Building the Maestro server (a minute or two)'
    $sn = Join-Path $Tmp 'server-new'; Expand-Any $ss $sn
    Push-Location $sn
    try {
      npm ci --no-audit --no-fund --loglevel=error | Out-Null
      if ($LASTEXITCODE) { Die 'npm ci failed for Maestro.' }
      npm run build --silent | Out-Null
      if ($LASTEXITCODE -or -not (Test-Path 'dist\server\index.js')) { Die 'The server build failed. Re-run with -NoServer to install only the client.' }
    } finally { Pop-Location }
  }
}

if ($Installed -notmatch '^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$') { Die "Invalid staged version $Installed." }
$sv = ''; $ref = ''
if (-not $NoServer) {
  $pkg = Get-Content -Raw -LiteralPath (Join-Path $Tmp 'server-new\package.json') | ConvertFrom-Json
  if ($pkg.name -notin @('maestro', 'local-grokbot') -or -not $pkg.version) { Die 'Invalid staged Maestro server package.' }
  $sv = $pkg.version
  $ref = if ($Kind -eq 'binary') { "release $asset" } else { "$ServerRepo@$ServerRef" }
}
$metadata = @{
  version = $Installed; kind = $Kind; installedAt = (Get-Date).ToUniversalTime().ToString('o')
  os = 'windows'; arch = $arch; appDir = $AppRel; noServer = [bool]$NoServer
  server = @{ version = $sv; ref = $ref }
}
[IO.File]::WriteAllText((Join-Path $Tmp 'install.json'), ($metadata | ConvertTo-Json))
$backup = Join-Path $Tmp 'backup'
New-Item -ItemType Directory -Path $backup | Out-Null
$shim = Join-Path $Bin 'termbot.cmd'
$run = Join-Path $Root 'run\server.json'
$stopped = $false
$starting = $false
$moves = [Collections.Stack]::new()
function Move-InstallFile($fromPath, $toPath) {
  Move-Item -LiteralPath $fromPath -Destination $toPath
  $moves.Push(@{ original = $fromPath; moved = $toPath })
}
function Start-CheckedServer {
  & $shim server start
  if ($LASTEXITCODE) { throw 'Server failed to start.' }
  & $shim server status
  if ($LASTEXITCODE) { throw 'Server failed its health check.' }
}
try {
  if (Test-Path -LiteralPath $run) {
    $running = Get-Content -LiteralPath $run -Raw | ConvertFrom-Json
    $statusText = & $shim server status
    if ($statusText -match '^running at ') {
      if ($running.port) { $env:TERMBOT_SERVER_PORT = [string]$running.port }
      if ($running.dataDir) { $env:TERMBOT_SERVER_DATA = $running.dataDir }
      & $shim server stop
      if ($LASTEXITCODE) { throw 'Could not stop the running server.' }
      $stopped = $true
    } elseif (-not ($statusText -match '^stopped')) { throw "Could not determine server status: $statusText" }
  }
  foreach ($name in 'server', 'install.json') {
    $file = Join-Path $Root $name
    if (Test-Path -LiteralPath $file) { Move-InstallFile $file (Join-Path $backup $name) }
  }
  if (Test-Path -LiteralPath $shim) { Move-InstallFile $shim (Join-Path $Tmp 'old.cmd') }
  Move-InstallFile $app $AppPath
  if (-not $NoServer) { Move-InstallFile (Join-Path $Tmp 'server-new') (Join-Path $Root 'server') }
  Move-InstallFile (Join-Path $Tmp 'install.json') $record
  Move-InstallFile (Join-Path $Tmp 'termbot.cmd') $shim
  if ($stopped -and -not $NoServer) {
    $starting = $true
    Start-CheckedServer
  }
  foreach ($name in 'staging', 'update-state.json', 'previous') {
    $file = Join-Path $Root $name
    if (Test-Path -LiteralPath $file) { Move-InstallFile $file (Join-Path $Tmp "old-$name") }
  }
  if ($old) { Move-InstallFile $backup (Join-Path $Root 'previous') }
} catch {
  $failure = $_
  try {
    if ($starting) {
      & $shim server stop
      if ($LASTEXITCODE) { throw 'Could not stop the replacement server.' }
    }
    while ($moves.Count) {
      $entry = $moves.Pop()
      Move-Item -LiteralPath $entry.moved -Destination $entry.original
    }
    if ($stopped) { Start-CheckedServer }
  } catch {
    $KeepWork = $true
    Warn "Recovery failed. Kept files in $Tmp. $($_.Exception.Message)"
  }
  throw $failure
}
if (-not $env:TERMBOT_NO_MODIFY_PATH) { Set-UserPath $true }
Say "termBot $Installed installed ($Kind) in $Root"
Write-Host 'Open a new terminal and run: termbot (update later with: termbot update)'
} finally {
  $env:TERMBOT_SERVER_PORT = $oldPort
  $env:TERMBOT_SERVER_DATA = $oldData
  if ($Tmp -and -not $KeepWork) { Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $Lock -Force -ErrorAction SilentlyContinue
}
