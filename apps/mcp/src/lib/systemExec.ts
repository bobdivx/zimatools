// system.exec: lets an MCP agent run a shell command on the NAS (optionally as root).
// OFF by default. Only the admin (dashboard session) can turn it on; the setting is signed with a key
// derived from ZIMATOOLS_ADMIN_PASSWORD, so an agent that can write files cannot switch it on.
// The deny list is a guard rail against known mistakes, NOT a sandbox. Design: docs/system-exec.md.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensurePrivateDir, writePrivateFile } from "./dataDir.js";

export const DEFAULT_TIMEOUT_SEC = 120;
export const MAX_TIMEOUT_SEC = 900;
export const MAX_OUTPUT_BYTES = 64 * 1024;
export const MAX_COMMAND_CHARS = 8000;
const KILL_GRACE_MS = 5000;
const AUDIT_MAX_BYTES = 2 * 1024 * 1024;
const AUDIT_KEEP_LINES = 2000;
const KEEP_JOBS = 50;

/** Regular expressions (case-insensitive) matched against the command with quotes removed. */
export const DEFAULT_DENY_PATTERNS = [
  // stop / modify / delete the protected containers (Ollama, Popcorn)
  '\\b(docker|podman|nerdctl)\\b.*\\b(stop|kill|rm|rmi|restart|pause|update|rename|down|commit)\\b.*\\b(ollama|popcornn-server)\\b',
  '\\b(docker|podman|nerdctl)\\b.*\\b(ollama|popcornn-server)\\b.*\\b(stop|kill|rm|restart|pause|update|rename)\\b',
  // chmod on /tmp itself (must stay 1777 root:root)
  '\\bchmod\\b.*\\s/tmp/?(?=$|[\\s;&|)])',
  // wiping the root filesystem / formatting
  '\\brm\\s+(-\\S+\\s+)*-\\S*[rR]\\S*\\s+(-\\S+\\s+)*/\\*?(?=$|[\\s;&|])',
  '\\bmkfs(\\.\\w+)?\\b',
];

