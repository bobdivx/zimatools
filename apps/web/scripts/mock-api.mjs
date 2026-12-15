// API factice pour développer / capturer l'UI sans NAS : `pnpm --filter @zimatools/web mock`
// Écoute sur :8766 (cible du proxy de `astro dev`). Données GPU animées, SSE, apps, watchdog, MCP.
import http from "node:http";
import fs from "node:fs";
import * as nas from "./mock-nas.mjs";

const PORT = Number(process.env.MOCK_PORT || 8766);
const SCENARIO = process.env.MOCK_SCENARIO || "busy"; // busy | idle
const AUTH = process.env.MOCK_AUTH || "in"; // in | out (simule un visiteur non connecté)
const DELAY = Number(process.env.MOCK_DELAY || 0); // latence simulée en ms (pour voir les skeletons)
const TOTAL = 12288;
// MOCK_APPS=fixture : les vrais conteneurs du ZimaCube (55 + un popcornn-server synthétique), déjà regroupés.
// MOCK_GROUPS=off : réponse sans `groups` (simule un ancien serveur).
const FIXTURE = process.env.MOCK_APPS === "fixture" ? JSON.parse(fs.readFileSync(new URL("./fixtures/apps-zimacube.json", import.meta.url), "utf8")) : null;
let groupOverrides = { groups: {}, containers: {} };
// Volumes fantômes : MOCK_GHOSTS=recreated (défaut, RAID 0 recréé, sortie réelle de la lib) | none
const GHOST = JSON.parse(fs.readFileSync(new URL("./fixtures/stale-volumes-recreated.json", import.meta.url), "utf8"));
const ghostState = { removed: process.env.MOCK_GHOSTS === "none", backups: [] };
function ghostScan() {
  const s = structuredClone(GHOST.scan);
  s.at = new Date().toISOString();
  if (ghostState.removed) { s.entries = s.entries.filter((e) => e.status !== "ghost"); s.ghosts = []; }
  return { ...s, backups: ghostState.backups };
}

