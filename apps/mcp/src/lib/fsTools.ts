// Direct file-system tools for the *_zimaos MCP tools.
// ZimaOS 1.8 no longer exposes the /v1/files, /v1/search, /v1/storage and /v1/folder routes the old
// tools called (and they needed a ZimaOS session token, ZIMAOS_API_TOKEN, that expires). The ZimaTools
// module runs as root on the NAS, so these tools now read the disk directly, confined to allowed roots.
//
// Safety model (docs/fs-tools.md):
//  - every path is resolved with realpath (symlinks followed) and must stay inside an allowed root
//    (default /media and /DATA, ZIMATOOLS_FS_ROOTS to change) ; the ZimaTools data dir (secrets) is never reachable;
//  - reading is on by default, with size caps;
//  - writing (write/edit/create directory) is OFF by default. Only the admin dashboard session can turn it on;
//    the setting is signed with a key derived from ZIMATOOLS_ADMIN_PASSWORD (same scheme as system.exec), so an
//    agent that can write files cannot switch it on. ZIMATOOLS_FS_WRITE=off locks it off. Every write is audited.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensurePrivateDir, writePrivateFile } from "./dataDir.js";

export const DEFAULT_ROOTS = ["/media", "/DATA"];
export const DEFAULT_READ_BYTES = 256 * 1024;
export const MAX_READ_BYTES = 2 * 1024 * 1024;
export const MAX_WRITE_BYTES = 5 * 1024 * 1024;
export const MAX_LIST_ENTRIES = 2000;
export const DEFAULT_SEARCH_RESULTS = 100;
export const MAX_SEARCH_RESULTS = 1000;
export const SEARCH_MAX_DEPTH = 16;
export const SEARCH_MAX_VISITED = 200_000;
export const SEARCH_TIME_BUDGET_MS = 15_000;
export const SEARCH_CONTENT_MAX_FILE_BYTES = 1024 * 1024;
const AUDIT_MAX_BYTES = 2 * 1024 * 1024;
const AUDIT_KEEP_LINES = 2000;

