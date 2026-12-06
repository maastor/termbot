#!/bin/sh
# termBot installer for macOS and Linux. Installs termBot and the Maestro server into ~/.termbot
# and puts `termbot` on your PATH. Safe to re-run: it upgrades in place and keeps your data.
#
#   gh api repos/maastor/termbot/contents/install.sh -H 'Accept: application/vnd.github.raw' | sh
#   curl -fsSL https://raw.githubusercontent.com/maastor/termbot/main/install.sh | sh
#   sh install.sh --uninstall [--keep-data]
#
# Private repos: set GITHUB_TOKEN (or TERMBOT_GITHUB_TOKEN / GH_TOKEN), or sign in with `gh auth login`.
# The token is only sent to api.github.com / github.com and is never printed or saved.
#
# Options (flags or environment):
#   --uninstall              remove termBot (stops the server, removes ~/.termbot and the PATH line)
#   --keep-data              with --uninstall: keep ~/.termbot/data (your bots and chats)
#   --from <file|dir|url>    TERMBOT_SOURCE: a signed release folder, release archive (termbot-<os>-<arch>.tar.gz),
#                            an npm pack tarball (termbot-x.y.z.tgz), a source zip/tarball, or a checkout
#   --server-from <...>      TERMBOT_SERVER_SOURCE: Maestro source zip/tarball/checkout
#   --version <tag>          TERMBOT_VERSION: release tag (default: latest)
#   --source                 TERMBOT_FROM_SOURCE=1: skip the prebuilt binaries
#   --no-server              TERMBOT_NO_SERVER=1: client only
#   TERMBOT_ROOT             install folder (default ~/.termbot)
#   TERMBOT_NO_MODIFY_PATH=1 don't edit shell profiles
set -eu
NPM_CONFIG_UPDATE_NOTIFIER=false; export NPM_CONFIG_UPDATE_NOTIFIER

REPO="${TERMBOT_REPO:-maastor/termbot}"
SERVER_REPO="${TERMBOT_SERVER_REPO:-maastor/maestro}"
# The Maestro commit this termBot is verified against (server.pin; `npm run pin` updates it). TERMBOT_SERVER_REF=main takes the newest.
PINNED_SERVER_REF="35a2d71f14d69b59d94dfe2ce8b37175867a297a"
SERVER_REF="${TERMBOT_SERVER_REF:-$PINNED_SERVER_REF}"
# Trusted release keys (base64 SPKI, comma separated). scripts/release/keygen.mjs --install keeps this in step with src/update/keys.ts.
RELEASE_PUBKEYS="MCowBQYDK2VwAyEADKByr4qleMgprr2Ca0LTWVZH6nYIM3kMUbyu8Vkk7Ow="
ROOT="${TERMBOT_ROOT:-$HOME/.termbot}"
SOURCE="${TERMBOT_SOURCE:-}"
SERVER_SOURCE="${TERMBOT_SERVER_SOURCE:-}"
VERSION="${TERMBOT_VERSION:-latest}"
FROM_SOURCE="${TERMBOT_FROM_SOURCE:-}"
NO_SERVER="${TERMBOT_NO_SERVER:-}"
UNINSTALL=""
KEEP_DATA=""
NODE_MIN_MAJOR=22
NODE_MIN_MINOR=13
NODE_CHANNEL="latest-v24.x"

while [ $# -gt 0 ]; do
  case "$1" in
    --uninstall) UNINSTALL=1 ;;
    --keep-data) KEEP_DATA=1 ;;
    --from) SOURCE="$2"; shift ;;
    --server-from) SERVER_SOURCE="$2"; shift ;;
    --version) VERSION="$2"; shift ;;
    --source) FROM_SOURCE=1 ;;
    --no-server) NO_SERVER=1 ;;
    -h|--help) sed -n '2,26p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "termbot installer: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

MARK="# added by the termBot installer"
PROFILES="$HOME/.profile $HOME/.bashrc $HOME/.bash_profile $HOME/.zshrc $HOME/.zprofile"