export interface ExecSettings {
  enabled: boolean;
  denyPatterns: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

interface SignedFile extends ExecSettings {
  mac?: string;
}

export interface ExecEnv {
  env?: NodeJS.ProcessEnv;
  /** test hook */
  spawnImpl?: typeof spawn;
  isRoot?: boolean;
  now?: () => number;
}

const envOf = (d?: ExecEnv) => d?.env ?? process.env;
const baseDir = (d?: ExecEnv) => path.join(dataDir(envOf(d)), "system-exec");
const settingsFile = (d?: ExecEnv) => path.join(baseDir(d), "settings.json");
const auditFile = (d?: ExecEnv) => path.join(baseDir(d), "audit.jsonl");
const jobsDir = (d?: ExecEnv) => path.join(baseDir(d), "jobs");

function adminKey(env: NodeJS.ProcessEnv): Buffer | null {
  const pw = (env.ZIMATOOLS_ADMIN_PASSWORD || "").trim();
  if (!pw) return null;
  return createHash("sha256").update("zimatools-system-exec:v1:" + pw).digest();
}

function macOf(key: Buffer, s: ExecSettings) {
  const body = JSON.stringify({ enabled: s.enabled, denyPatterns: s.denyPatterns, updatedAt: s.updatedAt, updatedBy: s.updatedBy });
  return createHmac("sha256", key).update(body).digest("hex");
}

/** ZIMATOOLS_SYSTEM_EXEC=off|disabled|0 locks the feature off whatever the saved setting says. */
export function lockedByEnv(env: NodeJS.ProcessEnv = process.env) {
  return /^(off|disabled?|0|false|no)$/i.test((env.ZIMATOOLS_SYSTEM_EXEC || "").trim());
}

export function defaultSettings(): ExecSettings {
  return { enabled: false, denyPatterns: [...DEFAULT_DENY_PATTERNS], updatedAt: null, updatedBy: null };
}

export type LoadedSettings = ExecSettings & { tampered: boolean; locked: boolean; adminPassword: boolean };

/**
 * Saved settings. A missing, unreadable or unsigned/tampered file (or no admin password) => disabled.
 * "tampered" tells the UI why.
 */
export function loadSettings(d?: ExecEnv): LoadedSettings {
  const env = envOf(d);
  const key = adminKey(env);
  const base = { locked: lockedByEnv(env), adminPassword: Boolean(key) };
  let raw: SignedFile;
  try {
    raw = JSON.parse(fs.readFileSync(settingsFile(d), "utf8"));
  } catch {
    return { ...defaultSettings(), tampered: false, ...base };
  }
  const s: ExecSettings = {
    enabled: raw.enabled === true,
    denyPatterns: Array.isArray(raw.denyPatterns) ? raw.denyPatterns.map(String) : [...DEFAULT_DENY_PATTERNS],
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    updatedBy: typeof raw.updatedBy === "string" ? raw.updatedBy : null,
  };
  let valid = false;
  if (key && typeof raw.mac === "string" && /^[0-9a-f]{64}$/.test(raw.mac)) {
    valid = timingSafeEqual(Buffer.from(raw.mac, "hex"), Buffer.from(macOf(key, s), "hex"));
  }
  if (!valid) {
    // Unsigned or edited outside the dashboard: off, and the default deny list comes back.
    return { ...defaultSettings(), updatedAt: s.updatedAt, updatedBy: s.updatedBy, tampered: true, ...base };
  }
  return { ...s, enabled: s.enabled && !base.locked, tampered: false, ...base };
}

export class SettingsError extends Error {}

/** Called only from the admin-session HTTP route (never from MCP). */
export function saveSettings(patch: { enabled?: boolean; denyPatterns?: string[] }, who: string, d?: ExecEnv): LoadedSettings {
  const env = envOf(d);
  const key = adminKey(env);
  if (!key) throw new SettingsError("ZIMATOOLS_ADMIN_PASSWORD is not set: system.exec cannot be enabled.");
  if (patch.enabled && lockedByEnv(env)) throw new SettingsError("Locked off by ZIMATOOLS_SYSTEM_EXEC=off.");
  const cur = loadSettings(d);
  let deny = cur.denyPatterns;
  if (patch.denyPatterns) {
    deny = [...new Set(patch.denyPatterns.map((p) => String(p).trim()).filter(Boolean))];
    if (deny.length > 100) throw new SettingsError("Too many patterns (max 100).");
    for (const p of deny) {
      if (p.length > 500) throw new SettingsError("Pattern too long (max 500 chars).");
      try {
        new RegExp(p, "i");
      } catch {
        throw new SettingsError("Invalid regular expression: " + p);
      }
    }
  }
  const next: ExecSettings = {
    enabled: patch.enabled ?? cur.enabled,
    denyPatterns: deny,
    updatedAt: new Date((d?.now ?? Date.now)()).toISOString(),
    updatedBy: who.slice(0, 80),
  };
  ensurePrivateDir(baseDir(d));
  writePrivateFile(settingsFile(d), JSON.stringify({ ...next, mac: macOf(key, next) }, null, 2));
  appendAudit({ id: "settings", at: next.updatedAt!, who: next.updatedBy!, event: "settings", enabled: next.enabled, denyPatterns: deny.length }, d);
  return loadSettings(d);
}

// ───────────────────────── masking ─────────────────────────

const SECRET_ENV_RE = /(PASS|PASSWORD|TOKEN|SECRET|KEY|CREDENTIAL)/i;

/** Masks obvious secrets. Best effort: never rely on it to protect a secret you type in a command. */
export function maskSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!text) return text;
  let out = text;
  for (const [k, v] of Object.entries(env)) {
    if (!v || v.length < 6 || !SECRET_ENV_RE.test(k)) continue;
    out = out.split(v).join("***");
  }
  return out
    .replace(/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "$1 ***")
    .replace(/((?:^|[\s"'{,;&?])-{0,2}[\w.-]*(?:pass(?:word|wd)?|token|secret|api[_-]?key|access[_-]?key)[\w.-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;&]+)/gi, "$1***")
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@]+:)[^\s@\/]+@/gi, "$1***@")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, "***")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "***PRIVATE KEY***");
}

// ───────────────────────── audit ─────────────────────────

