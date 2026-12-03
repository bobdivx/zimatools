#!/usr/bin/env bash
# Smoke test du module SANS ZimaOS : extrait zimatools.raw, lance le service avec le Node
# embarqué, un faux docker.sock et une fausse API ZimaOS, puis vérifie les points clés.
set -uo pipefail
MOD="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RAW="${1:-$MOD/artifacts/zimatools.raw}"
T="$(mktemp -d /tmp/zimatools-smoke.XXXXXX)"
PORT="${SMOKE_PORT:-18484}"; ZAPI=18480; GOOD="zimaos-session-token-OK"
pass=0; fail=0
ok()  { echo "  OK   $*"; pass=$((pass+1)); }
ko()  { echo "  FAIL $*"; fail=$((fail+1)); }
cleanup() { kill ${SVC:-} ${FAKE:-} 2>/dev/null; wait 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT

unsquashfs -q -d "$T/root" "$RAW" >/dev/null || { echo "unsquashfs KO"; exit 1; }
NODE="$T/root/usr/lib/zimatools/bin/node"
"$NODE" "$MOD/test/fake-zimaos.mjs" "$T/docker.sock" "$ZAPI" "$GOOD" > "$T/fake.log" 2>&1 & FAKE=$!
mkdir -p "$T/run"; echo "http://127.0.0.1:$ZAPI" > "$T/run/management.url"
sleep 1

env -i PATH=/usr/bin:/bin HOME="$T" \
  ZIMATOOLS_ROOT="$T/root/usr/lib/zimatools" ZIMATOOLS_DATA_DIR="$T/data" \
  ZIMATOOLS_PORT="$PORT" API_PORT=18766 MCP_PORT=18765 MCP_INTERNAL_PORT=18767 \
  DOCKER_SOCK="$T/docker.sock" ZIMAOS_API_BASE="http://127.0.0.1:$ZAPI" ZIMAOS_RUNTIME_PATH="$T/run" \
  NVIDIA_SMI_PATH=/nonexistent/nvidia-smi \
  "$T/root/usr/bin/zimatools" > "$T/svc.log" 2>&1 & SVC=$!

for i in $(seq 1 40); do curl -fs "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 0.5; done
B="http://127.0.0.1:$PORT"
J() { "$NODE" -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);console.log(eval('o'+process.argv[1]))})" "$1"; }