stop_server() {
  if [ -x "$ROOT/bin/termbot" ]; then "$ROOT/bin/termbot" server stop >/dev/null 2>&1 || true; fi
  if [ -f "$ROOT/run/server.json" ]; then
    pid=$(sed -n 's/.*"pid":\([0-9]*\).*/\1/p' "$ROOT/run/server.json")
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    rm -f "$ROOT/run/server.json"
  fi
}

if [ -n "$UNINSTALL" ]; then
  say "Uninstalling termBot from $ROOT"
  stop_server
  for f in $PROFILES "$HOME/.config/fish/conf.d/termbot.fish"; do
    [ -f "$f" ] || continue
    if grep -q "$MARK" "$f" 2>/dev/null; then
      grep -v "$MARK" "$f" > "$f.termbot-tmp" && cat "$f.termbot-tmp" > "$f" && rm -f "$f.termbot-tmp"
    fi
  done
  rm -f "$HOME/.config/fish/conf.d/termbot.fish"
  if [ -d "$ROOT" ]; then
    if [ -n "$KEEP_DATA" ] && [ -d "$ROOT/data" ]; then
      find "$ROOT" -mindepth 1 -maxdepth 1 ! -name data -exec rm -rf {} +
      say "Kept your data in $ROOT/data"
    else
      rm -rf "$ROOT"
    fi
  fi
  say "termBot is uninstalled. Your termBot settings in ~/.config/termbot were left alone."
  exit 0
fi

# ---- platform ----
case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) die "Unsupported system $(uname -s). On Windows use install.ps1." ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  arm64|aarch64) ARCH=arm64 ;;
  *) die "Unsupported CPU $(uname -m)." ;;
esac
have tar || die "tar is required."

mkdir -p "$ROOT/bin" "$ROOT/logs" "$ROOT/run" "$ROOT/data"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/termbot-install.XXXXXX")
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

# ---- GitHub auth (never printed, only in a 0600 header file) ----
TOKEN="${TERMBOT_GITHUB_TOKEN:-${GITHUB_TOKEN:-${GH_TOKEN:-}}}"
if [ -z "$TOKEN" ] && have gh; then TOKEN=$(gh auth token 2>/dev/null || true); fi
HDR="$TMP/auth.hdr"
( umask 077; : > "$HDR"; if [ -n "$TOKEN" ]; then printf 'Authorization: Bearer %s\n' "$TOKEN" > "$HDR"; fi )
fetch() { # url dest [accept]
  if have curl; then curl -fsSL -H "@$HDR" -H "Accept: ${3:-application/vnd.github+json}" -o "$2" "$1"
  elif have wget; then wget -q --header="$(cat "$HDR")" --header="Accept: ${3:-application/vnd.github+json}" -O "$2" "$1"
  else die "curl or wget is required."; fi
}
fetch_public() { if have curl; then curl -fsSL -o "$2" "$1"; else wget -q -O "$2" "$1"; fi; }

gh_asset_id() { # release.json asset_name
  tr ',' '\n' < "$1" | sed '/^[[:space:]]*$/d' | grep -B4 "\"name\": *\"$2\"" | sed -n 's/.*"id": *\([0-9]*\).*/\1/p' | tail -1
}

sha256_file() { # file -> hex digest
  if have sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif have shasum; then shasum -a 256 "$1" | awk '{print $1}'
  elif have openssl; then openssl dgst -sha256 "$1" | awk '{print $NF}'
  else die "sha256sum, shasum, or openssl is required to verify checksums."; fi
}