const CASA = "https://cdn.jsdelivr.net/gh/IceWhaleTech/CasaOS-AppStore@gh-pages/apps/";
const apps = [
  ["popcornn-server", "Popcornn Server", "ghcr.io/bobdivx/popcornn-server:1.4.2", true, "8090->8080/tcp", true, "popcorn", 100],
  ["ollama", "ollama", "ollama/ollama:0.32.14", true, "11434->11434/tcp", true, "ollama", 50, CASA + "org.icewhale.ollamanvidia/assets/icon.svg"],
  ["homeassistant", "homeassistant", "homeassistant/home-assistant:2026.5.4", true, "8123->8123/tcp", false, undefined, undefined, CASA + "org.icewhale.homeassistant/assets/icon.svg"],
  ["cloudflared", "cloudflared", "wisdomsky/cloudflared-web:latest", true, "14333->14333/tcp", false, undefined, undefined, CASA + "org.icewhale.cloudflared/assets/icon.svg"],
  ["big-bear-pocketid", "big-bear-pocketid", "ghcr.io/pocket-id/pocket-id:v2.7", true, "1411->1411/tcp", false, undefined, undefined, "https://pocket-id.org/img/logo.png"],
  ["big-bear-mosquitto-app-1", "big-bear-mosquitto-app-1", "eclipse-mosquitto:2", true, "1883->1883/tcp", false],
  ["qbittorrent", "qbittorrent", "ghcr.io/hotio/qbittorrent:release-5.0.4", true, "8080->8080/tcp", false],
  ["devforge", "devforge", "bobdivx/devforge:2.0.290", true, "8000->8000/tcp", false],
  ["devforge-pg", "devforge-pg", "postgres:16-alpine", true, "", false],
  ["devforge-traefik", "devforge-traefik", "traefik:v3.6", true, "80->80/tcp, 443->443/tcp", false],
  ["devforge-cloudflared", "devforge-cloudflared", "cloudflare/cloudflared:latest", true, "", false],
  ["devforge-sso-proxy", "devforge-sso-proxy", "quay.io/oauth2-proxy/oauth2-proxy:v7.8.2-alpine", true, "", false],
  ["df-1b0e4a2f-d66", "df-1b0e4a2f-d66", "aede967a37bf", true, "3000->3000/tcp", false],
  ["df-4e528e23-f69", "df-4e528e23-f69", "f7d478f48f92", true, "", true, "df-4e528e23-f69", 25],
  ["df-68e751f3-ec3", "df-68e751f3-ec3", "df-68e751f3-ec3:latest", true, "", false],
  ["df-745bbe7a-e04", "df-745bbe7a-e04", "df-745bbe7a-e04:latest", true, "", false],
  ["github-runner-devforge-runner-popcorn-client", "github-runner-devforge-runner-popcorn-client", "e6cd835ed673", true, "", false],
  ["github-runner-devforge-runner-popcorn-server", "github-runner-devforge-runner-popcorn-server", "83ef42e7d407", true, "", false],
  ["github-runner-jeser-1b0e-runner", "github-runner-jeser-1b0e-runner", "e6cd835ed673", true, "", false],
  ["axatut4nxtv9yvegb9xfodot-190915157037", "axatut4nxtv9yvegb9xfodot-190915157037", "axatut4nxtv9yvegb9xfodot:0d6f2b26db0aa945b8bd175ca261d30eb6e1dc4d", true, "", false],
  ["i133woyjn2xt3t460hkgcf40-190815878995", "i133woyjn2xt3t460hkgcf40-190815878995", "i133woyjn2xt3t460hkgcf40:90f15eafb68a", true, "", false],
  ["coolify-sentinel", "coolify-sentinel", "coollabsio/sentinel:0.0.21", true, "", false],
  ["rustdesk-hbbs", "rustdesk-hbbs", "rustdesk/rustdesk-server:1", true, "21115->21115/tcp", false],
  ["musicgpt", "musicgpt", "gabotechs/musicgpt:latest", false, "", true, "musicgpt", 25],
  ["nvpair", "nvpair", "debian:bookworm-slim", false, "", false, undefined, undefined, "https://avatars.githubusercontent.com/u/1728152?s=200&v=4"],
  ["buildx_buildkit_builder-10fd162a-7005-4f20-b0ff-4fc0d1fa64280", "buildx_buildkit_builder-10fd162a-7005-4f20-b0ff-4fc0d1fa64280", "260cc297a47c", false, "", false],
  ["rustdesk-hbbr", "rustdesk-hbbr", "rustdesk/rustdesk-server:1", false, "", false],
  ["devforge-keeper", "devforge-keeper", "docker:27.5.1-cli", false, "", false],
].map(([name, title, image, running, ports, gpu, gpuClient, gpuPriority, icon], i) => ({
  id: "c" + i + "a1b2c3d4e5f6",
  name,
  title,
  image,
  state: running ? "running" : "exited",
  running,
  status: running ? "Up 3 days" : "Exited (0) 2 days ago",
  ports,
  icon: icon || null,
  runtime: gpu ? "nvidia" : null,
  gpu,
  gpuClient,
  gpuPriority,
}));

let leases = SCENARIO === "idle" ? [] : [{ id: "l1", client: "popcorn", exclusive: false, vramMiB: 6144, priority: 100 }];
let queue = SCENARIO === "idle" ? [] : [
  { id: "q1", client: "ollama", exclusive: false, vramMiB: 4096, priority: 50 },
  { id: "q2", client: "whisper", exclusive: false, vramMiB: 2048, priority: 25 },
];
let wd = {
  ok: true,
  config: { enabled: true, intervalMinutes: 60, excludeNames: ["zimatools"] },
  lastCheckAt: new Date(Date.now() - 22 * 60e3).toISOString(),
  lastRun: {
    startedAt: new Date(Date.now() - 22 * 60e3).toISOString(),
    finishedAt: new Date(Date.now() - 21 * 60e3).toISOString(),
    trigger: "timer",
    results: [
      { name: "jellyfin", image: "jellyfin/jellyfin:10.9", status: "updated", at: new Date().toISOString() },
      { name: "traefik", image: "traefik:v3.1", status: "unchanged", at: new Date().toISOString() },
    ],
  },
  running: false,
  webhookConfigured: true,
  webhookSecret: "mock-secret-3f9a1c0d7e2b4a65",
  webhookSecretSource: "stored",
};