export interface FsEnv {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

const envOf = (d?: FsEnv) => d?.env ?? process.env;
const baseDir = (d?: FsEnv) => path.join(dataDir(envOf(d)), "fs-tools");
const settingsFile = (d?: FsEnv) => path.join(baseDir(d), "settings.json");
const auditFile = (d?: FsEnv) => path.join(baseDir(d), "audit.jsonl");

export class FsRefused extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

// ───────────────────────── roots ─────────────────────────

/** Configured roots (ZIMATOOLS_FS_ROOTS, separated by ":" or ","), absolute, normalised. */
export function configuredRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = (env.ZIMATOOLS_FS_ROOTS || "").trim();
  const list = raw ? raw.split(/[:,]/) : DEFAULT_ROOTS;
  const out: string[] = [];
  for (const r of list) {
    const t = r.trim();
    if (!t || !path.isAbsolute(t)) continue;
    const n = path.resolve(t);
    if (n === "/") continue; // never the whole file system
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

export interface RootInfo {
  path: string;
  realPath: string | null;
  exists: boolean;
}

export function rootsInfo(d?: FsEnv): RootInfo[] {
  return configuredRoots(envOf(d)).map((p) => {
    try {
      return { path: p, realPath: fs.realpathSync(p), exists: true };
    } catch {
      return { path: p, realPath: null, exists: false };
    }
  });
}

/** Paths that are never reachable, even inside a root: the ZimaTools data dir (admin password, MCP token, OAuth). */
export function deniedPaths(d?: FsEnv): string[] {
  const env = envOf(d);
  const out: string[] = [];
  const add = (p?: string) => {
    if (!p || !path.isAbsolute(p)) return;
    const n = path.resolve(p);
    let real = n;
    try {
      real = fs.realpathSync(n);
    } catch {
      /* not there yet */
    }
    for (const x of [n, real]) if (!out.includes(x)) out.push(x);
  };
  add(dataDir(env));
  for (const p of (env.ZIMATOOLS_FS_DENY || "").split(/[:,]/)) add(p.trim());
  return out;
}

/**
 * True when a path is reserved: the ZimaTools data dir, ZIMATOOLS_FS_DENY entries, and every sibling of the
 * data dir whose name starts with "zimatools" (old runtime dirs, migration backups that hold secrets).
 */
export function denyMatcher(d?: FsEnv): (p: string) => boolean {
  const list = deniedPaths(d);
  const parents = new Set<string>();
  const dd = path.resolve(dataDir(envOf(d)));
  parents.add(path.dirname(dd));
  try {
    parents.add(path.dirname(fs.realpathSync(dd)));
  } catch {
    /* not there yet */
  }
  return (p: string) => {
    if (list.some((den) => inside(p, den))) return true;
    for (const parent of parents) {
      if (parent === "/" || !inside(p, parent) || p === parent) continue;
      const first = p.slice(parent.length).split(path.sep).filter(Boolean)[0] || "";
      if (/^zimatools/i.test(first)) return true;
    }
    return false;
  };
}

export function isDenied(p: string, d?: FsEnv): boolean {
  return denyMatcher(d)(p);
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

export interface Resolved {
  /** what the caller asked for, normalised */
  requested: string;
  /** real path (symlinks resolved); for a path that does not exist yet: real parent + remaining segments */
  real: string;
  exists: boolean;
  root: string;
}

/**
 * Resolves a user path and checks it stays inside an allowed root after following symlinks.
 * A path that does not exist (write/create) is resolved through its nearest existing ancestor.
 */
export function resolveSafe(input: string, d?: FsEnv): Resolved {
  if (typeof input !== "string" || !input.trim()) throw new FsRefused("bad_path", "A path is required.");
  if (input.includes("\0")) throw new FsRefused("bad_path", "Invalid path.");
  const raw = input.trim();
  if (!path.isAbsolute(raw)) throw new FsRefused("bad_path", "Use an absolute path (e.g. /media/Documents). Allowed roots: " + configuredRoots(envOf(d)).join(", "));
  const requested = path.resolve(raw);
  const roots = rootsInfo(d).filter((r) => r.exists) as { path: string; realPath: string }[];
  if (!roots.length) throw new FsRefused("no_roots", "No allowed root exists on this system (ZIMATOOLS_FS_ROOTS=" + configuredRoots(envOf(d)).join(":") + ").");

  // Lexical check first (clear error), then the real one.
  if (!roots.some((r) => inside(requested, r.path) || inside(requested, r.realPath))) {
    throw new FsRefused("outside_roots", "Path outside the allowed directories: " + roots.map((r) => r.path).join(", "));
  }

  let real: string;
  let exists = true;
  try {
    real = fs.realpathSync(requested);
  } catch (e: any) {
    if (e?.code !== "ENOENT") throw new FsRefused("unreadable", e?.code || String(e));
    exists = false;
    // nearest existing ancestor
    let cur = requested;
    const rest: string[] = [];
    for (;;) {
      const parent = path.dirname(cur);
      if (parent === cur) throw new FsRefused("unreadable", "ENOENT");
      rest.unshift(path.basename(cur));
      cur = parent;
      try {
        real = path.join(fs.realpathSync(cur), ...rest);
        break;
      } catch (err: any) {
        if (err?.code !== "ENOENT") throw new FsRefused("unreadable", err?.code || String(err));
      }
    }
    // a dangling symlink as the final component would be followed by writeFile: refuse it.
    try {
      if (fs.lstatSync(requested).isSymbolicLink()) throw new FsRefused("symlink_escape", "Dangling symbolic link: refused.");
    } catch (err) {
      if (err instanceof FsRefused) throw err;
    }
  }
  const root = roots.find((r) => inside(real!, r.realPath));
  if (!root) throw new FsRefused("symlink_escape", "This path resolves (through a symbolic link) outside the allowed directories.");
  if (isDenied(real!, d) || isDenied(requested, d)) throw new FsRefused("denied", "This path is reserved (ZimaTools data and secrets).");
  return { requested, real: real!, exists, root: root.path };
}

// ───────────────────────── write settings (signed) ─────────────────────────

export interface FsSettings {
  writeEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

function adminKey(env: NodeJS.ProcessEnv): Buffer | null {
  const pw = (env.ZIMATOOLS_ADMIN_PASSWORD || "").trim();
  if (!pw) return null;
  return createHash("sha256").update("zimatools-fs-write:v1:" + pw).digest();
}

function macOf(key: Buffer, s: FsSettings) {
  return createHmac("sha256", key).update(JSON.stringify({ writeEnabled: s.writeEnabled, updatedAt: s.updatedAt, updatedBy: s.updatedBy })).digest("hex");
}

/** ZIMATOOLS_FS_WRITE=off|disabled|0 locks writing off whatever the saved setting says. */
export function writeLockedByEnv(env: NodeJS.ProcessEnv = process.env) {
  return /^(off|disabled?|0|false|no)$/i.test((env.ZIMATOOLS_FS_WRITE || "").trim());
}

export type LoadedFsSettings = FsSettings & { tampered: boolean; locked: boolean; adminPassword: boolean };

export function loadFsSettings(d?: FsEnv): LoadedFsSettings {
  const env = envOf(d);
  const key = adminKey(env);
  const base = { locked: writeLockedByEnv(env), adminPassword: Boolean(key) };
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(settingsFile(d), "utf8"));
  } catch {
    return { writeEnabled: false, updatedAt: null, updatedBy: null, tampered: false, ...base };
  }
  const s: FsSettings = {
    writeEnabled: raw?.writeEnabled === true,
    updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null,
    updatedBy: typeof raw?.updatedBy === "string" ? raw.updatedBy : null,
  };
  let valid = false;
  if (key && typeof raw?.mac === "string" && /^[0-9a-f]{64}$/.test(raw.mac)) {
    valid = timingSafeEqual(Buffer.from(raw.mac, "hex"), Buffer.from(macOf(key, s), "hex"));
  }
  if (!valid) return { writeEnabled: false, updatedAt: s.updatedAt, updatedBy: s.updatedBy, tampered: true, ...base };
  return { ...s, writeEnabled: s.writeEnabled && !base.locked, tampered: false, ...base };
}

export class FsSettingsError extends Error {}

/** Called only from the admin-session HTTP route (never from MCP). */
export function saveFsSettings(patch: { writeEnabled?: boolean }, who: string, d?: FsEnv): LoadedFsSettings {
  const env = envOf(d);
  const key = adminKey(env);
  if (!key) throw new FsSettingsError("ZIMATOOLS_ADMIN_PASSWORD is not set: file writing cannot be enabled.");
  if (patch.writeEnabled && writeLockedByEnv(env)) throw new FsSettingsError("Locked off by ZIMATOOLS_FS_WRITE=off.");
  const cur = loadFsSettings(d);
  const next: FsSettings = {
    writeEnabled: patch.writeEnabled ?? cur.writeEnabled,
    updatedAt: new Date((d?.now ?? Date.now)()).toISOString(),
    updatedBy: who.slice(0, 80),
  };
  ensurePrivateDir(baseDir(d));
  writePrivateFile(settingsFile(d), JSON.stringify({ ...next, mac: macOf(key, next) }, null, 2));
  appendFsAudit({ at: next.updatedAt!, who: next.updatedBy!, event: "settings", writeEnabled: next.writeEnabled }, d);
  return loadFsSettings(d);
}

// ───────────────────────── audit ─────────────────────────

export interface FsAuditEntry {
  at: string;
  who: string;
  event: "write" | "edit" | "mkdir" | "refused" | "settings";
  op?: string;
  path?: string;
  bytes?: number;
  created?: boolean;
  reason?: string;
  writeEnabled?: boolean;
}

export function appendFsAudit(e: FsAuditEntry, d?: FsEnv) {
  try {
    ensurePrivateDir(baseDir(d));
    const file = auditFile(d);
    fs.appendFileSync(file, JSON.stringify(e) + "\n", { mode: 0o600 });
    if (fs.statSync(file).size > AUDIT_MAX_BYTES) {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n");
      writePrivateFile(file, lines.slice(-AUDIT_KEEP_LINES).join("\n") + "\n");
    }
  } catch (err) {
    console.error("[zimatools] fs audit write failed:", (err as Error).message);
  }
}

export function readFsAudit(limit = 200, d?: FsEnv): FsAuditEntry[] {
  try {
    const lines = fs.readFileSync(auditFile(d), "utf8").trim().split("\n").filter(Boolean);
    const n = Math.max(1, Math.min(2000, Math.floor(limit) || 200));
    return lines
      .slice(-n)
      .reverse()
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

// ───────────────────────── read operations ─────────────────────────

export interface FileInfo {
  path: string;
  realPath: string;
  name: string;
  type: "file" | "directory" | "symlink" | "other";
  isDir: boolean;
  size: number;
  mode: string;
  uid: number;
  gid: number;
  modified: string;
  created: string;
  entries?: number;
  symlinkTarget?: string;
}

const typeOf = (st: fs.Stats): FileInfo["type"] => (st.isDirectory() ? "directory" : st.isFile() ? "file" : st.isSymbolicLink() ? "symlink" : "other");

export function fileInfo(p: string, d?: FsEnv): FileInfo {
  const r = resolveSafe(p, d);
  if (!r.exists) throw new FsRefused("not_found", "No such file or directory: " + r.requested);
  const st = fs.statSync(r.real);
  const info: FileInfo = {
    path: r.requested,
    realPath: r.real,
    name: path.basename(r.requested) || r.requested,
    type: typeOf(st),
    isDir: st.isDirectory(),
    size: st.size,
    mode: (st.mode & 0o7777).toString(8).padStart(4, "0"),
    uid: st.uid,
    gid: st.gid,
    modified: st.mtime.toISOString(),
    created: st.birthtime.toISOString(),
  };
  try {
    const l = fs.lstatSync(r.requested);
    if (l.isSymbolicLink()) info.symlinkTarget = fs.readlinkSync(r.requested);
  } catch {
    /* ignore */
  }
  if (st.isDirectory()) {
    try {
      info.entries = fs.readdirSync(r.real).length;
    } catch {
      /* unreadable */
    }
  }
  return info;
}

export interface DirEntry {
  name: string;
  type: FileInfo["type"];
  size: number;
  modified: string;
}

export function listDirectory(p: string, opts: { limit?: number; showHidden?: boolean } = {}, d?: FsEnv) {
  const r = resolveSafe(p, d);
  if (!r.exists) throw new FsRefused("not_found", "No such directory: " + r.requested);
  if (!fs.statSync(r.real).isDirectory()) throw new FsRefused("not_a_directory", "Not a directory: " + r.requested);
  const limit = Math.max(1, Math.min(MAX_LIST_ENTRIES, Math.floor(opts.limit ?? 500) || 500));
  const names = fs.readdirSync(r.real).filter((n) => opts.showHidden !== false || !n.startsWith(".")).sort((a, b) => a.localeCompare(b));
  const denied = denyMatcher(d);
  const entries: DirEntry[] = [];
  for (const name of names) {
    if (entries.length >= limit) break;
    const full = path.join(r.real, name);
    if (denied(full)) continue;
    try {
      const l = fs.lstatSync(full);
      entries.push({ name, type: typeOf(l), size: l.size, modified: l.mtime.toISOString() });
    } catch {
      entries.push({ name, type: "other", size: 0, modified: "" });
    }
  }
  entries.sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name));
  return { path: r.requested, total: names.length, truncated: names.length > entries.length, entries };
}

export function readFileSafe(p: string, opts: { maxBytes?: number; offset?: number } = {}, d?: FsEnv) {
  const r = resolveSafe(p, d);
  if (!r.exists) throw new FsRefused("not_found", "No such file: " + r.requested);
  const st = fs.statSync(r.real);
  if (!st.isFile()) throw new FsRefused("not_a_file", "Not a regular file: " + r.requested);
  const max = Math.max(1, Math.min(MAX_READ_BYTES, Math.floor(opts.maxBytes ?? DEFAULT_READ_BYTES) || DEFAULT_READ_BYTES));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0) || 0);
  const len = Math.max(0, Math.min(max, st.size - offset));
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(r.real, "r");
  try {
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, offset + got);
      if (n <= 0) break;
      got += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  const binary = buf.subarray(0, Math.min(buf.length, 8192)).includes(0);
  return {
    path: r.requested,
    size: st.size,
    offset,
    bytes: len,
    truncated: offset + len < st.size,
    binary,
    content: binary ? null : buf.toString("utf8"),
  };
}