verify_manifest_js() { # runtime manifest.json manifest.json.sig archive asset_name keys_csv
  "$1" -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const [mfPath, sfPath, archivePath, assetName, keysCsv] = process.argv.slice(1);
const keys = keysCsv.split(",").map((k) => k.trim()).filter(Boolean);
const fail = (m) => { console.error(m); process.exit(1); };
if (!keys.length) fail("no trusted release public keys configured");
const bytes = fs.readFileSync(mfPath);
let sig;
try { sig = JSON.parse(fs.readFileSync(sfPath, "utf8")); } catch { fail("manifest.json.sig is not valid JSON"); }
if (!sig || sig.alg !== "ed25519" || typeof sig.keyId !== "string" || typeof sig.sig !== "string") {
  fail("manifest.json.sig has an unknown format");
}
const key = keys.find((k) => crypto.createHash("sha256").update(Buffer.from(k, "base64")).digest("hex").slice(0, 16) === sig.keyId);
if (!key) fail(`release is signed with an unknown key (${sig.keyId})`);
let ok = false;
try {
  ok = crypto.verify(null, bytes, crypto.createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }), Buffer.from(sig.sig, "base64"));
} catch { ok = false; }
if (!ok) fail("Ed25519 signature does not match manifest.json");
let m;
try { m = JSON.parse(bytes.toString("utf8")); } catch { fail("manifest.json is not valid JSON"); }
if (m.schema !== 1 || m.product !== "termbot" || !Array.isArray(m.assets)) fail(`manifest is invalid or for product ${m && m.product}`);
const a = m.assets.find((x) => x && x.name === assetName);
if (!a) fail(`${assetName} is not listed in the signed manifest`);
const buf = fs.readFileSync(archivePath);
const gotHash = crypto.createHash("sha256").update(buf).digest("hex");
if (buf.length !== a.size || gotHash !== a.sha256) fail(`${assetName} does not match the signed manifest`);
process.stdout.write(sig.keyId);
' "$2" "$3" "$4" "$5" "$6"
}

