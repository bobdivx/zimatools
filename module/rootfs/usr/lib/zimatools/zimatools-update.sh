#!/bin/sh
# ZimaTools — job de mise à jour détaché (lancé par l'outil MCP zimatools.update_apply).
#
# Il est copié par le service dans <data>/update/run-<ts>/updater.sh puis lancé via
# `systemd-run --no-block` : il vit dans sa propre unité transitoire, donc il survit
# à l'arrêt de zimatools.service. Il n'utilise rien qui vive dans l'image sysext
# (Node, /usr/bin/zimatools...) : celle-ci est démontée/remontée pendant l'installation.
# Seuls des outils du système de base sont appelés : sh, zpkg, systemctl, curl/wget, sha256sum.
#
# Variables optionnelles (posées par le service via systemd-run --setenv) :
#   ZIMATOOLS_UPDATE_REPO            dépôt GitHub des releases (défaut bobdivx/zimatools)
#   ZIMATOOLS_UPDATE_STRICT_TARGET   1 = exiger aussi /health.version == version cible
#   ZIMATOOLS_UPDATE_STRICT_FROM     1 = idem pour la version d'origine (retour arrière)
#   (les versions <= 0.2.0 publient une version en dur "0.1.0" dans /health : contrôle strict impossible)
#
# IMPORTANT : zpkg déduit le nom du module du NOM DU FICHIER. Toute image passée à `zpkg install`
# doit s'appeler zimatools.raw (sinon : « Extract filename ...extension-release.zimatools-0.1.0
# can't be resolved » / « module not pass validate »). Voir docs/self-update.md.
#
# Usage : updater.sh RUN_DIR TARGET_VERSION FROM_VERSION EXPECTED_SHA256 BACKUP_RAW STATUS_FILE PORT
#   RUN_DIR/zimatools.raw = image téléchargée et déjà vérifiée par le service
#   BACKUP_RAW            = sauvegarde de l'ancienne image (nommée zimatools.raw)
#
# États écrits dans STATUS_FILE : running -> success | rolled_back | failed | rollback_failed
set -u

RUN_DIR="${1:?RUN_DIR}"; TARGET="${2:?TARGET}"; FROM="${3:-unknown}"
WANT_SHA="${4:?SHA256}"; BACKUP="${5:?BACKUP}"; STATUS="${6:?STATUS}"; PORT="${7:-8484}"

ROOT="${ZIMATOOLS_ROOT:-/usr/lib/zimatools}"
REPO="${ZIMATOOLS_UPDATE_REPO:-bobdivx/zimatools}"
STRICT_TARGET="${ZIMATOOLS_UPDATE_STRICT_TARGET:-0}"
STRICT_FROM="${ZIMATOOLS_UPDATE_STRICT_FROM:-0}"
DELAY="${ZIMATOOLS_UPDATE_DELAY:-3}"
HEALTH_TIMEOUT="${ZIMATOOLS_UPDATE_HEALTH_TIMEOUT:-90}"
RAW="$RUN_DIR/zimatools.raw"
LOG="$RUN_DIR/job.log"
STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
clean() { printf '%s' "$1" | tr -d '"\\\r' | tr '\n\t' '  ' | cut -c1-300; }

# status STATE PHASE MESSAGE [FINISHED]
status() {
  fin="null"; [ "${4:-}" = "finished" ] && fin="\"$(now)\""
  tmp="$STATUS.tmp.$$"
  printf '{"state":"%s","phase":"%s","from":"%s","to":"%s","startedAt":"%s","updatedAt":"%s","finishedAt":%s,"backup":"%s","runDir":"%s","message":"%s"}\n' \
    "$1" "$2" "$FROM" "$TARGET" "$STARTED" "$(now)" "$fin" "$BACKUP" "$RUN_DIR" "$(clean "$3")" > "$tmp" \
    && mv -f "$tmp" "$STATUS"
}
log() { printf '%s %s\n' "$(now)" "$*" >> "$LOG"; }

# health_ok : /health répond {"ok":true,...} ; la réponse est gardée dans HEALTH_OUT
HEALTH_OUT=""
health_ok() {
  HEALTH_OUT=""
  if command -v curl >/dev/null 2>&1; then
    HEALTH_OUT="$(curl -fsS -m 3 "http://127.0.0.1:$PORT/health" 2>/dev/null)" || return 1
  elif command -v wget >/dev/null 2>&1; then
    HEALTH_OUT="$(wget -qO- -T 3 "http://127.0.0.1:$PORT/health" 2>/dev/null)" || return 1
  else
    return 1
  fi
  printf '%s' "$HEALTH_OUT" | grep -q '"ok" *: *true'
}