export interface SearchHit {
  path: string;
  type: FileInfo["type"];
  match: "name" | "content";
}

/** Case-insensitive name search (and optionally content of small text files), bounded in depth, count and time. */
export function searchFiles(
  query: string,
  opts: { dir?: string; content?: boolean; maxResults?: number; maxDepth?: number } = {},
  d?: FsEnv,
) {
  const q = String(query || "").trim();
  if (!q) throw new FsRefused("bad_query", "A search term is required.");
  const needle = q.toLowerCase();
  const max = Math.max(1, Math.min(MAX_SEARCH_RESULTS, Math.floor(opts.maxResults ?? DEFAULT_SEARCH_RESULTS) || DEFAULT_SEARCH_RESULTS));
  const maxDepth = Math.max(0, Math.min(SEARCH_MAX_DEPTH, Math.floor(opts.maxDepth ?? SEARCH_MAX_DEPTH)));
  const starts = opts.dir ? [resolveSafe(opts.dir, d)] : (rootsInfo(d).filter((x) => x.exists).map((x) => resolveSafe(x.path, d)));
  const denied = denyMatcher(d);
  const deadline = Date.now() + SEARCH_TIME_BUDGET_MS;
  const hits: SearchHit[] = [];
  let visited = 0;
  let stoppedBy: "results" | "time" | "visited" | null = null;
  const seen = new Set<string>();

  const walk = (realDir: string, shownDir: string, depth: number) => {
    if (stoppedBy) return;
    let names: string[];
    try {
      names = fs.readdirSync(realDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (stoppedBy) return;
      if (++visited > SEARCH_MAX_VISITED) return void (stoppedBy = "visited");
      if ((visited & 255) === 0 && Date.now() > deadline) return void (stoppedBy = "time");
      const real = path.join(realDir, name);
      const shown = path.join(shownDir, name);
      if (denied(real)) continue;
      let l: fs.Stats;
      try {
        l = fs.lstatSync(real);
      } catch {
        continue;
      }
      const type = typeOf(l);
      if (name.toLowerCase().includes(needle)) {
        hits.push({ path: shown, type, match: "name" });
      } else if (opts.content && l.isFile() && l.size > 0 && l.size <= SEARCH_CONTENT_MAX_FILE_BYTES) {
        try {
          const buf = fs.readFileSync(real);
          if (!buf.subarray(0, 8192).includes(0) && buf.toString("utf8").toLowerCase().includes(needle)) hits.push({ path: shown, type, match: "content" });
        } catch {
          /* unreadable */
        }
      }
      if (hits.length >= max) return void (stoppedBy = "results");
      // never follow symlinks while walking (no loops, no escape)
      if (l.isDirectory() && depth < maxDepth && !seen.has(real)) {
        seen.add(real);
        walk(real, shown, depth + 1);
      }
    }
  };
  for (const s of starts) {
    if (!s.exists) throw new FsRefused("not_found", "No such directory: " + s.requested);
    if (!fs.statSync(s.real).isDirectory()) throw new FsRefused("not_a_directory", "Not a directory: " + s.requested);
    walk(s.real, s.requested, 1);
    if (stoppedBy) break;
  }
  return { query: q, dirs: starts.map((s) => s.requested), content: Boolean(opts.content), hits, truncated: stoppedBy !== null, stoppedBy, visited };
}

// ───────────────────────── write operations ─────────────────────────

function requireWrite(op: string, p: string, who: string, d?: FsEnv) {
  const s = loadFsSettings(d);
  if (!s.writeEnabled) {
    const reason = s.locked ? "locked_by_env" : s.tampered ? "tampered" : "write_disabled";
    appendFsAudit({ at: new Date((d?.now ?? Date.now)()).toISOString(), who, event: "refused", op, path: String(p).slice(0, 500), reason }, d);
    throw new FsRefused(
      reason,
      s.locked
        ? "File writing is locked off on this NAS (ZIMATOOLS_FS_WRITE=off)."
        : "File writing is disabled. Only the NAS admin can enable it from the ZimaTools dashboard (MCP page > Files); it cannot be enabled through MCP.",
    );
  }
}

function guardedResolve(op: string, p: string, who: string, d?: FsEnv) {
  try {
    return resolveSafe(p, d);
  } catch (e) {
    if (e instanceof FsRefused) appendFsAudit({ at: new Date((d?.now ?? Date.now)()).toISOString(), who, event: "refused", op, path: String(p).slice(0, 500), reason: e.code }, d);
    throw e;
  }
}

function atomicWrite(real: string, content: string, mode?: number) {
  const tmp = path.join(path.dirname(real), "." + path.basename(real) + ".zt-tmp-" + process.pid + "-" + Date.now());
  fs.writeFileSync(tmp, content, { mode: mode ?? 0o644, flag: "wx" });
  try {
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, real);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
}

function checkSize(content: string) {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_WRITE_BYTES) throw new FsRefused("too_large", "Content too large (max " + MAX_WRITE_BYTES / 1024 / 1024 + " MiB).");
  return bytes;
}

