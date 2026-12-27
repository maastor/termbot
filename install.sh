#!/bin/sh
# termBot installer for macOS and Linux. Installs termBot and the Maestro server into ~/.termbot
# and puts `termbot` on your PATH. Safe to re-run: it upgrades in place and keeps your data.
#
#   curl -fsSL https://raw.githubusercontent.com/maastor/termbot/main/install.sh | sh
#   sh install.sh --uninstall [--keep-data]
#
# Private forks: set GITHUB_TOKEN (or TERMBOT_GITHUB_TOKEN / GH_TOKEN), or sign in with `gh auth login`.
# Tokens are only sent to api.github.com / github.com and are never printed or saved.
#
# Options (flags or environment):
#   --uninstall              remove termBot (stops the server, removes ~/.termbot and the PATH line)
#   --keep-data              with --uninstall: keep ~/.termbot/data (your bots and chats)
#   --from <file|dir|url>    TERMBOT_SOURCE: a signed release folder, release archive (termbot-<os>-<arch>.tar.gz),
#                            an npm pack tarball (termbot-x.y.z.tgz), a source zip/tarball, or a checkout
#   --server-from <...>      TERMBOT_SERVER_SOURCE: Maestro source zip/tarball/checkout
#   --version <tag>          TERMBOT_VERSION: release tag (default: latest)
#   --source                 TERMBOT_FROM_SOURCE=1: skip the prebuilt binaries
#   --no-server              TERMBOT_NO_SERVER=1: client only (set 0 to restore the bundled server)
#   --allow-unsigned         TERMBOT_ALLOW_UNSIGNED=1: allow SHA-256-only / unsigned archives
#                            when manifest.json.sig or an Ed25519 verifier is unavailable
#   TERMBOT_ROOT             install folder (default ~/.termbot)
#   TERMBOT_NO_MODIFY_PATH=1 don't edit shell profiles
#   TERMBOT_REQUIRE_SIGNATURE=1 require a verified Ed25519 release signature (overrides --allow-unsigned)
set -eu
NPM_CONFIG_UPDATE_NOTIFIER=false; export NPM_CONFIG_UPDATE_NOTIFIER

REPO="${TERMBOT_REPO:-maastor/termbot}"
SERVER_REPO="${TERMBOT_SERVER_REPO:-maastor/maestro}"
# Default Maestro source ref for --source installs (server.compat.json; `npm run pin` updates it). TERMBOT_SERVER_REF overrides.
DEFAULT_SERVER_REF="main"
SERVER_REF="${TERMBOT_SERVER_REF:-$DEFAULT_SERVER_REF}"
# Trusted release keys (base64 SPKI, comma separated). scripts/release/keygen.mjs --install keeps this in step with src/update/keys.ts.
RELEASE_PUBKEYS="MCowBQYDK2VwAyEADKByr4qleMgprr2Ca0LTWVZH6nYIM3kMUbyu8Vkk7Ow="
ROOT="${TERMBOT_ROOT:-$HOME/.termbot}"
SOURCE="${TERMBOT_SOURCE:-}"
SERVER_SOURCE="${TERMBOT_SERVER_SOURCE:-}"
VERSION="${TERMBOT_VERSION:-latest}"
FROM_SOURCE="${TERMBOT_FROM_SOURCE:-}"
NO_SERVER="${TERMBOT_NO_SERVER:-}"
ALLOW_UNSIGNED="${TERMBOT_ALLOW_UNSIGNED:-}"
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
    --allow-unsigned) ALLOW_UNSIGNED=1 ;;
    -h|--help) sed -n '2,24p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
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

mkdir -p "$ROOT"
ROOT=$(cd "$ROOT" && pwd)
LOCK="$ROOT/update.lock"
claim_lock() {
  (set -C; printf '{"pid":%s,"startedAt":%s000}\n' "$$" "$(date +%s)" > "$LOCK") 2>/dev/null
}
if ! claim_lock; then
  owner=$(sed -n 's/.*"pid":[ ]*\([0-9][0-9]*\).*/\1/p' "$LOCK" 2>/dev/null || true)
  if [ -z "$owner" ] || kill -0 "$owner" 2>/dev/null; then die "Another install or update is in progress ($LOCK)."; fi
  rm -f "$LOCK"
  claim_lock || die "Could not acquire $LOCK."
fi
trap 'rm -f "$LOCK"' EXIT
trap 'exit 1' HUP INT TERM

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
TMP=$(mktemp -d "$ROOT/.install.XXXXXX")
BACKUP="$TMP/backup"
PROMOTED=""
STOPPED=""
STARTING=""
COMMITTED=""
cleanup() {
  set +e
  recovery_failed=""
  if [ -z "$COMMITTED" ]; then
    if [ -n "$STARTING" ]; then "$ROOT/bin/termbot" server stop >/dev/null 2>&1 || warn "Could not stop the replacement server."; fi
    for name in $PROMOTED; do mv "$ROOT/$name" "$TMP/failed/$name" || recovery_failed=1; done
    for name in app server install.json bin/termbot; do
      if [ -e "$BACKUP/$name" ]; then mv "$BACKUP/$name" "$ROOT/$name" || recovery_failed=1; fi
    done
    for name in previous staging update-state.json; do
      if [ -e "$TMP/old-$name" ]; then mv "$TMP/old-$name" "$ROOT/$name" || recovery_failed=1; fi
    done
    if [ -n "$STOPPED" ] && [ -z "$recovery_failed" ]; then
      "$ROOT/bin/termbot" server start && "$ROOT/bin/termbot" server status || warn "Previous files restored, but the server failed to restart. Check termbot server logs."
    fi
  fi
  if [ -n "$recovery_failed" ]; then warn "Restore incomplete. Kept recovery files in $TMP."
  else rm -rf "$TMP"; fi
  rm -f "$LOCK"
}
trap cleanup EXIT