verify_manifest_openssl() { # manifest.json manifest.json.sig archive asset_name keys_csv
  have openssl || return 2
  have base64 || return 2
  mf="$1"; sf="$2"; archive="$3"; aname="$4"; keys_csv="$5"
  # Check OpenSSL supports Ed25519 rawin verification (GNU/Linux OpenSSL 1.1.1+ / 3.x; LibreSSL returns non-zero)
  openssl pkeyutl -help 2>&1 | grep -q -- '-rawin' || return 2
  sig_key_id=$(sed -n 's/.*"keyId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$sf" | head -1)
  sig_b64=$(sed -n 's/.*"sig"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$sf" | head -1)
  [ -n "$sig_key_id" ] && [ -n "$sig_b64" ] || die "manifest.json.sig has an unknown format."
  matched_key=""
  old_ifs=$IFS; IFS=','
  for k in $keys_csv; do
    k=$(printf '%s' "$k" | tr -d ' \t\r\n')
    [ -n "$k" ] || continue
    printf '%s' "$k" | openssl base64 -d -A > "$TMP/pub.der" 2>/dev/null || continue
    kid=$(sha256_file "$TMP/pub.der" | cut -c1-16)
    if [ "$kid" = "$sig_key_id" ]; then matched_key="$k"; break; fi
  done
  IFS=$old_ifs
  [ -n "$matched_key" ] || die "Release is signed with an unknown key ($sig_key_id)."
  {
    echo "-----BEGIN PUBLIC KEY-----"
    printf '%s\n' "$matched_key" | fold -w 64
    echo "-----END PUBLIC KEY-----"
  } > "$TMP/pub.pem"
  printf '%s' "$sig_b64" | openssl base64 -d -A > "$TMP/manifest.sig.bin" 2>/dev/null || die "Invalid base64 in manifest.json.sig."
  openssl pkeyutl -verify -pubin -inkey "$TMP/pub.pem" -rawin -in "$mf" -sigfile "$TMP/manifest.sig.bin" >/dev/null 2>&1 \
    || die "Ed25519 signature does not match manifest.json."
  grep -q '"product"[[:space:]]*:[[:space:]]*"termbot"' "$mf" || die "Signed manifest is not for termbot."
  got_hash=$(sha256_file "$archive")
  grep -q "\"name\"[[:space:]]*:[[:space:]]*\"$aname\"" "$mf" || die "$aname is not listed in the signed manifest."
  grep -q "\"sha256\"[[:space:]]*:[[:space:]]*\"$got_hash\"" "$mf" || die "$aname SHA-256 does not match the signed manifest."
  printf '%s' "$sig_key_id"
  return 0
}

verify_binary_archive() { # archive_path asset_name meta_dir
  arch_p="$1"; aname="$2"; mdir="$3"
  all_keys="$RELEASE_PUBKEYS"
  if [ -n "${TERMBOT_UPDATE_TRUSTED_KEYS:-}" ]; then
    all_keys="${all_keys:+${all_keys},}${TERMBOT_UPDATE_TRUSTED_KEYS}"
  fi

  # 1. Verify SHA256SUMS unconditionally when present.
  if [ -n "$mdir" ] && [ -f "$mdir/SHA256SUMS" ]; then
    expected=$(awk -v f="$aname" '$2 == f { print $1; exit }' "$mdir/SHA256SUMS")
    if [ -n "$expected" ]; then
      got=$(sha256_file "$arch_p")
      [ "$got" = "$expected" ] || die "Checksum mismatch for $aname (expected $expected, got $got)."
      say "Verified $aname checksum (SHA256SUMS)"
    fi
  fi

  # 2. Verify signed manifest.json + manifest.json.sig when present (never execute an unverified binary).
  if [ -n "$mdir" ] && [ -f "$mdir/manifest.json" ] && [ -f "$mdir/manifest.json.sig" ]; then
    sig_kid=""
    if have node; then
      sig_kid=$(verify_manifest_js node "$mdir/manifest.json" "$mdir/manifest.json.sig" "$arch_p" "$aname" "$all_keys") \
        || die "Release signature verification failed."
      say "Verified $aname Ed25519 signature (key $sig_kid)"
    elif have bun; then
      sig_kid=$(verify_manifest_js bun "$mdir/manifest.json" "$mdir/manifest.json.sig" "$arch_p" "$aname" "$all_keys") \
        || die "Release signature verification failed."
      say "Verified $aname Ed25519 signature (key $sig_kid)"
    else
      rc=0
      sig_kid=$(verify_manifest_openssl "$mdir/manifest.json" "$mdir/manifest.json.sig" "$arch_p" "$aname" "$all_keys") || rc=$?
      if [ "$rc" -eq 0 ]; then
        say "Verified $aname Ed25519 signature (key $sig_kid)"
      elif [ "$rc" -eq 2 ]; then
        # No Ed25519 tool installed (e.g., macOS without Node/Bun): still verify archive hash against manifest.json.
        got=$(sha256_file "$arch_p")
        grep -q "\"sha256\"[[:space:]]*:[[:space:]]*\"$got\"" "$mdir/manifest.json" \
          || die "$aname SHA-256 does not match manifest.json."
        if [ "${TERMBOT_REQUIRE_SIGNATURE:-}" = "1" ]; then
          die "Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1) but node, bun, or OpenSSL with Ed25519 is not available."
        fi
        warn "Verified SHA-256 checksum for $aname, but no Ed25519 verifier (node, bun, or OpenSSL 1.1.1+) was found to check manifest.json.sig."
      else
        die "Release signature verification failed."
      fi
    fi
  fi
}

# extract <archive|dir> <dest>: dest gets the archive's single top folder (or the dir) contents
extract() {
  src="$1"; dest="$2"; rm -rf "$dest"; mkdir -p "$dest"
  if [ -d "$src" ]; then
    (cd "$src" && tar -cf - --exclude=node_modules --exclude=./data --exclude=./dist --exclude=./release --exclude=./.tmp .) | (cd "$dest" && tar -xf -)
    return
  fi
  x="$TMP/x.$$"; rm -rf "$x"; mkdir -p "$x"
  case "$src" in
    *.zip) if have unzip; then unzip -q "$src" -d "$x"; elif have python3; then python3 -m zipfile -e "$src" "$x"; else die "unzip or python3 is needed for $src"; fi ;;
    *) tar -xzf "$src" -C "$x" ;;
  esac
  n=$(find "$x" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')
  if [ "$n" = 1 ] && [ -d "$(find "$x" -mindepth 1 -maxdepth 1)" ]; then top=$(find "$x" -mindepth 1 -maxdepth 1); else top="$x"; fi
  (cd "$top" && tar -cf - .) | (cd "$dest" && tar -xf -)
  rm -rf "$x"
}

local_or_download() { # source repo ref name -> path to a file or dir
  s="$1"
  case "$s" in
    http://*|https://*) f="$TMP/$4.$(echo "$s" | sed 's/.*\.\(zip\|tgz\|tar\.gz\)$/\1/;t;s/.*/tar.gz/')"; fetch_public "$s" "$f" || fetch "$s" "$f" application/octet-stream; echo "$f" ;;
    "") f="$TMP/$4.tar.gz"; fetch "https://api.github.com/repos/$2/tarball/$3" "$f" || die "Couldn't download $2@$3. It is private: set GITHUB_TOKEN or run 'gh auth login'."; echo "$f" ;;
    *) [ -e "$s" ] || die "Not found: $s"; (cd "$(dirname "$s")" && echo "$(pwd)/$(basename "$s")") ;;
  esac
}