/** Creates or overwrites a text file. Parent directory must exist unless createDirs. */
export function writeFileSafe(p: string, content: string, opts: { createDirs?: boolean; who?: string } = {}, d?: FsEnv) {
  const who = opts.who || "mcp";
  requireWrite("write", p, who, d);
  const r = guardedResolve("write", p, who, d);
  const bytes = checkSize(String(content ?? ""));
  let mode: number | undefined;
  if (r.exists) {
    const st = fs.statSync(r.real);
    if (!st.isFile()) throw new FsRefused("not_a_file", "Not a regular file: " + r.requested);
    mode = st.mode & 0o7777;
  } else {
    const parent = path.dirname(r.real);
    if (!fs.existsSync(parent)) {
      if (!opts.createDirs) throw new FsRefused("no_parent", "Parent directory does not exist: " + path.dirname(r.requested) + " (set create_dirs=true).");
      fs.mkdirSync(parent, { recursive: true });
    }
  }
  atomicWrite(r.real, String(content ?? ""), mode);
  appendFsAudit({ at: new Date((d?.now ?? Date.now)()).toISOString(), who, event: "write", path: r.requested, bytes, created: !r.exists }, d);
  return { path: r.requested, bytes, created: !r.exists };
}

/**
 * Edits an existing file: either replaces the whole content, or replaces one exact occurrence of oldText
 * (fails when oldText is missing or appears more than once, unless replaceAll).
 */