if [ -z "$NO_SERVER" ] && [ -f "$ROOT/install.json" ]; then
  if grep -Eq '"noServer"[[:space:]]*:[[:space:]]*true' "$ROOT/install.json" ||
    { [ ! -d "$ROOT/server" ] && grep -Eq '"version"[[:space:]]*:[[:space:]]*""' "$ROOT/install.json"; }; then
    NO_SERVER=1
  fi
fi
if [ "$NO_SERVER" = 0 ]; then NO_SERVER=""; fi

# ---- GitHub auth (never printed, only in 0600 temp files) ----
# Explicit env token only upfront; `gh auth token` is only consulted if public download fails (e.g., private fork).
TOKEN="${TERMBOT_GITHUB_TOKEN:-${GITHUB_TOKEN:-${GH_TOKEN:-}}}"
HDR="$TMP/auth.hdr"
WGETRC="$TMP/wget.cfg"
write_auth_files() {
  (
    umask 077
    : > "$HDR"
    : > "$WGETRC"
    if [ -n "$TOKEN" ]; then
      printf 'Authorization: Bearer %s\n' "$TOKEN" > "$HDR"
      printf 'header = Authorization: Bearer %s\n' "$TOKEN" > "$WGETRC"
    fi
  )
}
write_auth_files
enable_gh_token() {
  [ -z "$TOKEN" ] || return 0
  have gh || return 1
  TOKEN=$(gh auth token 2>/dev/null || true)
  [ -n "$TOKEN" ] || return 1
  write_auth_files
  return 0
}

GH_WEB_BASE="https://github.com"
case "${TERMBOT_GITHUB_WEB_BASE:-}" in
  http://127.0.0.1:*|http://localhost:*) GH_WEB_BASE="${TERMBOT_GITHUB_WEB_BASE%/}" ;;
esac

fetch_public() {
  if have curl; then
    case "$1" in
      https://*) curl -fsSL --proto =https --proto-redir =https -o "$2" "$1" ;;
      *) curl -fsSL -o "$2" "$1" ;;
    esac
  elif have wget; then wget -q -O "$2" "$1"
  else die "curl or wget is required."; fi
}
fetch_public_optional() { # url dest -> 0 downloaded, 4 not found (404), 1 error
  rm -f "$2"
  if have curl; then
    case "$1" in
      https://*) code=$(curl -sSL --proto =https --proto-redir =https -w '%{http_code}' -o "$2" "$1") || { rm -f "$2"; return 1; } ;;
      *) code=$(curl -sSL -w '%{http_code}' -o "$2" "$1") || { rm -f "$2"; return 1; } ;;
    esac
    case "$code" in
      200) return 0 ;;
      404) rm -f "$2"; return 4 ;;
      *) rm -f "$2"; return 1 ;;
    esac
  elif have wget; then
    wlog="$TMP/wget-opt.hdr"
    rm -f "$wlog"
    if wget -q --server-response -O "$2" "$1" 2>"$wlog"; then
      rm -f "$wlog"
      return 0
    fi
    rm -f "$2"
    if grep -q 'HTTP/[0-9.]* 404' "$wlog" 2>/dev/null; then rm -f "$wlog"; return 4; fi
    rm -f "$wlog"
    return 1
  else
    die "curl or wget is required."
  fi
}
resolve_public_tag() { # repo version -> prints pinned release tag or returns 1
  if [ "$2" != latest ]; then
    printf '%s' "$2"
    return 0
  fi
  url="$GH_WEB_BASE/$1/releases/latest"
  hdr="$TMP/pub-latest.hdr"
  rm -f "$hdr"
  if have curl; then
    case "$url" in
      https://*) curl -sSI --proto =https --proto-redir =https --max-redirs 0 -D "$hdr" -o /dev/null "$url" 2>/dev/null || true ;;
      *) curl -sSI --max-redirs 0 -D "$hdr" -o /dev/null "$url" 2>/dev/null || true ;;
    esac
  elif have wget; then
    wget -q --spider --max-redirect=0 --server-response "$url" 2>"$hdr" || true
  else
    die "curl or wget is required."
  fi
  loc=$(awk 'tolower($0) ~ /^[[:space:]]*location:[[:space:]]*/ { sub(/^[[:space:]]*[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[[:space:]]*/, ""); sub(/\r$/, ""); print; exit }' "$hdr" 2>/dev/null || true)
  rm -f "$hdr"
  loc="${loc%%\?*}"
  loc="${loc%%#*}"
  loc="${loc%/}"
  case "$loc" in
    */releases/tag/*)
      tag="${loc##*/releases/tag/}"
      case "$tag" in ""|*/*|*[[:space:]]*) return 1 ;; esac
      printf '%s' "$tag"
      return 0
      ;;
    *) return 1 ;;
  esac
}
fetch() { # url dest [accept]
  case "$1" in
    https://api.github.com/*|https://github.com/*) ;;
    *) die "Refusing to send GitHub credentials to unexpected URL: $1" ;;
  esac
  if have curl; then
    curl -fsSL --proto =https --proto-redir =https -H "@$HDR" -H "Accept: ${3:-application/vnd.github+json}" -o "$2" "$1"
  elif have wget; then
    wget --help 2>&1 | grep -q -- '--config' \
      || die "curl is required for authenticated GitHub downloads (installed wget does not support --config)."
    wlog="$TMP/wget.hdr"
    rm -f "$wlog"
    if wget -q --config="$WGETRC" --max-redirect=0 --server-response --header="Accept: ${3:-application/vnd.github+json}" -O "$2" "$1" 2>"$wlog"; then
      rm -f "$wlog"
      return 0
    fi
    loc=$(awk 'tolower($0) ~ /^[[:space:]]*location:[[:space:]]*/ { sub(/^[[:space:]]*[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[[:space:]]*/, ""); sub(/\r$/, ""); print; exit }' "$wlog" 2>/dev/null || true)
    rm -f "$wlog"
    case "$loc" in
      https://*) fetch_public "$loc" "$2" ;;
      *) return 1 ;;
    esac
  else
    die "curl or wget is required."
  fi
}