export interface AuditEntry {
  id: string;
  at: string;
  who: string;
  event: "start" | "finish" | "refused" | "settings";
  command?: string;
  root?: boolean;
  cwd?: string;
  background?: boolean;
  status?: string;
  exitCode?: number | null;
  signal?: string | null;
  durationMs?: number;
  reason?: string;
  enabled?: boolean;
  denyPatterns?: number;
}

export function appendAudit(e: AuditEntry, d?: ExecEnv) {
  try {
    ensurePrivateDir(baseDir(d));
    const file = auditFile(d);
    fs.appendFileSync(file, JSON.stringify(e) + "\n", { mode: 0o600 });
    if (fs.statSync(file).size > AUDIT_MAX_BYTES) {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n");
      writePrivateFile(file, lines.slice(-AUDIT_KEEP_LINES).join("\n") + "\n");
    }
  } catch (err) {
    console.error("[zimatools] system.exec audit write failed:", (err as Error).message);
  }
}

export function readAudit(limit = 200, d?: ExecEnv): AuditEntry[] {
  try {
    const lines = fs.readFileSync(auditFile(d), "utf8").trim().split("\n").filter(Boolean);
    return lines
      .slice(-Math.max(1, Math.min(limit, AUDIT_KEEP_LINES)))
      .map((l) => {
        try {
          return JSON.parse(l) as AuditEntry;
        } catch {
          return null;
        }
      })
      .filter((x): x is AuditEntry => Boolean(x))
      .reverse();
  } catch {
    return [];
  }
}

// ───────────────────────── guard rails ─────────────────────────