h="$(curl -fs "$B/health")" && ok "/health -> $h" || ko "/health"
want="$(grep -o '"version" *: *"[^"]*"' "$T/root/usr/lib/zimatools/VERSION.json" | sed 's/.*: *"\(.*\)"/\1/')"
echo "$h" | grep -q "\"version\":\"$want\"" && ok "/health.version = VERSION.json ($want)" || ko "/health.version != $want : $h"
[ "$(echo "$h" | J .runtime)" = "zimaos-module" ] && ok "runtime=zimaos-module" || ko "runtime"
[ "$(echo "$h" | J .dockerMode)" = "sock" ] && ok "dockerMode=sock (pas de SSH)" || ko "dockerMode"
ui="$(curl -fs "$B/")"; echo "$ui" | grep -qi "<html" && ok "UI servie sur /" || ko "UI /"
pg="$(curl -fs "$B/mcp" -H 'accept: text/html')"; echo "$pg" | grep -qi "<html" && ok "page /mcp (UI)" || ko "page /mcp"
code=$(curl -s -o /dev/null -w '%{http_code}' "$B/api/gpu/status"); [ "$code" = 401 ] && ok "API protégée sans jeton (401)" || ko "API sans jeton -> $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: bad-token-xyz" "$B/api/gpu/status"); [ "$code" = 401 ] && ok "jeton ZimaOS invalide refusé (401)" || ko "mauvais jeton -> $code"
g="$(curl -fs -H "Authorization: $GOOD" "$B/api/gpu/status")" && ok "jeton ZimaOS valide accepté (/api/gpu/status)" || ko "bon jeton"
echo "$g" | grep -q '"stub":true' && ok "nvidia-smi absent -> stub GPU (repli propre)" || ko "stub GPU: $g"
d="$(curl -fs -H "Authorization: Bearer $GOOD" "$B/api/docker/containers")"
echo "$d" | grep -q '"source":"sock"' && echo "$d" | grep -q ollama && ok "conteneurs via docker.sock (Bearer)" || ko "docker list: $d"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: $GOOD" "$B/api/docker/containers/popcornn-server/start"); [ "$code" = 200 ] && ok "start conteneur via docker.sock" || ko "start -> $code"
sc="$(curl -s -D - -o /dev/null -X POST -H 'content-type: application/json' -d "{\"token\":\"$GOOD\"}" "$B/api/session/zimaos")"
echo "$sc" | grep -qi "set-cookie: zima_admin=" && ok "échange jeton ZimaOS -> cookie admin" || ko "session zimaos: $sc"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{"token":"nope-nope-nope"}' "$B/api/session/zimaos"); [ "$code" = 401 ] && ok "échange jeton invalide refusé" || ko "zimaos bad -> $code"
[ -f "$T/data/secrets.env" ] && [ "$(stat -c %a "$T/data/secrets.env")" = 600 ] && ok "secrets.env généré (0600) dans le dossier data" || ko "secrets.env"
MCPTOK="$(grep ^ZIMATOOLS_MCP_TOKEN= "$T/data/secrets.env" | cut -d= -f2-)"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$B/mcp" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'); [ "$code" = 401 ] && ok "MCP protégé sans jeton (401)" || ko "MCP sans jeton -> $code"
HDR=(-H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H "authorization: Bearer $MCPTOK")
init="$(curl -s -D "$T/h" "${HDR[@]}" -X POST "$B/mcp" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}')"
SID="$(grep -i '^mcp-session-id:' "$T/h" | tr -d '\r' | cut -d' ' -f2)"
[ -n "$SID" ] && ok "MCP initialize (session $SID)" || ko "MCP initialize: $init"
curl -s "${HDR[@]}" -H "mcp-session-id: $SID" -X POST "$B/mcp" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' >/dev/null
tl="$(curl -s "${HDR[@]}" -H "mcp-session-id: $SID" -X POST "$B/mcp" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')"
n=$(echo "$tl" | grep -o '"name":"[a-z_.]*"' | sort -u | wc -l)
[ "$n" -ge 10 ] && ok "MCP tools/list : $n outils ($(echo "$tl" | grep -o '"name":"[a-z_.]*"' | cut -d'"' -f4 | sort -u | tr '\n' ' '))" || ko "tools/list: ${tl:0:300}"
call="$(curl -s "${HDR[@]}" -H "mcp-session-id: $SID" -X POST "$B/mcp" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_docker_container_logs_zimaos","arguments":{"container_id":"ollama","tail":10}}}')"
echo "$call" | grep -q "hello stdout" && echo "$call" | grep -q "warn stderr" && ok "MCP logs conteneur via docker.sock (flux démultiplexé)" || ko "MCP logs: ${call:0:300}"
lst="$(curl -s "${HDR[@]}" -H "mcp-session-id: $SID" -X POST "$B/mcp" -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_docker_containers_zimaos","arguments":{}}}')"
echo "$lst" | grep -q "Name: ollama" && ok "MCP list_docker_containers sans argument (docker.sock)" || ko "MCP list: ${lst:0:300}"
sleep 0.5
curl -fs "http://127.0.0.1:$ZAPI/_routes" | grep -q '"/v2/zimatools"' && ok "route gateway enregistrée (/v2/zimatools -> :$PORT)" || ko "gateway route"
curl -fs -H "Authorization: $GOOD" "$B/v2/zimatools/api/gpu/queue" >/dev/null && ok "préfixe gateway /v2/zimatools retiré côté serveur" || ko "préfixe gateway"

echo; echo "Résultat : $pass OK, $fail KO"
[ "$fail" = 0 ] || { echo "--- svc.log"; tail -40 "$T/svc.log"; exit 1; }
