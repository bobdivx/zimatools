#!/usr/bin/env bash
# Construit l'image systemd-sysext du module ZimaOS : module/artifacts/zimatools.raw
#
#   module/build.sh                 # build complet (pnpm install + build + paquet)
#   SKIP_APP_BUILD=1 module/build.sh  # réutilise apps/*/dist déjà construits
#
# Variables : NODE_VERSION (runtime embarqué, défaut ci-dessous), ARCH (x64), MODULE_VERSION.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOD="$ROOT/module"
WORK="$MOD/work"          # zone de travail jetable (gitignorée)
OUT="$MOD/artifacts"      # sortie (gitignorée)
STAGE="$WORK/rootfs"
NAME="zimatools"
NODE_VERSION="${NODE_VERSION:-22.23.3}"
ARCH="${ARCH:-x64}"
MODULE_VERSION="${MODULE_VERSION:-$(node -p "require('$ROOT/package.json').version")}"
GIT_SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"

need() { command -v "$1" >/dev/null 2>&1 || { echo "manque : $1" >&2; exit 1; }; }
need node; need pnpm; need mksquashfs; need curl; need tar; need xz; need sha256sum

echo "==> ZimaTools module $MODULE_VERSION ($GIT_SHA), Node $NODE_VERSION linux-$ARCH"

if [ "${SKIP_APP_BUILD:-0}" != "1" ]; then
  (cd "$ROOT" && pnpm install --frozen-lockfile && pnpm -r build)
fi
[ -f "$ROOT/apps/mcp/dist/index.js" ] || { echo "apps/mcp/dist manquant" >&2; exit 1; }
[ -f "$ROOT/apps/web/dist/index.html" ] || { echo "apps/web/dist manquant" >&2; exit 1; }

rm -rf "$STAGE"
mkdir -p "$STAGE" "$OUT" "$WORK/cache"

# 1) arborescence statique (unités systemd, tuile, extension-release, scripts)
cp -a "$MOD/rootfs/." "$STAGE/"
LIB="$STAGE/usr/lib/$NAME"
mkdir -p "$LIB/bin" "$LIB/app/apps/mcp" "$LIB/app/web"

# 2) runtime Node officiel, vérifié par SHA256
TARBALL="node-v$NODE_VERSION-linux-$ARCH.tar.xz"
if [ ! -f "$WORK/cache/$TARBALL" ]; then
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$TARBALL" -o "$WORK/cache/$TARBALL.part"
  mv "$WORK/cache/$TARBALL.part" "$WORK/cache/$TARBALL"
fi
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$WORK/cache/SHASUMS256-$NODE_VERSION.txt"
(cd "$WORK/cache" && grep " $TARBALL\$" "SHASUMS256-$NODE_VERSION.txt" | sha256sum -c -)
tar -xJf "$WORK/cache/$TARBALL" -C "$WORK" "node-v$NODE_VERSION-linux-$ARCH/bin/node" "node-v$NODE_VERSION-linux-$ARCH/LICENSE"
install -m 0755 "$WORK/node-v$NODE_VERSION-linux-$ARCH/bin/node" "$LIB/bin/node"
install -m 0644 "$WORK/node-v$NODE_VERSION-linux-$ARCH/LICENSE" "$LIB/bin/NODE_LICENSE"
command -v strip >/dev/null 2>&1 && strip --strip-unneeded "$LIB/bin/node" 2>/dev/null || true

# 3) MCP + REST : dist compilé + node_modules de prod (pnpm deploy, sans devDeps)
rm -rf "$WORK/mcp-deploy"
(cd "$ROOT" && pnpm --filter @zimatools/mcp deploy --prod --legacy "$WORK/mcp-deploy" >/dev/null)
cp -a "$WORK/mcp-deploy/node_modules" "$LIB/app/apps/mcp/node_modules"
cp -a "$ROOT/apps/mcp/package.json" "$LIB/app/apps/mcp/"
cp -a "$ROOT/apps/mcp/dist" "$LIB/app/apps/mcp/dist"
# pnpm deploy laisse un auto-lien vers le workspace (@zimatools/mcp) : inutile et cassé dans l'image
rm -rf "$LIB/app/apps/mcp/node_modules/@zimatools"
[ -d "$ROOT/apps/mcp/assets" ] && cp -a "$ROOT/apps/mcp/assets" "$LIB/app/apps/mcp/assets"

# 4) UI statique + serveur web
cp -a "$ROOT/apps/web/dist" "$LIB/app/web/dist"
cp -a "$ROOT/apps/web/serve-dist.mjs" "$LIB/app/web/"
printf '{"type":"module"}\n' > "$LIB/app/web/package.json"

# 5) lanceur + version
cp -a "$MOD/runtime/launcher.mjs" "$LIB/launcher.mjs"
printf '{"type":"module"}\n' > "$LIB/package.json"
cat > "$LIB/VERSION.json" <<JSON
{"name":"$NAME","version":"$MODULE_VERSION","gitSha":"$GIT_SHA","node":"$NODE_VERSION","arch":"$ARCH","builtAt":"$(date -u +%Y-%m-%dT%H:%M:%SZ)"}
JSON

# 6) vérifications minimales de structure
for f in usr/lib/extension-release.d/extension-release.$NAME usr/share/casaos/modules/$NAME.json \
         usr/bin/$NAME usr/lib/systemd/system/$NAME.service usr/lib/$NAME/bin/node usr/lib/$NAME/zimatools-update.sh; do
  [ -e "$STAGE/$f" ] || { echo "manque dans l'image : $f" >&2; exit 1; }
done
node -e "JSON.parse(require('fs').readFileSync('$STAGE/usr/share/casaos/modules/$NAME.json','utf8'))"
# aucun lien symbolique cassé
BROKEN="$(find "$STAGE" -xtype l | grep -v '/systemd/system/.*\.wants/' || true)"
[ -z "$BROKEN" ] || { echo "liens cassés :" >&2; echo "$BROKEN" >&2; exit 1; }
# sysext : seul /usr (et /opt) est fusionné
[ "$(ls "$STAGE")" = "usr" ] || { echo "l'image ne doit contenir que usr/" >&2; exit 1; }

# 7) squashfs (le nom du fichier doit être celui du module : zimatools.raw)
rm -f "$OUT/$NAME.raw"
mksquashfs "$STAGE" "$OUT/$NAME.raw" -all-root -noappend -comp xz -quiet
(cd "$OUT" && sha256sum "$NAME.raw" > SHA256SUMS && cp SHA256SUMS "$NAME.raw.sha256" && cat SHA256SUMS)
ls -lh "$OUT/$NAME.raw"
echo "==> OK : $OUT/$NAME.raw"