export function editFileSafe(
  p: string,
  edit: { content?: string; oldText?: string; newText?: string; replaceAll?: boolean },
  opts: { who?: string } = {},
  d?: FsEnv,
) {
  const who = opts.who || "mcp";
  requireWrite("edit", p, who, d);
  const r = guardedResolve("edit", p, who, d);
  if (!r.exists) throw new FsRefused("not_found", "No such file: " + r.requested + " (use write_file_zimaos to create it).");
  const st = fs.statSync(r.real);
  if (!st.isFile()) throw new FsRefused("not_a_file", "Not a regular file: " + r.requested);
  let next: string;
  let replacements = 0;
  if (typeof edit.oldText === "string" && edit.oldText.length > 0) {
    if (st.size > MAX_WRITE_BYTES) throw new FsRefused("too_large", "File too large to edit (max " + MAX_WRITE_BYTES / 1024 / 1024 + " MiB).");
    const cur = fs.readFileSync(r.real, "utf8");
    const count = cur.split(edit.oldText).length - 1;
    if (count === 0) throw new FsRefused("no_match", "old_text was not found in the file.");
    if (count > 1 && !edit.replaceAll) throw new FsRefused("ambiguous", "old_text appears " + count + " times; make it unique or set replace_all=true.");
    next = cur.split(edit.oldText).join(String(edit.newText ?? ""));
    replacements = count;
  } else if (typeof edit.content === "string") {
    next = edit.content;
  } else {
    throw new FsRefused("bad_edit", "Give either content (full replacement) or old_text/new_text.");
  }
  const bytes = checkSize(next);
  atomicWrite(r.real, next, st.mode & 0o7777);
  appendFsAudit({ at: new Date((d?.now ?? Date.now)()).toISOString(), who, event: "edit", path: r.requested, bytes }, d);
  return { path: r.requested, bytes, replacements };
}

export function createDirectorySafe(p: string, opts: { who?: string } = {}, d?: FsEnv) {
  const who = opts.who || "mcp";
  requireWrite("mkdir", p, who, d);
  const r = guardedResolve("mkdir", p, who, d);
  if (r.exists) {
    if (!fs.statSync(r.real).isDirectory()) throw new FsRefused("not_a_directory", "A file already exists at " + r.requested);
    return { path: r.requested, created: false };
  }
  fs.mkdirSync(r.real, { recursive: true, mode: 0o755 });
  appendFsAudit({ at: new Date((d?.now ?? Date.now)()).toISOString(), who, event: "mkdir", path: r.requested, created: true }, d);
  return { path: r.requested, created: true };
}

/** Error → compact JSON for MCP tools. */
export function fsError(e: any): string {
  if (e instanceof FsRefused) return JSON.stringify({ ok: false, reason: e.code, message: e.message }, null, 2);
  const code = e?.code ? String(e.code) : "error";
  return JSON.stringify({ ok: false, reason: code, message: e?.message || String(e) }, null, 2);
}
