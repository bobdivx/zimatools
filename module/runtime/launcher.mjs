#!/usr/bin/env node
/**
 * ZimaTools — lanceur du module natif ZimaOS (un seul processus Node).
 *
 *   :8484 (public)   UI statique + proxy /api, /health -> REST, /mcp, /oauth -> MCP
 *   127.0.0.1:8766   REST API (Hono)
 *   127.0.0.1:8765   connecteur MCP OAuth  ->  127.0.0.1:8767 MCP interne
 *
 * Données : /DATA/AppData/zimatools (ZIMATOOLS_DATA_DIR). Docker via /var/run/docker.sock.
 * Variables surchargeables dans /DATA/AppData/zimatools/zimatools.env (KEY=VALUE).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = process.env.ZIMATOOLS_APP_ROOT || HERE;

function log(...args) {
  console.log("[zimatools-module]", ...args);
}

/** Parse KEY=VALUE (lignes vides et # ignorées, guillemets simples/doubles retirés). */
export function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    let value = t.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (/^[A-Z_][A-Z0-9_]*$/i.test(key)) out[key] = value;
  }
  return out;
}

const DEFAULTS = {
  ZIMATOOLS_ROOT: HERE, // racine du module (VERSION.json, script de mise à jour)
  ZIMATOOLS_RUNTIME: "zimaos-module",
  ZIMATOOLS_DATA_DIR: "/DATA/AppData/zimatools",
  ZIMATOOLS_DOCKER_MODE: "sock", // "auto" ou "ssh" pour réactiver le chemin SSH (ZIMAOS_SSH_PASSWORD)
  ZIMATOOLS_ZIMAOS_AUTH: "1",
  ZIMATOOLS_PORT: "8484",
  ZIMATOOLS_HOST: "0.0.0.0",
  ZIMATOOLS_GATEWAY_REGISTER: "1",
  ZIMATOOLS_GATEWAY_PATH: "/v2/zimatools",
  MCP_TRANSPORT: "http",
  MCP_HOST: "127.0.0.1",
  MCP_PORT: "8765",
  MCP_INTERNAL_PORT: "8767",
  MCP_ENDPOINT: "/mcp",
  MCP_CORS_ORIGIN: "*",
  API_HOST: "127.0.0.1",
  API_PORT: "8766",
  API_CORS_ORIGIN: "*",
  DOCKER_SOCK: "/var/run/docker.sock",
};

/**
 * URL locale de la gateway ZimaOS. Sur ZimaOS elle n'écoute PAS sur :80 (souvent pris
 * par un reverse-proxy, ex. Traefik) : on lit le port dans /etc/casaos/gateway.ini
 * ([gateway] port = 90 sur ZimaOS 1.8). Repli : http://127.0.0.1:80.
 */
export function zimaosGatewayBase(iniPath = "/etc/casaos/gateway.ini") {
  try {
    const text = fs.readFileSync(iniPath, "utf8");
    let section = "";
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      const sec = /^\[(.+)\]$/.exec(line);
      if (sec) {
        section = sec[1].trim().toLowerCase();
        continue;
      }
      const kv = /^port\s*=\s*(\d{1,5})$/i.exec(line);
      if (section === "gateway" && kv) return `http://127.0.0.1:${kv[1]}`;
    }
  } catch {
    // pas sur ZimaOS
  }
  return "http://127.0.0.1";
}

function applyEnv() {
  // 1) valeurs par défaut (sans écraser l'environnement systemd)
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (process.env[k] === undefined || process.env[k] === "") process.env[k] = v;
  }
  if (!process.env.ZIMAOS_API_BASE) process.env.ZIMAOS_API_BASE = zimaosGatewayBase();
  const dataDir = process.env.ZIMATOOLS_DATA_DIR;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  // 2) fichier de config utilisateur (prioritaire sur les défauts)
  const envFile = path.join(dataDir, "zimatools.env");
  if (fs.existsSync(envFile)) {
    const parsed = parseEnvFile(fs.readFileSync(envFile, "utf8"));
    for (const [k, v] of Object.entries(parsed)) process.env[k] = v;
    log(`config chargée : ${envFile} (${Object.keys(parsed).length} clés)`);
  }

  // 3) secrets générés au premier démarrage (0600, jamais journalisés)
  const secretsFile = path.join(dataDir, "secrets.env");
  let secrets = {};
  if (fs.existsSync(secretsFile)) secrets = parseEnvFile(fs.readFileSync(secretsFile, "utf8"));
  let changed = false;
  for (const key of ["ZIMATOOLS_ADMIN_PASSWORD", "ZIMATOOLS_MCP_TOKEN"]) {
    if (!secrets[key]) {
      secrets[key] = crypto.randomBytes(24).toString("base64url");
      changed = true;
    }
  }
  if (changed) {
    const body = Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
    fs.writeFileSync(secretsFile, body, { mode: 0o600 });
    log(`secrets générés : ${secretsFile}`);
  }
  for (const [k, v] of Object.entries(secrets)) {
    if (!process.env[k]) process.env[k] = v;
  }

  // Le serveur web (serve-dist.mjs) lit HOST/PORT/API_UPSTREAM/MCP_UPSTREAM.
  process.env.HOST = process.env.ZIMATOOLS_HOST;
  process.env.PORT = process.env.ZIMATOOLS_PORT;
  process.env.API_UPSTREAM = `http://127.0.0.1:${process.env.API_PORT}`;
  process.env.MCP_UPSTREAM = `http://127.0.0.1:${process.env.MCP_PORT}`;
  if (!process.env.ZIMATOOLS_PATH_PREFIX && process.env.ZIMATOOLS_GATEWAY_REGISTER === "1") {
    process.env.ZIMATOOLS_PATH_PREFIX = process.env.ZIMATOOLS_GATEWAY_PATH;
  }
}