// Same tool list as the real server (generated from mcpCategories()).
const catalog = [
 {
  "id": "fichiers",
  "title": "Files",
  "description": "Read NAS storage directly on disk (allowed roots, default /media and /DATA); writing is off until the admin enables it.",
  "tools": [
   {
    "name": "list_directory_zimaos",
    "summary": "Lists files and folders of a ZimaOS path, prefixed [FILE] / [DIR].",
    "enabled": true
   },
   {
    "name": "read_file_from_zimaos",
    "summary": "Reads the full content of a file on the NAS.",
    "enabled": true
   },
   {
    "name": "write_file_zimaos",
    "summary": "Writes or creates a file on ZimaOS.",
    "enabled": true
   },
   {
    "name": "edit_file_zimaos",
    "summary": "Edits an existing file (targeted replacement).",
    "enabled": true
   },
   {
    "name": "search_file_zimaos",
    "summary": "Searches for a file by name in the ZimaOS tree.",
    "enabled": true
   },
   {
    "name": "get_file_info_zimaos",
    "summary": "File metadata: size, type, dates.",
    "enabled": true
   },
   {
    "name": "create_directory_zimaos",
    "summary": "Creates a folder on ZimaOS.",
    "enabled": true
   },
   {
    "name": "list_allowed_directories_zimaos",
    "summary": "ZimaOS paths the file tools can access.",
    "enabled": true
   }
  ]
 },
 {
  "id": "docker",
  "title": "Docker",
  "description": "Inventory and lifecycle of ZimaOS containers (via docker.sock or SSH).",
  "tools": [
   {
    "name": "list_docker_containers_zimaos",
    "summary": "Lists all containers (id, name, image, state, ports).",
    "enabled": true
   },
   {
    "name": "start_docker_container_zimaos",
    "summary": "Starts a container identified by name or id.",
    "enabled": true
   },
   {
    "name": "stop_docker_container_zimaos",
    "summary": "Stops a container. Do not use on ollama / popcornn-server.",
    "enabled": true
   },
   {
    "name": "restart_docker_container_zimaos",
    "summary": "Restarts a container without removing it.",
    "enabled": true
   },
   {
    "name": "get_docker_container_logs_zimaos",
    "summary": "Last log lines of a container.",
    "enabled": true
   },
   {
    "name": "get_docker_container_info_zimaos",
    "summary": "Detailed inspect of a container (image, networks, mounts).",
    "enabled": true
   }
  ]
 },
 {
  "id": "gpu",
  "title": "GPU",
  "description": "VRAM arbiter: exclusive (popcorn) or shared reservations, wait/SSE, priority preemption.",
  "tools": [
   {
    "name": "gpu.status",
    "summary": "nvidia-smi (or stub), leases/reservations, free VRAM, queue and priorities.",
    "enabled": true
   },
   {
    "name": "gpu.acquire",
    "summary": "Requests a lease (exclusive or shared vramMiB). wait=true blocks until granted. A higher priority preempts.",
    "enabled": true
   },
   {
    "name": "gpu.release",
    "summary": "Releases a lease/reservation and promotes the queue if enough VRAM is free.",
    "enabled": true
   },
   {
    "name": "gpu.queue_list",
    "summary": "Leases/reservations and queue, without querying nvidia-smi.",
    "enabled": true
   },
   {
    "name": "gpu.set_priority",
    "summary": "Sets a client's priority (default popcorn 100, ollama 50, agents 25).",
    "enabled": true
   }
  ]
 }
];

