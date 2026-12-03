// API factice pour développer / capturer l'UI sans NAS : `pnpm --filter @zimatools/web mock`
// Écoute sur :8766 (cible du proxy de `astro dev`). Données GPU animées, SSE, apps, watchdog, MCP.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 8766);
const SCENARIO = process.env.MOCK_SCENARIO || "busy"; // busy | idle
const AUTH = process.env.MOCK_AUTH || "in"; // in | out (simule un visiteur non connecté)
const DELAY = Number(process.env.MOCK_DELAY || 0); // latence simulée en ms (pour voir les skeletons)
const TOTAL = 12288;

const apps = [
  ["popcornn-server", "Popcornn Server", "ghcr.io/bobdivx/popcornn-server:1.4.2", true, "8090->8080/tcp", true, "popcorn", 100],
  ["ollama", "Ollama", "ollama/ollama:0.32.14", true, "11434->11434/tcp", true, "ollama", 50],
  ["agents-runner", "Agents runner", "bobdivx/agents:latest", true, "", true, "agents", 25],
  ["homeassistant", "Home Assistant", "ghcr.io/home-assistant/home-assistant:stable", true, "8123->8123/tcp", false],
  ["devforge", "DevForge", "ghcr.io/bobdivx/devforge:2.0.42", true, "8000->8000/tcp", false],
  ["traefik", "Traefik", "traefik:v3.1", true, "80->80/tcp, 443->443/tcp", false],
  ["jellyfin", "Jellyfin", "jellyfin/jellyfin:10.9", true, "8096->8096/tcp", false],
  ["pocket-id", "Pocket ID", "ghcr.io/pocket-id/pocket-id:latest", true, "1411->1411/tcp", false],
  ["immich", "Immich", "ghcr.io/immich-app/immich-server:release", true, "2283->2283/tcp", false],
  ["vaultwarden", "Vaultwarden", "vaultwarden/server:1.32", true, "8222->80/tcp", false],
  ["uptime-kuma", "Uptime Kuma", "louislam/uptime-kuma:1", true, "3001->3001/tcp", false],
  ["nextcloud", "Nextcloud", "nextcloud:29", false, "", false],
  ["whisper", "Whisper", "onerahmet/openai-whisper-asr-webservice:latest-gpu", false, "9000->9000/tcp", true, "whisper", 25],
  ["pihole", "Pi-hole", "pihole/pihole:latest", false, "", false],
].map(([name, title, image, running, ports, gpu, gpuClient, gpuPriority], i) => ({
  id: "c" + i + "a1b2c3d4e5f6",
  name,
  title,
  image,
  state: running ? "running" : "exited",
  running,
  status: running ? "Up 3 days" : "Exited (0) 2 days ago",
  ports,
  icon: null,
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

const catalog = [
  ["fichiers", "Fichiers", "Lecture et modification du stockage ZimaOS.", [
    ["list_directory_zimaos", "Liste fichiers et dossiers d'un chemin ZimaOS."],
    ["read_file_from_zimaos", "Lit le contenu complet d'un fichier sur le NAS."],
    ["write_file_zimaos", "Écrit ou crée un fichier sur ZimaOS."],
    ["edit_file_zimaos", "Modifie un fichier existant (remplacement ciblé)."],
    ["search_file_zimaos", "Recherche un fichier par nom."],
    ["get_file_info_zimaos", "Métadonnées d'un fichier : taille, type, dates."],
    ["create_directory_zimaos", "Crée un dossier."],
    ["move_files_zimaos", "Déplace ou renomme des fichiers."],
  ]],
  ["docker", "Docker", "Conteneurs de l'hôte via docker.sock.", [
    ["list_docker_containers", "Liste les conteneurs."],
    ["get_docker_container_info", "Détail d'un conteneur."],
    ["get_docker_container_logs", "Dernières lignes de logs."],
    ["start_docker_container", "Démarre un conteneur."],
    ["stop_docker_container", "Arrête un conteneur."],
    ["restart_docker_container", "Redémarre un conteneur."],
  ]],
  ["gpu", "GPU", "Arbitre VRAM : bail exclusif ou partagé, file d'attente.", [
    ["gpu_status", "État nvidia-smi + baux + file."],
    ["gpu_acquire", "Demande le GPU (ou se met en file)."],
    ["gpu_release", "Libère un bail."],
    ["gpu_queue_list", "Liste la file d'attente."],
    ["gpu_set_priority", "Change la priorité d'un client."],
  ]],
].map(([id, title, description, tools]) => ({
  id, title, description,
  tools: tools.map(([name, summary]) => ({ name, summary, enabled: true })),
}));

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
  json(res, { error: "not_found" }, 404);
}).listen(PORT, "127.0.0.1", () => console.log(`mock api on :${PORT} (${SCENARIO})`));