swap_in() { # new_dir target_dir
  rm -rf "$2.old"; [ -d "$2" ] && mv "$2" "$2.old"; mv "$1" "$2"; rm -rf "$2.old"
}

write_shim() { # command...
  { echo '#!/bin/sh'; echo "# termBot launcher $MARK"; echo "export TERMBOT_ROOT=\"$ROOT\""; printf 'exec %s "$@"\n' "$1"; } > "$ROOT/bin/termbot.new"
  chmod 755 "$ROOT/bin/termbot.new"; mv "$ROOT/bin/termbot.new" "$ROOT/bin/termbot"
}

macos_sign_installed() {
  [ "$OS" = darwin ] || return 0
  if have xattr; then
    xattr -dr com.apple.quarantine "$ROOT/app" 2>/dev/null || true
    [ -d "$ROOT/server" ] && xattr -dr com.apple.quarantine "$ROOT/server" 2>/dev/null || true
  fi
  if have codesign; then
    codesign --force --sign - --identifier dev.maastor.termbot "$ROOT/app/bin/termbot" >/dev/null 2>&1 \
      || warn "codesign failed for $ROOT/app/bin/termbot"
    if [ -x "$ROOT/server/maestro" ]; then
      codesign --force --sign - --identifier dev.maastor.maestro "$ROOT/server/maestro" >/dev/null 2>&1 \
        || warn "codesign failed for $ROOT/server/maestro"
    fi
  fi
}

INSTALLED=""
KIND=""
stop_server

# ---- 1. prebuilt binaries (no Node needed) ----
asset="termbot-$OS-$ARCH.tar.gz"
FROM_BINARY=""
META_DIR=""
if [ -n "$SOURCE" ] && [ -d "$SOURCE" ] && [ -f "$SOURCE/$asset" ]; then
  FROM_BINARY="$SOURCE/$asset"
  META_DIR=$(cd "$SOURCE" && pwd)
else
  case "$SOURCE" in *-"$OS"-"$ARCH".tar.gz) FROM_BINARY="$SOURCE" ;; esac
fi