/** Returns the deny pattern a command matches, or null. Quotes, backslashes and backticks are removed first. */
export function deniedBy(command: string, patterns: string[]): string | null {
  const flat = command.replace(/["'\\\u0060]/g, "").replace(/\s+/g, " ");
  for (const p of patterns) {
    try {
      if (new RegExp(p, "i").test(flat)) return p;
    } catch {
      /* invalid pattern: ignored (validated on save) */
    }
  }
  return null;
}

// ───────────────────────── output ─────────────────────────

/** Keeps the first and the last half of the limit; counts everything. */
export class BoundedOutput {
  private head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer = Buffer.alloc(0);
  total = 0;
  constructor(private limit = MAX_OUTPUT_BYTES) {}
  push(chunk: Buffer) {
    this.total += chunk.length;
    const half = Math.floor(this.limit / 2);
    if (this.headLen < half) {
      const take = chunk.subarray(0, half - this.headLen);
      this.head.push(take);
      this.headLen += take.length;
      chunk = chunk.subarray(take.length);
    }
    if (chunk.length) {
      const joined = Buffer.concat([this.tail, chunk]);
      this.tail = joined.subarray(Math.max(0, joined.length - (this.limit - half)));
    }
  }
  get truncated() {
    return this.total > this.headLen + this.tail.length;
  }
  text() {
    const head = Buffer.concat(this.head).toString("utf8");
    if (!this.truncated) return head + this.tail.toString("utf8");
    const skipped = this.total - this.headLen - this.tail.length;
    return head + "\n…[" + skipped + " bytes truncated]…\n" + this.tail.toString("utf8");
  }
}

// ───────────────────────── execution ─────────────────────────

export interface ExecRequest {
  command: string;
  confirm: boolean;
  root?: boolean;
  timeoutSec?: number;
  cwd?: string;
  background?: boolean;
  who?: string;
}

export type JobStatus = "running" | "ok" | "failed" | "timeout" | "lost";

export interface ExecJob {
  id: string;
  command: string;
  root: boolean;
  cwd: string;
  background: boolean;
  status: JobStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  exitCode: number | null;
  signal: string | null;
  timeoutSec: number;
  stdout: string;
  stderr: string;
  stdoutBytes: number;
  stderrBytes: number;
  truncated: boolean;
}

export class ExecRefused extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

interface Live {
  job: ExecJob;
  out: BoundedOutput;
  err: BoundedOutput;
  done: Promise<ExecJob>;
}
const running = new Map<string, Live>();

function childEnv(root: boolean): NodeJS.ProcessEnv {
  // Never pass ZimaTools' own environment (admin password, tokens) to the command.
  return {
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: root ? "/root" : "/tmp",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TERM: "dumb",
    ZIMATOOLS_SYSTEM_EXEC: "1",
  };
}

function saveJob(job: ExecJob, d?: ExecEnv) {
  try {
    const dir = jobsDir(d);
    ensurePrivateDir(dir);
    writePrivateFile(path.join(dir, job.id + ".json"), JSON.stringify(job));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    if (files.length > KEEP_JOBS) {
      const sorted = files.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t);
      for (const { f } of sorted.slice(0, files.length - KEEP_JOBS)) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch {
    /* best effort */
  }
}

function snapshot(entry: { job: ExecJob; out: BoundedOutput; err: BoundedOutput }, env: NodeJS.ProcessEnv): ExecJob {
  return {
    ...entry.job,
    stdout: maskSecrets(entry.out.text(), env),
    stderr: maskSecrets(entry.err.text(), env),
    stdoutBytes: entry.out.total,
    stderrBytes: entry.err.total,
    truncated: entry.out.truncated || entry.err.truncated,
  };
}

export function getJob(id: string, d?: ExecEnv): ExecJob | null {
  if (!/^[a-z0-9-]{6,64}$/.test(id)) return null;
  const live = running.get(id);
  if (live) return snapshot(live, envOf(d));
  try {
    const job = JSON.parse(fs.readFileSync(path.join(jobsDir(d), id + ".json"), "utf8")) as ExecJob;
    // Saved as running but not in memory: ZimaTools restarted while it ran.
    if (job.status === "running") return { ...job, status: "lost" };
    return job;
  } catch {
    return null;
  }
}

export type JobSummary = Omit<ExecJob, "stdout" | "stderr">;

export function recentJobs(limit = 20, d?: ExecEnv): JobSummary[] {
  const out = new Map<string, ExecJob>();
  try {
    for (const f of fs.readdirSync(jobsDir(d)).filter((x) => x.endsWith(".json"))) {
      const j = getJob(f.slice(0, -5), d);
      if (j) out.set(j.id, j);
    }
  } catch {
    /* none */
  }
  for (const id of running.keys()) {
    const j = getJob(id, d);
    if (j) out.set(id, j);
  }
  return [...out.values()]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit)
    .map(({ stdout: _o, stderr: _e, ...rest }) => rest);
}

function refuse(req: ExecRequest, who: string, code: string, message: string, d?: ExecEnv): never {
  appendAudit(
    {
      id: "refused-" + randomBytes(4).toString("hex"),
      at: new Date((d?.now ?? Date.now)()).toISOString(),
      who,
      event: "refused",
      command: maskSecrets(String(req.command ?? "").slice(0, 2000), envOf(d)),
      root: Boolean(req.root),
      reason: code,
    },
    d,
  );
  throw new ExecRefused(code, message);
}

/**
 * Runs a command (bash -c). Foreground: resolves when it ends. Background: resolves at once with the
 * running job; poll with getJob(). Throws ExecRefused when a guard rail says no (audited as well).
 */
export async function runCommand(req: ExecRequest, d?: ExecEnv): Promise<ExecJob> {
  const env = envOf(d);
  const who = (req.who || "mcp").slice(0, 80);
  const settings = loadSettings(d);
  if (settings.locked) refuse(req, who, "locked", "system.exec is locked off on this NAS (ZIMATOOLS_SYSTEM_EXEC=off).", d);
  if (!settings.enabled) {
    refuse(
      req,
      who,
      "disabled",
      "system.exec is disabled. Only the NAS admin can turn it on, from the ZimaTools dashboard (MCP page, Commands). It cannot be enabled through MCP.",
      d,
    );
  }
  if (req.confirm !== true) refuse(req, who, "confirm_required", "Set confirm=true only after the user agreed to run this exact command.", d);
  const command = String(req.command ?? "");
  if (!command.trim()) refuse(req, who, "empty", "Empty command.", d);
  if (command.length > MAX_COMMAND_CHARS || command.includes("\u0000")) {
    refuse(req, who, "too_long", "Command too long (max " + MAX_COMMAND_CHARS + " chars) or contains NUL.", d);
  }
  const hit = deniedBy(command, settings.denyPatterns);
  if (hit) refuse(req, who, "denied", "Refused by the deny list (" + hit + "). It is a guard rail, not a sandbox; only the admin can change it, from the dashboard.", d);
  const isRoot = d?.isRoot ?? (typeof process.getuid === "function" && process.getuid() === 0);
  const root = req.root === true;
  if (root && !isRoot) refuse(req, who, "not_root", "root=true requested but ZimaTools does not run as root here (Docker runtime?).", d);
  const cwd = req.cwd?.trim() || (root ? "/root" : "/tmp");
  if (!path.isAbsolute(cwd)) refuse(req, who, "bad_cwd", "cwd must be an absolute path.", d);
  const asked = Math.floor(Number(req.timeoutSec ?? DEFAULT_TIMEOUT_SEC));
  const timeoutSec = Math.max(1, Math.min(MAX_TIMEOUT_SEC, Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_TIMEOUT_SEC));

  const now = d?.now ?? Date.now;
  const id = "x" + new Date(now()).toISOString().replace(/\D/g, "").slice(0, 14) + "-" + randomBytes(4).toString("hex");
  const job: ExecJob = {
    id,
    command: maskSecrets(command, env),
    root,
    cwd,
    background: Boolean(req.background),
    status: "running",
    startedAt: new Date(now()).toISOString(),
    finishedAt: null,
    durationMs: null,
    exitCode: null,
    signal: null,
    timeoutSec,
    stdout: "",
    stderr: "",
    stdoutBytes: 0,
    stderrBytes: 0,
    truncated: false,
  };
  const opts: SpawnOptions = { cwd, env: childEnv(root), detached: true, stdio: ["ignore", "pipe", "pipe"] };
  // Not root mode while ZimaTools runs as root: drop to nobody (65534).
  if (!root && isRoot) Object.assign(opts, { uid: 65534, gid: 65534 });
  const out = new BoundedOutput();
  const err = new BoundedOutput();
  const t0 = now();
  let child: ChildProcess;
  try {
    child = (d?.spawnImpl ?? spawn)("/bin/bash", ["-c", command], opts);
  } catch (e) {
    refuse(req, who, "spawn_failed", "Could not start the command: " + (e as Error).message, d);
  }
  appendAudit({ id, at: job.startedAt, who, event: "start", command: job.command, root, cwd, background: job.background }, d);

  let timedOut = false;
  const killGroup = (sig: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        /* gone */
      }
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup("SIGTERM");
    setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref?.();
  }, timeoutSec * 1000);
  timer.unref?.();
  child.stdout?.on("data", (c: Buffer) => out.push(Buffer.from(c)));
  child.stderr?.on("data", (c: Buffer) => err.push(Buffer.from(c)));

  const entry: Live = { job, out, err, done: Promise.resolve(job) };
  entry.done = new Promise<ExecJob>((resolve) => {
    let finished = false;
    const finish = (code: number | null, signal: string | null, spawnError?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (spawnError) err.push(Buffer.from(spawnError));
      job.exitCode = code;
      job.signal = signal;
      job.finishedAt = new Date(now()).toISOString();
      job.durationMs = now() - t0;
      job.status = timedOut ? "timeout" : code === 0 ? "ok" : "failed";
      const final = snapshot(entry, env);
      running.delete(id);
      saveJob(final, d);
      appendAudit(
        {
          id,
          at: final.finishedAt!,
          who,
          event: "finish",
          command: final.command,
          root,
          cwd,
          background: job.background,
          status: final.status,
          exitCode: code,
          signal,
          durationMs: final.durationMs!,
        },
        d,
      );
      resolve(final);
    };
    child.on("error", (e) => finish(null, null, String(e.message)));
    child.on("close", (code, signal) => finish(code, signal));
  });
  running.set(id, entry);
  saveJob(snapshot(entry, env), d);
  if (job.background) return snapshot(entry, env);
  return entry.done;
}

/** Waits for a running job (tests, HTTP long-poll). Null when it is not running. */
export async function waitJob(id: string): Promise<ExecJob | null> {
  const live = running.get(id);
  return live ? live.done : null;
}
