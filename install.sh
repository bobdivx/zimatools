#!/usr/bin/env bash
# ZimaTools — one-line installer for ZimaOS (native systemd-sysext module).
#
#   curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash
#
# Downloads the latest published ZimaTools module release (tag `module-v*`) from GitHub,
# verifies its SHA-256, installs it with `zpkg install --force` and (re)starts the service.
# Existing data in /DATA/AppData/zimatools (or your ZIMATOOLS_DATA_DIR override) is kept.
#
# Options:
#   --version <tag>   install a specific release tag (e.g. module-v0.2.0)
#   --file <path>     install a local zimatools.raw instead of downloading
#   --uninstall       stop and remove the module (data is kept)
#   --help
set -Eeuo pipefail

REPO="${ZIMATOOLS_REPO:-bobdivx/zimatools}"
NAME=zimatools
PORT="${ZIMATOOLS_PORT:-8484}"
TAG=""
LOCAL_FILE=""
ACTION=install

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
Usage: install.sh [--version <tag>] [--file <path>] [--uninstall] [--help]
Installs or upgrades the ZimaTools native module on ZimaOS (x86_64, run as root).
USAGE
}

while (($#)); do
  case "$1" in
    --version) TAG="${2:-}"; shift ;;
    --file) LOCAL_FILE="${2:-}"; shift ;;
    --uninstall) ACTION=uninstall ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

[[ $EUID -eq 0 ]] || fail "Run as root (pipe into 'sudo bash')."
command -v zpkg >/dev/null 2>&1 || fail "zpkg not found: this installer targets ZimaOS (>= 1.5)."
command -v systemctl >/dev/null 2>&1 || fail "systemd is required."

if [[ $ACTION == uninstall ]]; then
  say "Stopping ZimaTools"
  systemctl stop zimatools.service zimatools-watchdog.timer 2>/dev/null || true
  [[ -x /usr/bin/zimatools-watchdog ]] && /usr/bin/zimatools-watchdog --uninstall-boot || true
  say "Removing module"
  zpkg remove "$NAME" || warn "zpkg remove failed (module not installed?)"
  systemctl daemon-reload || true
  say "Done. Data in /DATA/AppData/zimatools was kept."
  exit 0
fi

ARCH="$(uname -m)"
[[ $ARCH == x86_64 ]] || fail "Only x86_64 is published for now (found $ARCH)."

WORK="$(mktemp -d /tmp/zimatools-install.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
RAW="$WORK/$NAME.raw"

if [[ -n $LOCAL_FILE ]]; then
  [[ -f $LOCAL_FILE ]] || fail "File not found: $LOCAL_FILE"
  cp "$LOCAL_FILE" "$RAW"
  say "Installing local file $LOCAL_FILE"
else
  API="https://api.github.com/repos/$REPO/releases"
  if [[ -z $TAG ]]; then
    say "Looking up the latest ZimaTools module release"
    TAG="$(curl -fsSL "$API?per_page=30" | grep -o '"tag_name": *"module-v[^"]*"' | head -1 | sed -E 's/.*"(module-v[^"]*)"/\1/' || true)"
    [[ -n $TAG ]] || fail "No published module release found on github.com/$REPO yet."
  fi
  BASE="https://github.com/$REPO/releases/download/$TAG"
  say "Downloading $NAME.raw ($TAG)"
  curl -fL --progress-bar -o "$RAW" "$BASE/$NAME.raw" || fail "Download failed: $BASE/$NAME.raw"
  if curl -fsSL -o "$WORK/$NAME.raw.sha256" "$BASE/$NAME.raw.sha256"; then
    want="$(awk '{print $1}' "$WORK/$NAME.raw.sha256")"
    got="$(sha256sum "$RAW" | awk '{print $1}')"
    [[ $want == "$got" ]] || fail "SHA-256 mismatch (expected $want, got $got)."
    say "SHA-256 verified"
  else
    warn "No $NAME.raw.sha256 in this release: integrity not verified."
  fi
fi

if zpkg list 2>/dev/null | grep -qw "$NAME"; then
  say "Upgrading the existing ZimaTools module"
else
  say "Installing ZimaTools"
fi
( cd "$WORK" && zpkg install --force "$RAW" )

systemctl daemon-reload
systemctl enable zimatools.service >/dev/null 2>&1 || true
systemctl restart zimatools.service

say "Waiting for ZimaTools to answer on port $PORT"
for _ in $(seq 1 30); do
  if curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
    say "ZimaTools is up: http://${IP:-<your-nas>}:$PORT  (MCP endpoint: /mcp)"
    say "Admin password and MCP token: /DATA/AppData/zimatools/secrets.env (root only)"
    exit 0
  fi
  sleep 1
done
warn "ZimaTools did not answer yet. Check: journalctl -u zimatools.service -n 50"
exit 1
