import { extractZimaosToken, zimaosAuthEnabled, zimaosTokenValid } from "./lib/zimaosAuth.js";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { DEFAULT_GPU_WAIT_MS, gpuArbiter, type GpuEventName, type GpuEventPayload } from "./lib/gpuArbiter.js";
import { listApps, listAppsGrouped, listContainersLegacy } from "./lib/zimaApps.js";
import { loadOverrides, saveOverrides } from "./lib/appGroupOverrides.js";
import { DockerSSH } from "./lib/dockerSSH.js";
import { dockerMode } from "./lib/dockerSock.js";
import { imageWatchdog, verifyWebhookSecret } from "./lib/imageWatchdog.js";
import {
  mcpCategories,
  MCP_VERSION,
  mcpPublicUrl,
  probeMcpHttp,
} from "./lib/mcpCatalog.js";
import {
  adminCookieValid,
  adminPasswordMatches,
  apiRouteIsPublic,
  clearedSessionCookie,
  cookieSecure,
  dashboardAuthorized,
  loginLimited,
  noteLoginFailure,
  passwordConfigured,
  sessionCookie,
} from "./lib/dashboardAuth.js";
import { bumpAdminEpoch } from "./oauth/crypto.js";
import { diskReport } from "./lib/nas/reportCache.js";
import { diskReportSummary } from "./lib/nas/summaries.js";
import { listDisks, powerState, readSmart, resolveDisk } from "./lib/nas/disks.js";
import { hardwareInfo, readHwmon, topContainers, topProcesses } from "./lib/nas/hardware.js";
import { cachedUpdates, checkUpdates, getJob, recentJobs, startAppUpdate, UpdateRefused } from "./lib/appUpdates.js";
import { protectionList, saveProtectionList } from "./lib/appProtection.js";
import { createBackup, listBackups, restoreBackup } from "./lib/configBackup.js";
import { createSelfUpdateService, type SelfUpdateService } from "./lib/selfUpdateHttp.js";
import * as sysExec from "./lib/systemExec.js";
import * as fsTools from "./lib/fsTools.js";
import { listStaleBackups, REASON_TEXT, removeStaleVolume, restoreStaleVolume, scanStaleVolumes, StaleRefused } from "./lib/staleVolumes.js";

function requestHostname(c: { req: { header: (name: string) => string | undefined } }): string {
  const origin = c.req.header("origin") || c.req.header("referer") || "";
  try {
    if (origin) return new URL(origin).hostname;
  } catch {
    /* ignore */
  }
  const host = c.req.header("x-forwarded-host") || c.req.header("host") || "";
  return host.split(":")[0] || "127.0.0.1";
}

function healthPayload() {
  const mcpPort = Number(process.env.MCP_PORT || 8765);
  const endpoint = process.env.MCP_ENDPOINT || "/mcp";
  return {
    ok: true,
    service: "zimatools",
    version: MCP_VERSION,
    runtime: process.env.ZIMATOOLS_RUNTIME || "docker",
    publicPort: process.env.ZIMATOOLS_PORT ? Number(process.env.ZIMATOOLS_PORT) : undefined,
    dockerMode: dockerMode(),
    mcp: {
      transport: "http-stream",
      endpoint,
      port: mcpPort,
    },
  };
}