if [ -z "$FROM_SOURCE" ] && { [ -n "$FROM_BINARY" ] || [ -z "$SOURCE" ]; }; then
  arch_file=""
  if [ -n "$FROM_BINARY" ]; then
    arch_file=$(local_or_download "$FROM_BINARY" "" "" bin)
    if [ -z "$META_DIR" ] && [ -f "$arch_file" ]; then
      case "$FROM_BINARY" in http://*|https://*) ;; *) META_DIR=$(dirname "$arch_file") ;; esac
    fi
  else
    say "Looking for the termBot $VERSION release for $OS-$ARCH"
    if [ "$VERSION" = latest ]; then rel="https://api.github.com/repos/$REPO/releases/latest"; else rel="https://api.github.com/repos/$REPO/releases/tags/$VERSION"; fi
    if fetch "$rel" "$TMP/release.json" 2>/dev/null; then
      id=$(gh_asset_id "$TMP/release.json" "$asset")
      if [ -n "$id" ]; then
        mkdir -p "$TMP/rel"
        META_DIR="$TMP/rel"
        say "Downloading $asset"
        fetch "https://api.github.com/repos/$REPO/releases/assets/$id" "$TMP/rel/$asset" application/octet-stream && arch_file="$TMP/rel/$asset"
        for meta in SHA256SUMS manifest.json manifest.json.sig; do
          mid=$(gh_asset_id "$TMP/release.json" "$meta")
          if [ -n "$mid" ]; then
            fetch "https://api.github.com/repos/$REPO/releases/assets/$mid" "$TMP/rel/$meta" application/octet-stream 2>/dev/null || true
          fi
        done
      fi
    fi
    [ -n "$arch_file" ] || warn "No prebuilt $asset found; installing from source instead (needs Node.js 22.13+ or downloads it)."
  fi
  if [ -n "$arch_file" ]; then
    verify_binary_archive "$arch_file" "$asset" "$META_DIR"
    extract "$arch_file" "$TMP/bin-new"
    [ -x "$TMP/bin-new/bin/termbot" ] || die "$arch_file is not a termBot release archive."
    mkdir -p "$TMP/app-new"; cp -R "$TMP/bin-new/." "$TMP/app-new/"; rm -rf "$TMP/app-new/server"
    swap_in "$TMP/app-new" "$ROOT/app"
    if [ -d "$TMP/bin-new/server" ] && [ -z "$NO_SERVER" ]; then swap_in "$TMP/bin-new/server" "$ROOT/server"; fi
    macos_sign_installed
    write_shim "\"$ROOT/app/bin/termbot\""
    INSTALLED=$("$ROOT/app/bin/termbot" --version)
    KIND=binary
  fi
fi