let t0 = Date.now();
function gpuStatus() {
  const t = (Date.now() - t0) / 1000;
  const holds = leases.length > 0;
  const used = Math.round(holds ? 5200 + 900 * Math.sin(t / 7) + 300 * Math.sin(t / 2.3) : 380 + 40 * Math.sin(t / 5));
  const util = Math.round(holds ? 58 + 30 * Math.sin(t / 5) + 8 * Math.sin(t / 1.7) : 3 + 2 * Math.sin(t));
  const temp = Math.round(holds ? 61 + 7 * Math.sin(t / 15) : 36);
  const reserved = leases.reduce((s, l) => s + (l.vramMiB || 0), 0);
  return {
    ok: true,
    stub: false,
    gpus: [{ index: 0, name: "NVIDIA RTX A2000 12GB", memoryTotalMiB: TOTAL, memoryUsedMiB: used, memoryFreeMiB: TOTAL - used, utilizationPercent: util, temperatureC: temp }],
    exclusive: false,
    lease: leases[0] || null,
    leases,
    reservations: leases,
    reservedMiB: reserved,
    memoryTotalMiB: TOTAL,
    memoryUsedMiB: used,
    freeForQueueMiB: Math.max(0, TOTAL - reserved),
    queue,
    priorities: { popcorn: 100, ollama: 50, agents: 25 },
    model: "shared-reservations",
  };
}