gh_asset_id() { # release.json asset_name
  tr ',' '\n' < "$1" | sed '/^[[:space:]]*$/d' | grep -B4 "\"name\": *\"$2\"" | sed -n 's/.*"id": *\([0-9]*\).*/\1/p' | tail -1
}

sha256_file() { # file -> hex digest
  if have sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif have shasum; then shasum -a 256 "$1" | awk '{print $1}'
  elif have openssl; then openssl dgst -sha256 "$1" | awk '{print $NF}'
  else die "sha256sum, shasum, or openssl is required to verify checksums."; fi
}

verify_manifest_js() { # runtime manifest.json manifest.json.sig archive asset_name keys_csv expected_version
  "$1" -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const [mfPath, sfPath, archivePath, assetName, keysCsv, expectedVersion] = process.argv.slice(1);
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
if (m.schema !== 1 || m.product !== "termbot" || typeof m.version !== "string" || !Array.isArray(m.assets)) {
  fail(`manifest is invalid or for product ${m && m.product}`);
}
if (expectedVersion && expectedVersion !== "latest") {
  const want = expectedVersion.replace(/^v/, "");
  if (m.version !== want) fail(`signed manifest version (${m.version}) does not match requested version (${want})`);
}
const a = m.assets.find((x) => x && x.name === assetName);
if (!a) fail(`${assetName} is not listed in the signed manifest`);
const buf = fs.readFileSync(archivePath);
const gotHash = crypto.createHash("sha256").update(buf).digest("hex");
if (buf.length !== a.size || gotHash !== a.sha256) fail(`${assetName} does not match the signed manifest`);
process.stdout.write(sig.keyId);
' "$2" "$3" "$4" "$5" "$6" "$7"
}

verify_manifest_fields() { # manifest.json archive asset_name expected_version
  mf="$1"; archive="$2"; aname="$3"; expected_ver="$4"
  got_hash=$(sha256_file "$archive")
  got_size=$(wc -c < "$archive" | tr -d ' \t\r\n')
  use_py=""
  if have python3; then
    py_path=$(command -v python3 2>/dev/null || true)
    # On stock macOS without Xcode Command Line Tools, /usr/bin/python3 is a stub that triggers a GUI dialog and exits 1.
    if [ "$OS" = darwin ] && [ "$py_path" = /usr/bin/python3 ] && ! xcode-select -p >/dev/null 2>&1; then
      py_path=""
    fi
    if [ -n "$py_path" ] && "$py_path" -c 'import json' >/dev/null 2>&1; then
      use_py="$py_path"
    fi
  fi
  if [ -n "$use_py" ]; then
    "$use_py" -c '
import json, sys
mf, aname, got_hash, got_size, exp_ver = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5]
try:
    with open(mf, "r", encoding="utf-8") as f:
        m = json.load(f)
except Exception:
    sys.stderr.write("manifest.json is not valid JSON\n")
    sys.exit(1)
if m.get("schema") != 1 or m.get("product") != "termbot" or not isinstance(m.get("version"), str) or not isinstance(m.get("assets"), list):
    sys.stderr.write("manifest.json has an invalid schema or product\n")
    sys.exit(1)
if exp_ver and exp_ver != "latest":
    want = exp_ver[1:] if exp_ver.startswith("v") else exp_ver
    mv = m["version"]
    if mv != want:
        sys.stderr.write("manifest version (%s) does not match requested version (%s)\n" % (mv, want))
        sys.exit(1)
for a in m["assets"]:
    if isinstance(a, dict) and a.get("name") == aname:
        if a.get("size") != got_size or a.get("sha256") != got_hash:
            sys.stderr.write("%s size/SHA-256 does not match manifest.json\n" % aname)
            sys.exit(1)
        sys.exit(0)