health_version_is() {
  [ "$(printf '%s' "$HEALTH_OUT" | sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p')" = "$1" ]
}

installed_version_is() {
  [ "$1" = "unknown" ] && return 0   # ancienne version inconnue : on ne contrôle que /health
  [ -r "$ROOT/VERSION.json" ] && grep -q "\"version\" *: *\"$1\"" "$ROOT/VERSION.json"
}

# wait_ready VERSION STRICT : /health OK, VERSION.json à la bonne version et, si STRICT=1,
# /health.version identique, dans HEALTH_TIMEOUT secondes
wait_ready() {
  i=0
  while [ "$i" -lt "$HEALTH_TIMEOUT" ]; do
    if health_ok && installed_version_is "$1"; then
      if [ "${2:-0}" != "1" ] || [ "$1" = "unknown" ] || health_version_is "$1"; then return 0; fi
    fi
    sleep 1; i=$((i + 1))
  done
  return 1
}

install_raw() {
  zpkg install --force "$1" >> "$LOG" 2>&1 || return 1
  systemctl restart zimatools.service >> "$LOG" 2>&1 || return 1
  return 0
}

# Plan B du retour arrière : re-télécharger la release d'origine (SHA-256 vérifié) sous le nom zimatools.raw
fetch_previous() {
  [ "$FROM" != "unknown" ] || return 1
  base="https://github.com/$REPO/releases/download/module-v$FROM"
  mkdir -p "$RUN_DIR/prev" || return 1
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -m 60 -o "$RUN_DIR/prev/SHA256SUMS" "$base/SHA256SUMS" || return 1
    curl -fsSL -m 600 -o "$RUN_DIR/prev/zimatools.raw" "$base/zimatools.raw" || return 1
  else
    return 1
  fi
  want="$(grep ' \*\{0,1\}zimatools\.raw$' "$RUN_DIR/prev/SHA256SUMS" | cut -d' ' -f1 | head -n1)"
  got="$(sha256sum "$RUN_DIR/prev/zimatools.raw" | cut -d' ' -f1)"
  [ -n "$want" ] && [ "$want" = "$got" ]
}

rollback() {
  reason="$1"
  log "rollback: $reason"
  status rolling_back rollback "$reason"
  if [ -f "$BACKUP" ] && install_raw "$BACKUP" && wait_ready "$FROM" "$STRICT_FROM"; then
    status rolled_back done "$reason ; retour arrière vers $FROM effectué (sauvegarde locale)" finished
    exit 1
  fi
  log "rollback local en échec, tentative avec la release $FROM re-téléchargée"
  status rolling_back rollback_download "$reason ; sauvegarde locale inutilisable, re-téléchargement de $FROM"
  if fetch_previous && install_raw "$RUN_DIR/prev/zimatools.raw" && wait_ready "$FROM" "$STRICT_FROM"; then
    status rolled_back done "$reason ; retour arrière vers $FROM effectué (release re-téléchargée)" finished
    exit 1
  fi
  status rollback_failed rollback "$reason ; retour arrière impossible, sauvegarde: $BACKUP" finished
  exit 2
}

: > "$LOG" 2>/dev/null || true
log "job: $FROM -> $TARGET (port $PORT)"
status running starting "démarrage du job"
sleep "$DELAY"   # laisse partir la réponse MCP de update_apply

# 1) l'image n'a pas changé depuis la vérification faite par le service
status running verify "vérification SHA-256 de l'image"
GOT="$(sha256sum "$RAW" 2>/dev/null | cut -d' ' -f1)"
if [ -z "$GOT" ] || [ "$GOT" != "$WANT_SHA" ]; then
  log "sha mismatch: got=$GOT want=$WANT_SHA"
  status failed verify "SHA-256 différent avant installation ; rien n'a été modifié" finished
  exit 1
fi

# 2) installation + redémarrage
status running install "zpkg install --force + redémarrage du service"
if ! install_raw "$RAW"; then rollback "zpkg install ou redémarrage en échec"; fi

# 3) vérification : /health OK ET VERSION.json = version cible
status running verify_health "attente de /health sur $TARGET"
if ! wait_ready "$TARGET" "$STRICT_TARGET"; then rollback "/health ou version $TARGET non confirmés après ${HEALTH_TIMEOUT}s"; fi

rm -f "$RAW"
status success done "mise à jour vers $TARGET confirmée" finished
log "success"
exit 0