const sse = new Set();
function emit(event, payload) {
  for (const res of sse) res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function json(res, body, status = 200) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  let s = "";
  for await (const c of req) s += c;
  try { return JSON.parse(s || "{}"); } catch { return {}; }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const m = req.method;
  if (DELAY) await new Promise((r) => setTimeout(r, DELAY));
  if (AUTH === "out" && p.startsWith("/api/") && p !== "/api/session") return json(res, { error: "unauthorized" }, 401);
  if (p === "/health") return json(res, { ok: true, service: "zimatools", version: "0.1.0", runtime: "module", dockerMode: "sock" });
  if (p === "/api/session") return json(res, { authenticated: AUTH === "in", passwordConfigured: true, zimaosAuth: false });
  if (p === "/api/session/logout") return json(res, { ok: true });
  if (p === "/api/mcp") {
    return json(res, {
      ok: true, version: "0.1.0",
      rest: { reachable: true },
      mcp: { transport: "http-stream", endpoint: "/mcp", url: "http://10.1.0.58:8484/mcp", reachable: true, authRequired: true, status: 401 },
      oauth: { adminConfigured: true, appsPath: "/oauth/apps" },
      categories: catalog,
    });
  }
  if (p === "/api/gpu/status") return json(res, gpuStatus());
  if (p === "/api/gpu/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": ok\n\n");
    sse.add(res);
    req.on("close", () => sse.delete(res));
    return;
  }
  if (p === "/api/gpu/acquire" && m === "POST") {
    const { client } = await readBody(req);
    if (leases.length) {
      queue.push({ id: "q" + Date.now(), client, exclusive: false, vramMiB: 2048, priority: 25 });
      emit("queued", { client, position: queue.length });
      return json(res, { granted: false, position: queue.length, reason: "gpu busy" });
    }
    leases = [{ id: "l" + Date.now(), client, exclusive: false, vramMiB: 4096, priority: 25 }];
    emit("granted", { client });
    return json(res, { granted: true, reason: "free" });
  }
  if (p === "/api/gpu/release" && m === "POST") {
    const b = await readBody(req);
    leases = b.client ? leases.filter((l) => l.client !== b.client) : [];
    if (!leases.length && queue.length) leases = [{ ...queue.shift(), id: "l" + Date.now() }];
    emit("released", {});
    return json(res, { ok: true });
  }
  if (p === "/api/gpu/priority") return json(res, { ok: true });
  if (p === "/api/apps" && FIXTURE) {
    if (process.env.MOCK_GROUPS === "off") return json(res, { ok: true, source: "sock", apps: FIXTURE.apps.map(({ group, ...a }) => a) });
    return json(res, { ok: true, source: "sock", ...FIXTURE });
  }
  if (p === "/api/apps/groups" && FIXTURE) return json(res, { ok: true, source: "sock", groups: FIXTURE.groups, hiddenApps: [], overrides: groupOverrides });
  if (p === "/api/apps/groups/overrides" && m === "PUT") {
    groupOverrides = await readBody(req); // maquette : enregistrée en mémoire, pas de regroupement à chaud
    return json(res, { ok: true, overrides: groupOverrides });
  }
  if (p === "/api/apps") return json(res, { ok: true, source: "sock", apps });
  if (p === "/api/docker/containers") return json(res, { stub: false, source: "sock", containers: apps });
  if (p === "/api/apps/watchdog") {
    if (m === "PATCH") {
      const b = await readBody(req);
      if (b.enabled != null) wd.config.enabled = !!b.enabled;
      if (b.intervalMinutes) wd.config.intervalMinutes = b.intervalMinutes;
    }
    return json(res, { ...wd, webhookUrl: "http://10.1.0.58:8484/api/apps/webhook", publicBaseUrl: "http://10.1.0.58:8484" });
  }
  if (p === "/api/apps/watchdog/run") {
    await new Promise((r) => setTimeout(r, 900));
    wd.lastCheckAt = new Date().toISOString();
    return json(res, { ok: true, ...wd, webhookUrl: "http://10.1.0.58:8484/api/apps/webhook" });
  }
  if (p === "/api/disks") return json(res, nas.disksReport(SCENARIO));
  if (p === "/api/storage/stale-volumes") return json(res, ghostScan());
  if (p === "/api/storage/stale-volumes/preview" && m === "POST") return json(res, GHOST.preview);
  if (p === "/api/storage/stale-volumes/remove" && m === "POST") {
    const b = await readBody(req);
    if (b.confirm !== true) return json(res, { ok: false, refused: true, error: "confirm=true is required" }, 400);
    const g = GHOST.scan.ghosts[0];
    const id = "20261205-101500Z-raid1";
    ghostState.removed = true;
    ghostState.backups = [{ id, at: new Date().toISOString(), table: "raids", action: "delete", name: g.name, uuid: g.uuid, key: g.key }];
    return json(res, { ok: true, backupId: id, dbCopy: `/DATA/AppData/zimatools/storage-backups/${id}/local-storage.db`, removed: g, after: GHOST.preview.after });
  }
  if (p === "/api/storage/stale-volumes/restore" && m === "POST") {
    ghostState.removed = false;
    ghostState.backups = ghostState.backups.map((b) => ({ ...b, restoredAt: new Date().toISOString() }));
    return json(res, { ok: true });
  }
  if (p === "/api/hardware") return json(res, nas.hardware());
  if (p === "/api/hardware/processes") return json(res, nas.processes(url.searchParams.get("sort")));
  if (p === "/api/hardware/containers") return json(res, nas.containers(url.searchParams.get("sort")));
  if (p === "/api/apps/updates") return json(res, nas.updates());
  if (p === "/api/apps/updates/check" && m === "POST") {
    await new Promise((r) => setTimeout(r, 1200));
    return json(res, nas.checkUpdates());
  }
  if (p.startsWith("/api/apps/updates/jobs/")) {
    const job = nas.getJob(p.split("/").pop());
    return job ? json(res, job) : json(res, { ok: false, error: "unknown job" }, 404);
  }
  const upd = /^\/api\/apps\/([^/]+)\/update$/.exec(p);
  if (upd && m === "POST") {
    const name = decodeURIComponent(upd[1]);
    if (/^(ollama|popcornn-server|zimatools|devforge)/.test(name)) return json(res, { ok: false, refused: true, error: `${name} is protected` }, 400);
    return json(res, { ok: true, job: nas.startUpdate(name) });
  }
  if (p === "/api/config-backups") return json(res, m === "POST" ? nas.createBackup() : nas.listBackups());
  const rest = /^\/api\/config-backups\/([^/]+)\/restore$/.exec(p);
  if (rest && m === "POST") return json(res, nas.restorePreview(rest[1]));
  json(res, { error: "not_found" }, 404);
}).listen(PORT, "127.0.0.1", () => console.log(`mock api on :${PORT} (${SCENARIO})`));