async function mcpStatusPayload(c: { req: { header: (name: string) => string | undefined } }) {
  const mcpPort = Number(process.env.MCP_PORT || 8765);
  const endpoint = process.env.MCP_ENDPOINT || "/mcp";
  const apiPort = Number(process.env.API_PORT || 8766);
  const probe = await probeMcpHttp(mcpPort, endpoint);
  const categories = await mcpCategories();
  const hostname = requestHostname(c);
  const url = mcpPublicUrl(c, endpoint, hostname, mcpPort);
  return {
    ok: true,
    service: "zimatools",
    version: MCP_VERSION,
    health: healthPayload(),
    rest: {
      port: apiPort,
      path: "/health",
      reachable: true,
      publicPath: "/health",
    },
    mcp: {
      transport: "http-stream",
      host: process.env.MCP_HOST || "0.0.0.0",
      port: mcpPort,
      endpoint,
      url,
      reachable: probe.reachable,
      status: probe.status,
      authRequired: probe.authRequired,
      error: probe.error,
    },
    oauth: {
      required: true,
      scope: "zimatools",
      publicBaseUrl: (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "") || null,
      adminConfigured: Boolean(process.env.ZIMATOOLS_ADMIN_PASSWORD?.trim()),
      staticTokenConfigured: Boolean(process.env.ZIMATOOLS_MCP_TOKEN?.trim()),
      appsPath: "/oauth/apps",
    },
    stdio: {
      command: "node",
      args: ["<chemin>/apps/mcp/dist/index.js", "--stdio"],
    },
    configs: {
      cursorHttp: {
        mcpServers: {
          zimatools: { url },
        },
      },
      cursorStdio: {
        mcpServers: {
          zimatools: {
            command: "node",
            args: ["<chemin>/apps/mcp/dist/index.js", "--stdio"],
          },
        },
      },
    },
    categories,
    tools: categories.flatMap((cat) =>
      cat.tools.map((tool) => ({ ...tool, category: cat.id })),
    ),
  };
}

function parseTimeoutMs(value: unknown, fallback = DEFAULT_GPU_WAIT_MS) {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseOptionalBool(value: unknown): boolean | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const s = String(value).toLowerCase();
  if (s === "true" || s === "1" || s === "yes") return true;
  if (s === "false" || s === "0" || s === "no") return false;
  return undefined;
}

function sseVisible(filter: string | undefined, event: GpuEventName, payload: GpuEventPayload) {
  if (!filter) return true;
  if (payload.client && payload.client === filter) return true;
  if (event === "granted" || event === "released" || event === "preempted") return true;
  return false;
}