sys.stderr.write("%s is not listed in manifest.json\n" % aname)
sys.exit(1)
' "$mf" "$aname" "$got_hash" "$got_size" "$expected_ver" || return 1
    return 0
  fi

  # Strict awk JSON object parser fallback (no regex wildcards on asset names; matches name, size, sha256 in the SAME asset object).
  want_ver=""
  if [ -n "$expected_ver" ] && [ "$expected_ver" != "latest" ]; then
    want_ver=${expected_ver#v}
  fi
  awk -v aname="$aname" -v ghash="$got_hash" -v gsize="$got_size" -v wver="$want_ver" '
  BEGIN {
    text = ""
  }
  { text = text $0 "\n" }
  END {
    # Validate top-level schema=1, product="termbot", and optional version
    if (text !~ /"schema"[[:space:]]*:[[:space:]]*1([[:space:]]*,|[[:space:]]*\})/) {
      print "manifest.json schema is not 1" > "/dev/stderr"; exit 1
    }
    if (text !~ /"product"[[:space:]]*:[[:space:]]*"termbot"/) {
      print "manifest.json product is not termbot" > "/dev/stderr"; exit 1
    }
    if (wver != "") {
      if (match(text, /"version"[[:space:]]*:[[:space:]]*"[^"]*"/)) {
        v = substr(text, RSTART, RLENGTH)
        sub(/^"version"[[:space:]]*:[[:space:]]*"/, "", v)
        sub(/"$/, "", v)
        if (v != wver) {
          print "manifest version (" v ") does not match requested version (" wver ")" > "/dev/stderr"; exit 1
        }
      } else {
        print "manifest.json missing version" > "/dev/stderr"; exit 1
      }
    }
    if (!match(text, /"assets"[[:space:]]*:[[:space:]]*\[/)) {
      print "manifest.json missing assets array" > "/dev/stderr"; exit 1
    }
    rest = substr(text, RSTART + RLENGTH)
    n = length(rest)
    in_str = 0; esc = 0; depth = 0; obj = ""; matched = 0
    for (i = 1; i <= n; i++) {
      c = substr(rest, i, 1)
      if (in_str) {
        if (depth > 0) obj = obj c
        if (esc) { esc = 0 }
        else if (c == "\\") { esc = 1 }
        else if (c == "\"") { in_str = 0 }
        continue
      }
      if (c == "\"") {
        in_str = 1
        if (depth > 0) obj = obj c
        continue
      }
      if (c == "]" && depth == 0) break
      if (c == "{") {
        depth++
        obj = obj c
        continue
      }
      if (c == "}") {
        obj = obj c
        depth--
        if (depth == 0) {
          # Extract literal name, size, sha256 from this single object
          oname = ""; osha = ""; osize = ""
          if (match(obj, /"name"[[:space:]]*:[[:space:]]*"[^"]*"/)) {
            oname = substr(obj, RSTART, RLENGTH)
            sub(/^"name"[[:space:]]*:[[:space:]]*"/, "", oname)
            sub(/"$/, "", oname)
          }
          if (match(obj, /"sha256"[[:space:]]*:[[:space:]]*"[0-9a-fA-F]+"/)) {
            osha = substr(obj, RSTART, RLENGTH)
            sub(/^"sha256"[[:space:]]*:[[:space:]]*"/, "", osha)
            sub(/"$/, "", osha)
          }
          if (match(obj, /"size"[[:space:]]*:[[:space:]]*[0-9]+/)) {
            osize = substr(obj, RSTART, RLENGTH)
            sub(/^"size"[[:space:]]*:[[:space:]]*/, "", osize)
          }
          if (oname == aname) {
            if (osize == gsize && tolower(osha) == tolower(ghash)) {
              matched = 1
              break
            } else {
              print aname " size/SHA-256 does not match manifest.json" > "/dev/stderr"; exit 1
            }
          }
          obj = ""
        }
        continue
      }
      if (depth > 0) obj = obj c
    }
    if (!matched) {
      print aname " is not listed in manifest.json" > "/dev/stderr"; exit 1
    }
  }' "$mf"
}

HOMEBREW_PREFIXES="${TERMBOT_HOMEBREW_PREFIX:-/opt/homebrew:/usr/local}"

find_js_verifier() {
  if have node; then command -v node; return 0; fi
  old_ifs=$IFS; IFS=':'
  for p in $HOMEBREW_PREFIXES; do
    if [ -n "$p" ] && [ -x "$p/bin/node" ]; then IFS=$old_ifs; printf '%s' "$p/bin/node"; return 0; fi
  done
  IFS=$old_ifs
  if have bun; then command -v bun; return 0; fi
  if [ -x "$HOME/.bun/bin/bun" ]; then printf '%s' "$HOME/.bun/bin/bun"; return 0; fi
  old_ifs=$IFS; IFS=':'
  for p in $HOMEBREW_PREFIXES; do
    if [ -n "$p" ] && [ -x "$p/bin/bun" ]; then IFS=$old_ifs; printf '%s' "$p/bin/bun"; return 0; fi
  done
  IFS=$old_ifs
  return 1
}

find_openssl_ed25519() {
  if have openssl; then
    cand=$(command -v openssl)
    if "$cand" pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
      printf '%s' "$cand"
      return 0
    fi
  fi
  old_ifs=$IFS; IFS=':'
  for p in $HOMEBREW_PREFIXES; do
    [ -n "$p" ] || continue
    for cand in "$p/opt/openssl@3/bin/openssl" "$p/opt/openssl@4/bin/openssl" "$p/bin/openssl"; do
      if [ -x "$cand" ] && "$cand" pkeyutl -help 2>&1 | grep -q -- '-rawin'; then
        IFS=$old_ifs
        printf '%s' "$cand"
        return 0
      fi
    done
  done
  IFS=$old_ifs
  return 1
}

verify_manifest_openssl() { # manifest.json manifest.json.sig archive asset_name keys_csv expected_version
  ossl=$(find_openssl_ed25519) || return 2
  mf="$1"; sf="$2"; archive="$3"; aname="$4"; keys_csv="$5"; expected_ver="$6"
  sig_alg=$(sed -n 's/.*"alg"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$sf" | head -1)
  sig_key_id=$(sed -n 's/.*"keyId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$sf" | head -1)
  sig_b64=$(sed -n 's/.*"sig"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$sf" | head -1)
  [ "$sig_alg" = "ed25519" ] && [ -n "$sig_key_id" ] && [ -n "$sig_b64" ] \
    || die "manifest.json.sig has an unknown format or unsupported algorithm."
  matched_key=""
  old_ifs=$IFS; IFS=','
  for k in $keys_csv; do
    k=$(printf '%s' "$k" | tr -d ' \t\r\n')
    [ -n "$k" ] || continue
    printf '%s' "$k" | "$ossl" base64 -d -A > "$TMP/pub.der" 2>/dev/null || continue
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
  printf '%s' "$sig_b64" | "$ossl" base64 -d -A > "$TMP/manifest.sig.bin" 2>/dev/null || die "Invalid base64 in manifest.json.sig."
  "$ossl" pkeyutl -verify -pubin -inkey "$TMP/pub.pem" -rawin -in "$mf" -sigfile "$TMP/manifest.sig.bin" >/dev/null 2>&1 \
    || die "Ed25519 signature does not match manifest.json."
  verify_manifest_fields "$mf" "$archive" "$aname" "$expected_ver" \
    || die "Signed manifest verification failed for $aname."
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

  # 2. Enforce signed manifest verification (fail closed unless --allow-unsigned / TERMBOT_ALLOW_UNSIGNED=1).
  has_manifest=""
  if [ -n "$mdir" ] && [ -f "$mdir/manifest.json" ] && [ -f "$mdir/manifest.json.sig" ]; then
    has_manifest=1
  fi

  if [ -z "$has_manifest" ]; then
    if [ "${TERMBOT_REQUIRE_SIGNATURE:-}" = "1" ]; then
      die "Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1), but manifest.json and manifest.json.sig were not found."
    fi
    if [ "$ALLOW_UNSIGNED" = "1" ]; then
      warn "No manifest.json + manifest.json.sig found for $aname; continuing without Ed25519 signature verification (--allow-unsigned)."
      return 0
    fi
    die "Refusing to install unsigned binary archive $aname (manifest.json and manifest.json.sig not found). Re-run with --allow-unsigned (or TERMBOT_ALLOW_UNSIGNED=1) for SHA-256-only / unsigned installs."
  fi

  # manifest.json + manifest.json.sig exist: verify Ed25519 signature (never execute an unverified binary).
  sig_kid=""
  js_bin=$(find_js_verifier 2>/dev/null || true)
  if [ -n "$js_bin" ]; then
    sig_kid=$(verify_manifest_js "$js_bin" "$mdir/manifest.json" "$mdir/manifest.json.sig" "$arch_p" "$aname" "$all_keys" "$VERSION") \
      || die "Release signature verification failed."
    say "Verified $aname Ed25519 signature (key $sig_kid)"
  else
    rc=0
    sig_kid=$(verify_manifest_openssl "$mdir/manifest.json" "$mdir/manifest.json.sig" "$arch_p" "$aname" "$all_keys" "$VERSION") || rc=$?
    if [ "$rc" -eq 0 ]; then
      say "Verified $aname Ed25519 signature (key $sig_kid)"
    elif [ "$rc" -eq 2 ]; then
      # No Ed25519 verifier installed (e.g., stock macOS without Node/Bun/OpenSSL 3).
      verify_manifest_fields "$mdir/manifest.json" "$arch_p" "$aname" "$VERSION" \
        || die "$aname does not match manifest.json."
      if [ "${TERMBOT_REQUIRE_SIGNATURE:-}" = "1" ]; then
        die "Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1) but node, bun, or OpenSSL with -rawin is not available."
      fi
      if [ "$ALLOW_UNSIGNED" = "1" ]; then
        warn "Verified SHA-256 checksum for $aname, but no Ed25519 verifier (node, bun, or OpenSSL 1.1.1+) was found to check manifest.json.sig (--allow-unsigned)."
        return 0
      fi
      if [ "$OS" = darwin ]; then
        die "Cannot verify Ed25519 release signature for $aname: no verifier (node, bun, or OpenSSL 3) was found. Install one (e.g. 'brew install openssl@3') and re-run, or run SHA-256-only verification with: curl -fsSL https://raw.githubusercontent.com/$REPO/main/install.sh | sh -s -- --allow-unsigned"
      fi
      die "Cannot verify Ed25519 release signature for $aname: no verifier (node, bun, or OpenSSL 1.1.1+) was found. Install Node.js or OpenSSL 3 and re-run, or run SHA-256-only verification with: curl -fsSL https://raw.githubusercontent.com/$REPO/main/install.sh | sh -s -- --allow-unsigned"
    else
      die "Release signature verification failed."
    fi
  fi
}

# extract <archive|dir> <dest>: dest gets the archive's single top folder (or the dir) contents
extract() {
  src="$1"; dest="$2"; rm -rf "$dest"; mkdir -p "$dest"
  if [ -d "$src" ]; then
    (cd "$src" && tar -cf - --exclude=node_modules --exclude=./data --exclude=./dist --exclude=./release --exclude=./.tmp .) | (cd "$dest" && tar --no-same-owner -xf -)
    return
  fi
  x="$TMP/x.$$"; rm -rf "$x"; mkdir -p "$x"
  case "$src" in
    *.zip) if have unzip; then unzip -q "$src" -d "$x"; elif have python3; then python3 -m zipfile -e "$src" "$x"; else die "unzip or python3 is needed for $src"; fi ;;
    *) tar --no-same-owner -xzf "$src" -C "$x" ;;
  esac
  n=$(find "$x" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')
  if [ "$n" = 1 ] && [ -d "$(find "$x" -mindepth 1 -maxdepth 1)" ]; then top=$(find "$x" -mindepth 1 -maxdepth 1); else top="$x"; fi
  (cd "$top" && tar -cf - .) | (cd "$dest" && tar --no-same-owner -xf -)
  rm -rf "$x"
}

local_or_download() { # source repo ref name -> path to a file or dir
  s="$1"
  case "$s" in
    http://*|https://*)
      case "$s" in
        *.zip|*.tgz) f="$TMP/$4.${s##*.}" ;;
        *) f="$TMP/$4.tar.gz" ;;
      esac
      case "$s" in
        https://api.github.com/*|https://github.com/*)
          fetch_public "$s" "$f" || { enable_gh_token || true; fetch "$s" "$f" application/octet-stream; } || die "Couldn't download $s."
          ;;
        *)
          fetch_public "$s" "$f" || die "Couldn't download $s."
          ;;
      esac
      echo "$f"
      ;;
    "") f="$TMP/$4.tar.gz"; enable_gh_token || true; fetch "https://api.github.com/repos/$2/tarball/$3" "$f" || die "Couldn't download $2@$3. If it is private, set GITHUB_TOKEN or run 'gh auth login'."; echo "$f" ;;
    *) [ -e "$s" ] || die "Not found: $s"; (cd "$(dirname "$s")" && echo "$(pwd)/$(basename "$s")") ;;
  esac
}

swap_in() { # new_dir target_dir
  rm -rf "$2.old"; [ -d "$2" ] && mv "$2" "$2.old"; mv "$1" "$2"; rm -rf "$2.old"
}

sh_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

write_shim() { # cmd [arg...]
  qroot=$(sh_quote "$ROOT")
  {
    echo '#!/bin/sh'
    echo "# termBot launcher $MARK"
    printf 'export TERMBOT_ROOT=%s\n' "$qroot"
    printf 'exec'
    for arg in "$@"; do
      printf ' %s' "$(sh_quote "$arg")"
    done
    printf ' "$@"\n'
  } > "$TMP/launcher"
  chmod 755 "$TMP/launcher"
}

macos_sign_dir() { # app_dir [server_dir]
  [ "$OS" = darwin ] || return 0
  app_d="$1"; srv_d="${2:-}"
  if have xattr; then
    xattr -dr com.apple.quarantine "$app_d" 2>/dev/null || true
    [ -n "$srv_d" ] && [ -d "$srv_d" ] && xattr -dr com.apple.quarantine "$srv_d" 2>/dev/null || true
  fi
  if have codesign; then
    codesign --force --sign - --identifier dev.maastor.termbot "$app_d/bin/termbot" >/dev/null 2>&1 \
      || warn "codesign failed for $app_d/bin/termbot (continuing with build-time ad-hoc signature)"
    if [ -n "$srv_d" ] && [ -x "$srv_d/maestro" ]; then
      codesign --force --sign - --identifier dev.maastor.maestro "$srv_d/maestro" >/dev/null 2>&1 \
        || warn "codesign failed for $srv_d/maestro (continuing with build-time ad-hoc signature)"
    fi
  fi
}

INSTALLED=""
KIND=""

if [ -n "$FROM_SOURCE" ] && [ "${TERMBOT_REQUIRE_SIGNATURE:-}" = "1" ]; then
  die "Refusing --source install when TERMBOT_REQUIRE_SIGNATURE=1 (source builds are not Ed25519-signed)."
fi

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

if [ -z "$FROM_SOURCE" ]; then
  arch_file=""
  if [ -n "$FROM_BINARY" ]; then
    arch_file=$(local_or_download "$FROM_BINARY" "" "" bin)
    if [ -z "$META_DIR" ] && [ -f "$arch_file" ]; then
      case "$FROM_BINARY" in http://*|https://*) ;; *) META_DIR=$(dirname "$arch_file") ;; esac
    fi
  elif [ -n "$SOURCE" ]; then
    if [ "${TERMBOT_REQUIRE_SIGNATURE:-}" = "1" ]; then
      die "Ed25519 signature verification required (TERMBOT_REQUIRE_SIGNATURE=1), but $SOURCE does not contain prebuilt $asset."
    fi
    die "No prebuilt $asset found in $SOURCE. Pass a signed release folder/archive containing $asset, or re-run with --source to explicitly build from unsigned source."
  else
    say "Looking for the termBot $VERSION release for $OS-$ARCH"
    if [ -z "$TOKEN" ]; then
      # Public-first: un-rate-limited direct release URLs over HTTPS (no token, no api.github.com).
      pub_tag=$(resolve_public_tag "$REPO" "$VERSION" || true)
      if [ -n "$pub_tag" ]; then
        mkdir -p "$TMP/rel"
        META_DIR="$TMP/rel"
        say "Downloading $asset ($pub_tag)"
        if fetch_public "$GH_WEB_BASE/$REPO/releases/download/$pub_tag/$asset" "$TMP/rel/$asset" 2>/dev/null; then
          arch_file="$TMP/rel/$asset"
          VERSION="$pub_tag"
          for meta in SHA256SUMS manifest.json manifest.json.sig; do
            rc=0
            fetch_public_optional "$GH_WEB_BASE/$REPO/releases/download/$pub_tag/$meta" "$TMP/rel/$meta" || rc=$?
            if [ "$rc" -ne 0 ] && [ "$rc" -ne 4 ]; then
              die "Failed to download release metadata $meta from $pub_tag."
            fi
          done
        else
          rm -rf "$TMP/rel"
          META_DIR=""
        fi
      fi
      if [ -z "$arch_file" ]; then
        # Public release lookup failed (e.g. private fork): try `gh auth token` before failing.
        enable_gh_token || die "Couldn't download prebuilt $asset for $REPO ($VERSION). If this is a private fork, set GITHUB_TOKEN or run 'gh auth login'; or re-run with --source to build from unsigned source."
      fi
    fi
    if [ -z "$arch_file" ]; then
      if [ "$VERSION" = latest ]; then rel="https://api.github.com/repos/$REPO/releases/latest"; else rel="https://api.github.com/repos/$REPO/releases/tags/$VERSION"; fi
      fetch "$rel" "$TMP/release.json" \
        || die "Couldn't fetch release metadata for $REPO ($VERSION). Re-run with --source to explicitly build from unsigned source (requires Node.js 22.13+)."
      id=$(gh_asset_id "$TMP/release.json" "$asset")
      [ -n "$id" ] \
        || die "No prebuilt $asset found in release $VERSION of $REPO. Re-run with --source to explicitly build from unsigned source (requires Node.js 22.13+)."
      mkdir -p "$TMP/rel"
      META_DIR="$TMP/rel"
      say "Downloading $asset"
      fetch "https://api.github.com/repos/$REPO/releases/assets/$id" "$TMP/rel/$asset" application/octet-stream \
        || die "Failed to download $asset."
      arch_file="$TMP/rel/$asset"
      for meta in SHA256SUMS manifest.json manifest.json.sig; do
        mid=$(gh_asset_id "$TMP/release.json" "$meta")
        if [ -n "$mid" ]; then
          fetch "https://api.github.com/repos/$REPO/releases/assets/$mid" "$TMP/rel/$meta" application/octet-stream \
            || die "Failed to download release metadata $meta."
        fi
      done
    fi
  fi
  [ -n "$arch_file" ] || die "Failed to obtain prebuilt $asset. Re-run with --source to explicitly build from unsigned source."
  verify_binary_archive "$arch_file" "$asset" "$META_DIR"
  extract "$arch_file" "$TMP/app-new"
  [ -x "$TMP/app-new/bin/termbot" ] || die "$arch_file is not a termBot release archive."
  srv_stage=""
  if [ -z "$NO_SERVER" ]; then
    [ -f "$TMP/app-new/server/package.json" ] || die "Missing Maestro server package in $asset."
    srv_stage="$TMP/server-new"
    mv "$TMP/app-new/server" "$srv_stage"
  else rm -rf "$TMP/app-new/server"; fi
  macos_sign_dir "$TMP/app-new" "$srv_stage"
  write_shim "$ROOT/app/bin/termbot"
  INSTALLED=$("$TMP/app-new/bin/termbot" --version) || die "Staged termBot --version failed."
  expected_version="${VERSION#v}"
  if [ "$expected_version" = latest ] && [ -n "$META_DIR" ] && [ -f "$META_DIR/manifest.json" ]; then
    expected_version=$(sed -n 's/.*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$META_DIR/manifest.json" | head -1)
  fi
  [ "$expected_version" = latest ] || [ "$INSTALLED" = "$expected_version" ] || die "Staged version $INSTALLED does not match $expected_version."
  KIND=binary
fi

# ---- 2. from source / npm tarball (needs Node) ----
if [ -z "$INSTALLED" ]; then
  if [ "${TERMBOT_REQUIRE_SIGNATURE:-}" = "1" ]; then
    die "Refusing unsigned source build when TERMBOT_REQUIRE_SIGNATURE=1."
  fi
  if [ -z "$FROM_SOURCE" ]; then
    die "No prebuilt binary was installed. Re-run with --source to explicitly build from unsigned source."
  fi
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
  write_shim "$NODE" "$ROOT/app/lib/node_modules/termbot/bin/termbot.js"
  INSTALLED=$("$NODE" "$TMP/app-new/lib/node_modules/termbot/bin/termbot.js" --version) || die "Staged termBot --version failed."
  KIND=source

  if [ -z "$NO_SERVER" ]; then
    ssrc=$(local_or_download "$SERVER_SOURCE" "$SERVER_REPO" "$SERVER_REF" server)
    say "Building the Maestro server (a minute or two)"
    extract "$ssrc" "$TMP/server-new"
    (cd "$TMP/server-new" && "$NPM" ci --no-audit --no-fund --loglevel=error >/dev/null && "$NPM" run build --silent >/dev/null) || die "The server build failed. Re-run with --no-server to install only the client."
    rm -rf "$TMP/server-new/.git"
    [ -f "$TMP/server-new/dist/server/index.js" ] || die "Missing built Maestro server entry point."
  fi
fi

printf '%s\n' "$INSTALLED" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$' || die "Invalid staged version: $INSTALLED."
server_ref=""
server_ver=""
client_only=true
if [ -z "$NO_SERVER" ]; then
  client_only=false
  server_ref="${SERVER_SOURCE:-$SERVER_REPO@$SERVER_REF}"
  if [ "$KIND" = binary ]; then server_ref="release $asset"; fi
  server_ref=$(printf '%s' "$server_ref" | sed 's/\\/\\\\/g; s/"/\\"/g')
  pkg="$TMP/server-new/package.json"
  grep -Eq '"name"[[:space:]]*:[[:space:]]*"(maestro|local-grokbot)"' "$pkg" || die "Invalid Maestro server package."
  server_ver=$(sed -n 's/.*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$pkg" | head -1)
  [ -n "$server_ver" ] || die "Missing staged server version."
fi
cat > "$TMP/install.json" <<JSON
{ "version": "$INSTALLED", "kind": "$KIND", "installedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)", "os": "$OS", "arch": "$ARCH", "noServer": $client_only, "server": { "version": "$server_ver", "ref": "$server_ref" } }
JSON

mkdir -p "$BACKUP/bin" "$TMP/failed/bin"
if [ -f "$ROOT/run/server.json" ]; then
  [ -x "$ROOT/bin/termbot" ] || die "Cannot check the running server without its launcher."
  result=0
  status=$("$ROOT/bin/termbot" server status) || result=$?
  case "$status" in
    "running at "*)
      port=$(sed -n 's/.*"port":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$ROOT/run/server.json")
      data_dir=$(sed -n 's/.*"dataDir":[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/run/server.json")
      if [ -n "$port" ]; then export TERMBOT_SERVER_PORT="$port"; fi
      if [ -n "$data_dir" ]; then export TERMBOT_SERVER_DATA="$data_dir"; fi
      "$ROOT/bin/termbot" server stop || die "Could not stop the running server."
      STOPPED=1 ;;
    stopped*) ;;
    *) die "Could not determine server status (exit $result): $status" ;;
  esac
fi
for name in app server install.json bin/termbot; do
  if [ -e "$ROOT/$name" ]; then mv "$ROOT/$name" "$BACKUP/$name"; fi
done
promote() {
  mv "$TMP/$1" "$ROOT/$2"
  PROMOTED="$2 $PROMOTED"
}
promote app-new app
if [ -z "$NO_SERVER" ]; then promote server-new server; fi
promote install.json install.json
promote launcher bin/termbot
if [ -n "$STOPPED" ] && [ -z "$NO_SERVER" ]; then
  STARTING=1
  "$ROOT/bin/termbot" server start && "$ROOT/bin/termbot" server status || die "Replacement server failed. Restoring the previous installation."
fi
for name in staging update-state.json; do
  if [ -e "$ROOT/$name" ]; then mv "$ROOT/$name" "$TMP/old-$name"; fi
done
if [ -f "$BACKUP/install.json" ] && [ -d "$BACKUP/app" ]; then
  if [ -d "$ROOT/previous" ]; then mv "$ROOT/previous" "$TMP/old-previous"; fi
  mv "$BACKUP" "$ROOT/previous"
fi
COMMITTED=1

# ---- PATH ----
case ":$PATH:" in *":$ROOT/bin:"*) ON_PATH=1 ;; *) ON_PATH="" ;; esac
if [ -z "${TERMBOT_NO_MODIFY_PATH:-}" ]; then
  line="export PATH=\"$ROOT/bin:\$PATH\" $MARK"
  want_zshrc=""
  case "$OS:${SHELL:-}" in darwin:*|*:*/zsh) want_zshrc=1 ;; esac
  touched=""
  for f in $PROFILES; do
    case "$f" in
      */.profile) ;;
      */.zshrc) [ -f "$f" ] || [ -n "$want_zshrc" ] || continue ;;
      *) [ -f "$f" ] || continue ;;
    esac
    grep -q "$MARK" "$f" 2>/dev/null && { touched=1; continue; }
    printf '\n%s\n' "$line" >> "$f"; touched=1
  done
  if [ -d "$HOME/.config/fish" ]; then mkdir -p "$HOME/.config/fish/conf.d"; echo "fish_add_path \"$ROOT/bin\" $MARK" > "$HOME/.config/fish/conf.d/termbot.fish"; fi
fi

say "termBot $INSTALLED installed ($KIND) in $ROOT"
if [ -n "$ON_PATH" ]; then echo "Run: termbot"
else echo "Open a new terminal and run: termbot"; fi
echo "Update later with: termbot update"