/**
 * Enregistre une route dans la gateway ZimaOS (CasaOS-Gateway) :
 *   POST <management.url>/v1/gateway/routes  {"path": "/v2/zimatools", "target": "http://127.0.0.1:8484"}
 * La gateway oublie ses routes quand elle redémarre : on ré-enregistre périodiquement.
 * À AJUSTER QUAND L'ALPHA 2.0 SORT (API interne, non documentée).
 */
function managementUrl() {
  if (process.env.ZIMAOS_GATEWAY_MANAGEMENT_URL) return process.env.ZIMAOS_GATEWAY_MANAGEMENT_URL;
  const runtimeDir = process.env.ZIMAOS_RUNTIME_PATH || "/var/run/casaos";
  try {
    const raw = fs.readFileSync(path.join(runtimeDir, "management.url"), "utf8").trim();
    if (!raw) return null;
    return raw.startsWith("http") ? raw : `http://${raw}`;
  } catch {
    return null;
  }
}

async function registerGatewayRoute() {
  const mgmt = managementUrl();
  if (!mgmt) return { ok: false, reason: "management.url introuvable (pas sur ZimaOS ?)" };
  const body = {
    path: process.env.ZIMATOOLS_GATEWAY_PATH,
    target: `http://127.0.0.1:${process.env.ZIMATOOLS_PORT}`,
  };
  try {
    const res = await fetch(`${mgmt.replace(/\/$/, "")}/v1/gateway/routes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return { ok: res.ok, reason: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, reason: String(e?.message || e) };
  }
}

function startGatewayLoop() {
  if (process.env.ZIMATOOLS_GATEWAY_REGISTER !== "1") return;
  let lastOk = null;
  const tick = async () => {
    const r = await registerGatewayRoute();
    if (r.ok !== lastOk) log(`route gateway ${process.env.ZIMATOOLS_GATEWAY_PATH} : ${r.ok ? "OK" : "échec"} (${r.reason})`);
    lastOk = r.ok;
  };
  tick();
  setInterval(tick, Number(process.env.ZIMATOOLS_GATEWAY_REFRESH_MS || 120_000)).unref();
}

/** Port réel pour le watchdog (qui n'a pas l'environnement du service). */
function writeRuntimeFile() {
  const file = process.env.ZIMATOOLS_RUNTIME_FILE || "/run/zimatools.port";
  try {
    fs.writeFileSync(file, `${process.env.ZIMATOOLS_PORT}\n`);
  } catch {
    // hors ZimaOS (pas de /run inscriptible) : sans effet
  }
}

async function main() {
  applyEnv();
  log(`runtime=${process.env.ZIMATOOLS_RUNTIME} data=${process.env.ZIMATOOLS_DATA_DIR} docker=${process.env.ZIMATOOLS_DOCKER_MODE}`);
  if (fs.existsSync(process.env.DOCKER_SOCK)) log(`docker.sock : ${process.env.DOCKER_SOCK}`);
  else log(`docker.sock absent (${process.env.DOCKER_SOCK}) — outils Docker indisponibles`);

  const mcpEntry = path.join(APP_ROOT, "app", "apps", "mcp", "dist", "index.js");
  const webEntry = path.join(APP_ROOT, "app", "web", "serve-dist.mjs");
  await import(pathToFileURL(mcpEntry).href);
  await import(pathToFileURL(webEntry).href);
  startGatewayLoop();
  writeRuntimeFile();

  const stop = (sig) => {
    log(`signal ${sig}, arrêt`);
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((e) => {
    console.error("[zimatools-module] échec démarrage :", e);
    process.exit(1);
  });
}