export function createHttpApp(deps: { selfUpdate?: SelfUpdateService } = {}) {
  const app = new Hono();
  const selfUpdate = deps.selfUpdate ?? createSelfUpdateService();
  const origin = process.env.API_CORS_ORIGIN || "*";

  app.use(
    "*",
    cors({
      origin,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-Webhook-Secret"],
    }),
  );

  app.use("/api/*", async (c, next) => {
    if (apiRouteIsPublic(c.req.method, c.req.path)) return next();
    if (dashboardAuthorized(c.req.header("authorization"), c.req.header("cookie"))) return next();
    if (
      zimaosAuthEnabled() &&
      (await zimaosTokenValid(extractZimaosToken(c.req.header("authorization"))))
    ) {
      return next();
    }
    c.header("WWW-Authenticate", 'Bearer realm="zimatools"');
    c.header("cache-control", "no-store");
    return c.json(
      { error: "unauthorized", error_description: "Session admin ou jeton requis." },
      401,
    );
  });

  app.get("/health", (c) => c.json(healthPayload()));

  app.get("/api/session", (c) => {
    c.header("cache-control", "no-store");
    return c.json({
      authenticated: adminCookieValid(c.req.header("cookie")),
      passwordConfigured: passwordConfigured(),
      zimaosAuth: zimaosAuthEnabled(),
    });
  });

  app.post("/api/session", async (c) => {
    c.header("cache-control", "no-store");
    if (loginLimited()) return c.json({ error: "too_many_attempts" }, 429);
    if (!passwordConfigured()) return c.json({ error: "password_not_configured" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { password?: string };
    if (!adminPasswordMatches(String(body.password || ""))) {
      noteLoginFailure();
      return c.json({ error: "invalid_password" }, 401);
    }
    const cookie = sessionCookie(Date.now(), cookieSecure(c.req.header("x-forwarded-proto")));
    if (cookie) c.header("set-cookie", cookie);
    return c.json({ ok: true });
  });

  // Module ZimaOS : échange le jeton de session ZimaOS contre le cookie admin.
  app.post("/api/session/zimaos", async (c) => {
    c.header("cache-control", "no-store");
    if (!zimaosAuthEnabled()) return c.json({ error: "zimaos_auth_disabled" }, 404);
    if (loginLimited()) return c.json({ error: "too_many_attempts" }, 429);
    if (!passwordConfigured()) return c.json({ error: "password_not_configured" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { token?: string };
    const token = extractZimaosToken(String(body.token || "")) || extractZimaosToken(c.req.header("authorization"));
    if (!(await zimaosTokenValid(token))) {
      noteLoginFailure();
      return c.json({ error: "invalid_zimaos_token" }, 401);
    }
    const cookie = sessionCookie(Date.now(), cookieSecure(c.req.header("x-forwarded-proto")));
    if (cookie) c.header("set-cookie", cookie);
    return c.json({ ok: true });
  });

  app.post("/api/session/logout", (c) => {
    c.header("cache-control", "no-store");
    if (adminCookieValid(c.req.header("cookie"))) bumpAdminEpoch();
    c.header("set-cookie", clearedSessionCookie(cookieSecure(c.req.header("x-forwarded-proto"))));
    return c.json({ ok: true });
  });

  app.get("/api/mcp", async (c) => c.json(await mcpStatusPayload(c)));
  app.get("/api/mcp/tools", async (c) => c.json(await mcpStatusPayload(c)));

  app.get("/api/gpu/status", async (c) => c.json(await gpuArbiter.status()));

  app.get("/api/gpu/queue", (c) => c.json(gpuArbiter.queueList()));

  app.post("/api/gpu/acquire", async (c) => {
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const client = String(body.client || "unknown");
    const ttlSeconds = parseOptionalNumber(body.ttlSeconds);
    const vramMiB = parseOptionalNumber(body.vramMiB);
    const exclusive = parseOptionalBool(body.exclusive);
    const wait = Boolean(body.wait);
    const timeoutMs = parseTimeoutMs(body.timeoutMs ?? (body.timeoutSeconds != null ? Number(body.timeoutSeconds) * 1000 : undefined));
    const result = wait
      ? await gpuArbiter.waitForGrant(client, timeoutMs, { ttlSeconds, vramMiB, exclusive })
      : await gpuArbiter.acquire(client, ttlSeconds, { vramMiB, exclusive });
    if (!result.granted && result.reason === "timeout") {
      return c.json(result, 408);
    }
    return c.json(result);
  });

  app.get("/api/gpu/wait", async (c) => {
    const client = String(c.req.query("client") || "unknown");
    const timeoutMs = parseTimeoutMs(c.req.query("timeoutMs"));
    const ttlSeconds = parseOptionalNumber(c.req.query("ttlSeconds"));
    const vramMiB = parseOptionalNumber(c.req.query("vramMiB"));
    const exclusive = parseOptionalBool(c.req.query("exclusive"));
    const result = await gpuArbiter.waitForGrant(client, timeoutMs, { ttlSeconds, vramMiB, exclusive });
    if (!result.granted && result.reason === "timeout") {
      return c.json(result, 408);
    }
    return c.json(result);
  });

  app.get("/api/gpu/events", (c) => {
    const filter = c.req.query("client") || undefined;
    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache, no-transform");
    return streamSSE(c, async (stream) => {
      const unsub = gpuArbiter.subscribe((event, payload) => {
        if (stream.closed || stream.aborted) return;
        if (!sseVisible(filter, event, payload)) return;
        void stream.writeSSE({ event, data: JSON.stringify(payload) });
      });
      const stop = new Promise<void>((resolve) => {
        stream.onAbort(() => resolve());
        const sig = c.req.raw.signal;
        if (sig.aborted) resolve();
        else sig.addEventListener("abort", () => resolve(), { once: true });
      });
      const heartbeat = (async () => {
        while (!stream.closed && !stream.aborted) {
          await stream.write(": heartbeat\n\n");
          await stream.sleep(15_000);
        }
      })();
      await Promise.race([stop, heartbeat]);
      unsub();
    });
  });

  app.post("/api/gpu/release", async (c) => {
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    return c.json(
      await gpuArbiter.release({
        leaseId: body.leaseId ? String(body.leaseId) : undefined,
        client: body.client ? String(body.client) : undefined,
      }),
    );
  });

  app.post("/api/gpu/priority", async (c) => {
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const client = String(body.client || "");
    const priority = Number(body.priority);
    if (!client || Number.isNaN(priority)) {
      return c.json({ error: "client and priority required" }, 400);
    }
    return c.json(gpuArbiter.setPriority(client, priority));
  });

  app.get("/api/apps", async (c) => {
    // Additif : chaque app a `group`, la réponse a `groups` (voir /api/apps/groups).
    const listed = await listAppsGrouped();
    return c.json(listed);
  });

  app.get("/api/apps/groups", async (c) => {
    const listed = await listAppsGrouped();
    return c.json({ ok: listed.ok, source: listed.source, error: listed.error, groups: listed.groups, hiddenApps: listed.hiddenApps, overrides: loadOverrides() });
  });

  app.put("/api/apps/groups/overrides", async (c) => {
    const body = (await c.req.json().catch(() => null)) as unknown;
    if (!body || typeof body !== "object") return c.json({ ok: false, error: "JSON object expected" }, 400);
    return c.json({ ok: true, overrides: saveOverrides(body) });
  });

  app.get("/api/apps/watchdog", (c) => {
    const host = c.req.header("x-forwarded-host") || c.req.header("host") || "";
    const proto = (c.req.header("x-forwarded-proto") || "http").split(",")[0].trim();
    const base =
      process.env.PUBLIC_BASE_URL?.replace(/\/$/, "") ||
      (host ? `${proto}://${host.split(",")[0].trim()}` : "");
    const st = imageWatchdog.status();
    return c.json({
      ok: true,
      ...st,
      webhookUrl: base ? `${base}/api/apps/webhook` : "/api/apps/webhook",
      publicBaseUrl: base || null,
    });
  });

  app.patch("/api/apps/watchdog", async (c) => {
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const patch: { enabled?: boolean; intervalMinutes?: number; rotateSecret?: boolean } = {};
    if (body.enabled != null) {
      const b = parseOptionalBool(body.enabled);
      if (b == null) return c.json({ ok: false, error: "enabled must be boolean" }, 400);
      patch.enabled = b;
    }
    if (body.intervalMinutes != null) {
      const n = Number(body.intervalMinutes);
      if (!Number.isFinite(n)) return c.json({ ok: false, error: "intervalMinutes invalid" }, 400);
      patch.intervalMinutes = Math.floor(n);
    }
    if (parseOptionalBool(body.rotateSecret) === true) {
      if (imageWatchdog.effectiveSecret().source === "env") {
        return c.json(
          {
            ok: false,
            error: "Secret fixé par IMAGE_WEBHOOK_SECRET (env) — retire la variable pour régénérer depuis l'UI",
          },
          400,
        );
      }
      patch.rotateSecret = true;
    }
    const host = c.req.header("x-forwarded-host") || c.req.header("host") || "";
    const proto = (c.req.header("x-forwarded-proto") || "http").split(",")[0].trim();
    const base =
      process.env.PUBLIC_BASE_URL?.replace(/\/$/, "") ||
      (host ? `${proto}://${host.split(",")[0].trim()}` : "");
    const st = imageWatchdog.updateConfig(patch);
    return c.json({
      ok: true,
      ...st,
      webhookUrl: base ? `${base}/api/apps/webhook` : "/api/apps/webhook",
      publicBaseUrl: base || null,
    });
  });

  app.post("/api/apps/watchdog/run", async (c) => {
    try {
      const run = await imageWatchdog.enqueue("manual");
      return c.json({ ok: true, run, ...imageWatchdog.status() });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.post("/api/apps/webhook", async (c) => {
    const auth = c.req.header("authorization");
    const secret = c.req.header("x-webhook-secret");
    if (!imageWatchdog.effectiveSecret().secret) {
      return c.json({ ok: false, error: "webhook secret not configured" }, 503);
    }
    if (!verifyWebhookSecret(auth, secret)) {
      return c.json({ ok: false, error: "unauthorized" }, 401);
    }
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const images: string[] = [];
    if (typeof body.image === "string" && body.image.trim()) images.push(body.image.trim());
    if (Array.isArray(body.images)) {
      for (const img of body.images) {
        if (typeof img === "string" && img.trim()) images.push(img.trim());
      }
    }
    try {
      const run = await imageWatchdog.enqueue("webhook", images.length ? images : undefined);
      return c.json({ ok: true, run });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  // ── NAS health: disks, hardware, app updates, config backups ──
  app.get("/api/disks", async (c) => {
    try {
      return c.json(diskReportSummary(await diskReport(c.req.query("refresh") === "1" ? 0 : 30_000)));
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.get("/api/disks/:device/smart", async (c) => {
    const { disks } = await listDisks();
    const disk = resolveDisk(disks, c.req.param("device"));
    if (!disk) return c.json({ ok: false, error: "unknown disk" }, 404);
    const p = await powerState(disk);
    return c.json({ device: disk.path, kind: disk.kind, model: disk.model, power: p.state, smart: await readSmart(disk, { power: p.state, withAttributes: true }) });
  });

  // ── Ghost volumes (ZimaOS storage database): scan, preview, remove (confirm), restore ──
  app.get("/api/storage/stale-volumes", async (c) => {
    try {
      const r = await scanStaleVolumes();
      return c.json({ ...r, reasonText: REASON_TEXT, backups: listStaleBackups() });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  const staleError = (c: any, e: any) => c.json({ ok: false, refused: e instanceof StaleRefused, error: e?.message || String(e) }, e instanceof StaleRefused ? 400 : 500);

  app.post("/api/storage/stale-volumes/preview", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { key?: string; uuid?: string };
    try {
      return c.json(await removeStaleVolume({ key: String(body.key || ""), uuid: String(body.uuid || ""), dryRun: true }));
    } catch (e: any) {
      return staleError(c, e);
    }
  });

  app.post("/api/storage/stale-volumes/remove", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { key?: string; uuid?: string; confirm?: boolean };
    if (body.confirm !== true) return c.json({ ok: false, refused: true, error: "confirm=true is required" }, 400);
    try {
      return c.json(await removeStaleVolume({ key: String(body.key || ""), uuid: String(body.uuid || ""), confirm: true }));
    } catch (e: any) {
      return staleError(c, e);
    }
  });

  app.post("/api/storage/stale-volumes/restore", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { backupId?: string; confirm?: boolean };
    try {
      return c.json(await restoreStaleVolume({ backupId: String(body.backupId || ""), confirm: body.confirm === true }));
    } catch (e: any) {
      return staleError(c, e);
    }
  });

  let hwCache: { at: number; body: unknown } | null = null;
  app.get("/api/hardware", async (c) => {
    if (!hwCache || Date.now() - hwCache.at > 5_000) {
      const [info, chips] = await Promise.all([hardwareInfo(), readHwmon()]);
      hwCache = { at: Date.now(), body: { ...info, sensors: chips } };
    }
    return c.json(hwCache.body);
  });

  app.get("/api/hardware/processes", async (c) => {
    const sort = c.req.query("sort") === "memory" ? "memory" : "cpu";
    return c.json(await topProcesses({ sortBy: sort, limit: Number(c.req.query("limit")) || 12 }));
  });

  let ctCache: { at: number; key: string; body: unknown } | null = null;
  app.get("/api/hardware/containers", async (c) => {
    const sort = c.req.query("sort") === "memory" ? "memory" : "cpu";
    if (!ctCache || ctCache.key !== sort || Date.now() - ctCache.at > 15_000) {
      ctCache = { at: Date.now(), key: sort, body: await topContainers({ sortBy: sort, limit: Number(c.req.query("limit")) || 12 }) };
    }
    return c.json(ctCache.body);
  });

  // ── system.exec : réglages (session admin du dashboard UNIQUEMENT), audit et jobs ──
  // Les jetons Bearer (OAuth MCP, jeton statique) peuvent lire mais jamais activer : un agent ne peut pas s'auto-autoriser.
  app.get("/api/system/exec/settings", (c) => {
    c.header("cache-control", "no-store");
    const s = sysExec.loadSettings();
    return c.json({
      ...s,
      defaultDenyPatterns: sysExec.DEFAULT_DENY_PATTERNS,
      canEdit: adminCookieValid(c.req.header("cookie")),
      runtime: process.env.ZIMATOOLS_RUNTIME || "docker",
      runsAsRoot: typeof process.getuid === "function" && process.getuid() === 0,
      limits: { defaultTimeoutSec: sysExec.DEFAULT_TIMEOUT_SEC, maxTimeoutSec: sysExec.MAX_TIMEOUT_SEC, maxOutputBytes: sysExec.MAX_OUTPUT_BYTES },
    });
  });

  app.put("/api/system/exec/settings", async (c) => {
    c.header("cache-control", "no-store");
    if (!adminCookieValid(c.req.header("cookie"))) {
      return c.json({ ok: false, error: "admin_session_required", error_description: "Réservé à la session admin du dashboard (pas aux jetons MCP/API)." }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as { enabled?: unknown; denyPatterns?: unknown; confirm?: unknown };
    if (body.enabled === true && body.confirm !== true) return c.json({ ok: false, error: "confirm_required" }, 400);
    if (body.denyPatterns !== undefined && !Array.isArray(body.denyPatterns)) return c.json({ ok: false, error: "denyPatterns must be an array" }, 400);
    try {
      const saved = sysExec.saveSettings(
        {
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          denyPatterns: Array.isArray(body.denyPatterns) ? body.denyPatterns.map(String) : undefined,
        },
        "admin (dashboard)",
      );
      return c.json({ ok: true, settings: saved });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, e instanceof sysExec.SettingsError ? 400 : 500);
    }
  });

  app.get("/api/system/exec/audit", (c) => {
    c.header("cache-control", "no-store");
    return c.json({ entries: sysExec.readAudit(Number(c.req.query("limit")) || 200) });
  });

  app.get("/api/system/exec/jobs", (c) => c.json({ jobs: sysExec.recentJobs(20) }));

  app.get("/api/system/exec/jobs/:id", (c) => {
    const job = sysExec.getJob(c.req.param("id"));
    return job ? c.json(job) : c.json({ ok: false, error: "unknown job" }, 404);
  });

  // ── Outils fichiers (*_zimaos) : racines, interrupteur d'écriture (session admin UNIQUEMENT), journal ──
  app.get("/api/fs/settings", (c) => {
    c.header("cache-control", "no-store");
    const s = fsTools.loadFsSettings();
    return c.json({
      ...s,
      roots: fsTools.rootsInfo().map((r) => ({ path: r.path, exists: r.exists })),
      canEdit: adminCookieValid(c.req.header("cookie")),
      limits: { defaultReadBytes: fsTools.DEFAULT_READ_BYTES, maxReadBytes: fsTools.MAX_READ_BYTES, maxWriteBytes: fsTools.MAX_WRITE_BYTES },
    });
  });

  app.put("/api/fs/settings", async (c) => {
    c.header("cache-control", "no-store");
    if (!adminCookieValid(c.req.header("cookie"))) {
      return c.json({ ok: false, error: "admin_session_required", error_description: "Réservé à la session admin du dashboard (pas aux jetons MCP/API)." }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as { writeEnabled?: unknown; confirm?: unknown };
    if (typeof body.writeEnabled !== "boolean") return c.json({ ok: false, error: "writeEnabled must be a boolean" }, 400);
    if (body.writeEnabled === true && body.confirm !== true) return c.json({ ok: false, error: "confirm_required" }, 400);
    try {
      return c.json({ ok: true, settings: fsTools.saveFsSettings({ writeEnabled: body.writeEnabled }, "admin (dashboard)") });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, e instanceof fsTools.FsSettingsError ? 400 : 500);
    }
  });

  app.get("/api/fs/audit", (c) => {
    c.header("cache-control", "no-store");
    return c.json({ entries: fsTools.readFsAudit(Number(c.req.query("limit")) || 200) });
  });

  // ── Mise à jour du module ZimaTools lui-même (même logique que zimatools.update_check / update_apply) ──
  app.get("/api/self-update/check", async (c) => {
    c.header("cache-control", "no-store");
    try {
      return c.json(await selfUpdate.check(c.req.query("refresh") === "1"));
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.post("/api/self-update/apply", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { version?: unknown; confirm?: unknown };
    const out = await selfUpdate.apply(body);
    return c.json(out.body, out.status);
  });

  app.get("/api/apps/updates", (c) => c.json({ ...cachedUpdates(), protection: protectionList(), jobs: recentJobs(10) }));

  app.post("/api/apps/updates/check", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { names?: string[] };
      const r = await checkUpdates({ names: Array.isArray(body.names) ? body.names.map(String) : undefined });
      return c.json({ ...r, protection: protectionList(), jobs: recentJobs(10) });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.put("/api/apps/updates/protection", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { patterns?: unknown };
    if (!Array.isArray(body.patterns)) return c.json({ ok: false, error: "patterns must be an array" }, 400);
    return c.json({ ok: true, protection: saveProtectionList(body.patterns.map(String)) });
  });

  app.post("/api/apps/:name/update", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean };
    try {
      return c.json({ ok: true, job: await startAppUpdate({ name: c.req.param("name"), confirm: body.confirm === true }) });
    } catch (e: any) {
      return c.json({ ok: false, refused: e instanceof UpdateRefused, error: e?.message || String(e) }, e instanceof UpdateRefused ? 400 : 500);
    }
  });

  app.get("/api/apps/updates/jobs/:id", (c) => {
    const job = getJob(c.req.param("id"));
    return job ? c.json(job) : c.json({ ok: false, error: "unknown job" }, 404);
  });

  app.get("/api/config-backups", (c) => c.json({ backups: listBackups() }));

  app.post("/api/config-backups", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { names?: string[]; note?: string };
    try {
      const r = await createBackup({ names: Array.isArray(body.names) ? body.names.map(String) : undefined, note: body.note });
      return c.json({ ok: true, id: r.id, path: r.path, containers: r.containers.length, skippedFiles: r.skippedFiles });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.post("/api/config-backups/:id/restore", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      return c.json(
        await restoreBackup({
          backupId: c.req.param("id"),
          names: Array.isArray(body.names) ? body.names.map(String) : undefined,
          dryRun: body.dryRun !== false,
          confirm: body.confirm === true,
          targetDir: typeof body.targetDir === "string" ? body.targetDir : undefined,
          composeUp: body.composeUp === true,
          recreateMissing: body.recreateMissing === true,
        }),
      );
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 400);
    }
  });

  app.get("/api/docker/containers", async (c) => {
    const listed = await listContainersLegacy();
    return c.json(listed);
  });

  app.post("/api/docker/containers/:id/start", async (c) => {
    const id = c.req.param("id");
    try {
      await DockerSSH.startContainer(id);
      return c.json({ ok: true, action: "start", id });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.post("/api/docker/containers/:id/stop", async (c) => {
    const id = c.req.param("id");
    try {
      await DockerSSH.stopContainer(id);
      return c.json({ ok: true, action: "stop", id });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.post("/api/docker/containers/:id/restart", async (c) => {
    const id = c.req.param("id");
    try {
      await DockerSSH.restartContainer(id);
      return c.json({ ok: true, action: "restart", id });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.delete("/api/docker/containers/:id", async (c) => {
    const id = c.req.param("id");
    try {
      await DockerSSH.removeContainer(id, true);
      return c.json({ ok: true, action: "remove", id });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  app.post("/api/docker/containers/:id/start-recover", async (c) => {
    const id = c.req.param("id");
    try {
      const message = await DockerSSH.startContainerRecoverPort(id);
      return c.json({ ok: true, action: "start-recover", id, message });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || String(e) }, 500);
    }
  });

  void imageWatchdog.status();

  return app;
}

export function startHttpApi(port: number) {
  const app = createHttpApp();
  serve({ fetch: app.fetch, port, hostname: process.env.API_HOST || "0.0.0.0" }, (info) => {
    console.log(`[zimatools] REST API listening on http://${info.address}:${info.port}`);
  });
  return app;
}