# ---- 2. from source / npm tarball (needs Node) ----
if [ -z "$INSTALLED" ]; then
  NODE=""
  if have node; then
    v=$(node -p 'process.versions.node' 2>/dev/null || echo 0.0.0)
    maj=${v%%.*}; rest=${v#*.}; min=${rest%%.*}
    if [ "$maj" -gt "$NODE_MIN_MAJOR" ] || { [ "$maj" -eq "$NODE_MIN_MAJOR" ] && [ "$min" -ge "$NODE_MIN_MINOR" ]; }; then NODE=$(command -v node); fi
  fi
  if [ -z "$NODE" ] && [ -x "$ROOT/node/bin/node" ]; then NODE="$ROOT/node/bin/node"; fi
  if [ -z "$NODE" ]; then
    say "Node.js $NODE_MIN_MAJOR.$NODE_MIN_MINOR+ not found: installing a private copy in $ROOT/node"
    base="https://nodejs.org/dist/$NODE_CHANNEL"
    fetch_public "$base/SHASUMS256.txt" "$TMP/SHASUMS256.txt" || die "Couldn't reach nodejs.org."
    file=$(grep " node-v[0-9.]*-$OS-$ARCH.tar.gz\$" "$TMP/SHASUMS256.txt" | awk '{print $2}')
    sum=$(grep " $file\$" "$TMP/SHASUMS256.txt" | awk '{print $1}')
    fetch_public "$base/$file" "$TMP/$file"
    got=$(sha256_file "$TMP/$file")
    [ "$got" = "$sum" ] || die "Node.js download failed its checksum."
    extract "$TMP/$file" "$TMP/node-new"; swap_in "$TMP/node-new" "$ROOT/node"
    NODE="$ROOT/node/bin/node"
  fi
  NODE_DIR=$(dirname "$NODE")
  PATH="$NODE_DIR:$PATH"; export PATH
  NPM="$NODE_DIR/npm"; [ -x "$NPM" ] || NPM=npm
  say "Using Node $("$NODE" -v) ($NODE)"

  src=$(local_or_download "$SOURCE" "$REPO" "${TERMBOT_REF:-main}" termbot)
  case "$src" in
    *.tgz) tgz="$src" ;;
    *)
      say "Building termBot from source"
      extract "$src" "$TMP/termbot-src"
      (cd "$TMP/termbot-src" && "$NPM" ci --no-audit --no-fund --loglevel=error >/dev/null && "$NPM" pack --silent --pack-destination "$TMP" >/dev/null)
      tgz=$(ls "$TMP"/termbot-*.tgz | head -1) ;;
  esac
  say "Installing termBot"
  rm -rf "$TMP/app-new"
  "$NPM" install -g --prefix "$TMP/app-new" --no-audit --no-fund --loglevel=error "$tgz" >/dev/null
  swap_in "$TMP/app-new" "$ROOT/app"
  write_shim "\"$NODE\" \"$ROOT/app/lib/node_modules/termbot/bin/termbot.js\""
  INSTALLED=$("$ROOT/bin/termbot" --version)
  KIND=source

  if [ -z "$NO_SERVER" ]; then
    ssrc=$(local_or_download "$SERVER_SOURCE" "$SERVER_REPO" "$SERVER_REF" server)
    say "Building the Maestro server (a minute or two)"
    extract "$ssrc" "$TMP/server-new"
    (cd "$TMP/server-new" && "$NPM" ci --no-audit --no-fund --loglevel=error >/dev/null && "$NPM" run build --silent >/dev/null) || die "The server build failed. Re-run with --no-server to install only the client."
    rm -rf "$TMP/server-new/.git"
    swap_in "$TMP/server-new" "$ROOT/server"
  fi
fi

# ---- PATH ----
case ":$PATH:" in *":$ROOT/bin:"*) ON_PATH=1 ;; *) ON_PATH="" ;; esac
if [ -z "${TERMBOT_NO_MODIFY_PATH:-}" ]; then
  line="export PATH=\"$ROOT/bin:\$PATH\" $MARK"
  touched=""
  for f in $PROFILES; do
    case "$f" in */.profile) ;; *) [ -f "$f" ] || continue ;; esac
    grep -q "$MARK" "$f" 2>/dev/null && { touched=1; continue; }
    printf '\n%s\n' "$line" >> "$f"; touched=1
  done
  if [ -d "$HOME/.config/fish" ]; then mkdir -p "$HOME/.config/fish/conf.d"; echo "fish_add_path \"$ROOT/bin\" $MARK" > "$HOME/.config/fish/conf.d/termbot.fish"; fi
fi

server_ref="${SERVER_SOURCE:-$SERVER_REPO@$SERVER_REF}"
[ "$KIND" = binary ] && server_ref="release $(basename "${FROM_BINARY:-$asset}")"
server_ver=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT/server/package.json" 2>/dev/null | head -1)
cat > "$ROOT/install.json" <<JSON
{ "version": "$INSTALLED", "kind": "$KIND", "installedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "os": "$OS", "arch": "$ARCH", "server": { "version": "${server_ver:-}", "ref": "$server_ref" } }
JSON

say "termBot $INSTALLED installed ($KIND) in $ROOT"
if [ -n "$ON_PATH" ]; then echo "Run: termbot"
else echo "Open a new terminal and run: termbot    (or now: export PATH=\"$ROOT/bin:\$PATH\" && termbot)"; fi
echo "It starts the server in the background when needed; 'termbot server stop' stops it. Update later with: termbot update."
