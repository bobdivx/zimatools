// Backup / restore of Docker app configuration (compose files of ZimaOS/CasaOS apps + a spec
// rebuilt from `docker inspect`). Backups live in <data>/config-backups/<id>/ (root-only, they can
// contain environment secrets). Tool outputs never print environment values.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { dockerPullImage, dockerSockAvailable, dockerSockJson, dockerSockRequest } from "./dockerSock.js";
import { buildCreateRequest, composeFromInspects, stripName, toYaml, type DockerInspect } from "./containerSpec.js";
import { dataDir, ensurePrivateDir, writePrivateFile } from "./dataDir.js";
import { isProtected } from "./appProtection.js";
import { APP_VERSION } from "./version.js";
import { hostExec, mapLimit, type Exec } from "./nas/exec.js";

export interface BackupFile {
  original: string;
  stored: string;
  sha256: string;
  bytes: number;
}

export interface BackupContainer {
  name: string;
  id: string;
  image: string;
  imageId: string;
  repoDigests: string[];
  state: string;
  protected: boolean;
  compose: { project: string; service: string | null; workingDir: string | null; files: BackupFile[] } | null;
  spec: string;
}

export interface BackupManifest {
  id: string;
  createdAt: string;
  zimatoolsVersion: string;
  host: { hostname: string; os: string | null };
  docker: { version: string | null; apiVersion: string | null };
  containers: BackupContainer[];
  composeYaml: string;
  note?: string;
}

export function backupsRoot() {
  return path.join(dataDir(), "config-backups");
}

export function backupId(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "-");
}

const ID_RE = /^\d{8}-\d{6}Z(-\d+)?$/;

function sha256(buf: Buffer | string) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function safeName(s: string) {
  return s.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120) || "_";
}

function readOsName(): string | null {
  try {
    return /^PRETTY_NAME="?([^"\n]+)"?/m.exec(fs.readFileSync("/etc/os-release", "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Compose files of a container, from the compose labels (ZimaOS app store, CasaOS, plain compose). */
export function composeSources(labels: Record<string, string> | null | undefined): { project: string; service: string | null; workingDir: string | null; files: string[] } | null {
  const l = labels || {};
  const project = l["com.docker.compose.project"];
  if (!project) return null;
  const workingDir = l["com.docker.compose.project.working_dir"] || null;
  const files = (l["com.docker.compose.project.config_files"] || "")
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => (path.isAbsolute(f) || !workingDir ? f : path.join(workingDir, f)));
  const casa = `/var/lib/casaos/apps/${project}/docker-compose.yml`;
  if (!files.includes(casa)) files.push(casa);
  if (workingDir) files.push(path.join(workingDir, ".env"));
  return { project, service: l["com.docker.compose.service"] || null, workingDir, files: [...new Set(files)] };
}

export async function createBackup(opts: { names?: string[]; note?: string } = {}): Promise<BackupManifest & { path: string; skippedFiles: string[] }> {
  if (!(await dockerSockAvailable())) throw new Error("docker.sock unavailable");
  const list = await dockerSockJson<Array<{ Id: string; Names?: string[] }>>("GET", "/containers/json?all=true");
  const wanted = opts.names?.length ? new Set(opts.names.map(stripName)) : null;
  const items = (list || []).filter((c) => !wanted || wanted.has(stripName(c.Names?.[0] || "")));
  if (wanted && !items.length) throw new Error("none of the requested containers exist");
  let id = backupId();
  for (let n = 1; fs.existsSync(path.join(backupsRoot(), id)); n++) id = `${backupId()}-${n}`;
  const dir = path.join(backupsRoot(), id);
  ensurePrivateDir(dir);
  const version = await dockerSockJson<{ Version?: string; ApiVersion?: string }>("GET", "/version").catch(() => ({}) as any);

  const inspects = await mapLimit(items, 6, (c) => dockerSockJson<DockerInspect>("GET", `/containers/${c.Id}/json`));
  const savedFiles = new Map<string, BackupFile>();
  const skippedFiles: string[] = [];
  const containers: BackupContainer[] = [];
  for (const i of inspects) {
    const name = stripName(i.Name || i.Id.slice(0, 12));
    const img = await dockerSockJson<{ RepoDigests?: string[] }>("GET", `/images/${encodeURIComponent(i.Image)}/json`).catch(() => ({}) as any);
    const specRel = `containers/${safeName(name)}.json`;
    writePrivateFile(path.join(dir, specRel), JSON.stringify({ inspect: i, repoDigests: img.RepoDigests || [] }, null, 2));
    const src = composeSources(i.Config?.Labels);
    let compose: BackupContainer["compose"] = null;
    if (src) {
      const files: BackupFile[] = [];
      for (const f of src.files) {
        if (savedFiles.has(f)) {
          files.push(savedFiles.get(f)!);
          continue;
        }
        let buf: Buffer;
        try {
          buf = fs.readFileSync(f);
        } catch {
          if (!f.endsWith(".env") && !f.startsWith("/var/lib/casaos/apps/")) skippedFiles.push(f);
          continue;
        }
        const rel = `compose/${safeName(src.project)}/${savedFiles.size}-${safeName(path.basename(f))}`;
        writePrivateFile(path.join(dir, rel), buf);
        const bf = { original: f, stored: rel, sha256: sha256(buf), bytes: buf.length };
        savedFiles.set(f, bf);
        files.push(bf);
      }
      compose = { project: src.project, service: src.service, workingDir: src.workingDir, files };
    }
    containers.push({
      name,
      id: i.Id,
      image: i.Config?.Image || i.Image,
      imageId: i.Image,
      repoDigests: img.RepoDigests || [],
      state: i.State?.Status || (i.State?.Running ? "running" : "exited"),
      protected: isProtected(name),
      compose,
      spec: specRel,
    });
  }
  const composeYaml = "rebuilt-compose.yml";
  writePrivateFile(
    path.join(dir, composeYaml),
    `# Rebuilt from docker inspect by ZimaTools ${APP_VERSION} on ${new Date().toISOString()}\n# Contains environment values: keep this file private.\n` + toYaml(composeFromInspects(inspects)),
  );
  const manifest: BackupManifest = {
    id,
    createdAt: new Date().toISOString(),
    zimatoolsVersion: APP_VERSION,
    host: { hostname: os.hostname(), os: readOsName() },
    docker: { version: version?.Version ?? null, apiVersion: version?.ApiVersion ?? null },
    containers: containers.sort((a, b) => a.name.localeCompare(b.name)),
    composeYaml,
    note: opts.note ? String(opts.note).slice(0, 200) : undefined,
  };
  writePrivateFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { ...manifest, path: dir, skippedFiles };
}

export function listBackups(): Array<{ id: string; createdAt: string; containers: number; composeFiles: number; zimatoolsVersion: string; host: string; note?: string; path: string }> {
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(backupsRoot()).filter((d) => ID_RE.test(d));
  } catch {
    return [];
  }
  const out = [];
  for (const id of ids.sort().reverse()) {
    try {
      const m = readManifest(id);
      const files = new Set(m.containers.flatMap((c) => c.compose?.files.map((f) => f.original) ?? []));
      out.push({ id, createdAt: m.createdAt, containers: m.containers.length, composeFiles: files.size, zimatoolsVersion: m.zimatoolsVersion, host: m.host.hostname, note: m.note, path: path.join(backupsRoot(), id) });
    } catch {
      /* broken backup dir */
    }
  }
  return out;
}

export function readManifest(id: string): BackupManifest {
  if (!ID_RE.test(id)) throw new Error("invalid backup id");
  return JSON.parse(fs.readFileSync(path.join(backupsRoot(), id, "manifest.json"), "utf8")) as BackupManifest;
}

// ───────────────────────── diff & redaction ─────────────────────────

const SECRETISH = /(pass|secret|token|key|pwd|credential|auth|cookie|salt|private|dsn|database_url|_url)/i;

/** Per-process HMAC: lets a diff show that a secret changed without revealing (or fingerprinting) it. */
const REDACT_KEY = crypto.randomBytes(32);
export function redactValue(v: string): string {
  return `<redacted:${crypto.createHmac("sha256", REDACT_KEY).update(v).digest("hex").slice(0, 8)}>`;
}

/** Redacts YAML/.env lines that carry values of environment variables or secret-looking keys. */
export function redactConfigText(text: string, file = ""): string {
  const isEnvFile = /(^|\/)\.env$/.test(file);
  let inEnv = false;
  let envIndent = -1;
  return text
    .split("\n")
    .map((line) => {
      const indent = line.length - line.trimStart().length;
      const t = line.trim();
      if (isEnvFile) {
        const m = /^(export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(t);
        return m ? `${m[1] ?? ""}${m[2]}=${redactValue(m[3])}` : line;
      }
      if (/^environment:\s*$/.test(t)) {
        inEnv = true;
        envIndent = indent;
        return line;
      }
      if (inEnv && t && indent <= envIndent) inEnv = false;
      if (inEnv && t) {
        const list = /^(-\s*["']?)([A-Za-z_][A-Za-z0-9_.-]*)=(.*?)(["']?)$/.exec(t);
        if (list) return `${" ".repeat(indent)}${list[1]}${list[2]}=${redactValue(list[3])}${list[4]}`;
        const map = /^(["']?[A-Za-z_][A-Za-z0-9_.-]*["']?):\s*(.+)$/.exec(t);
        if (map) return `${" ".repeat(indent)}${map[1]}: ${redactValue(map[2])}`;
        return line;
      }
      const kv = /^(-\s*)?(["']?)([A-Za-z0-9_.-]+)\2\s*[:=]\s*(.+)$/.exec(t);
      if (kv && SECRETISH.test(kv[3]) && !/^[{[|>]/.test(kv[4])) return `${" ".repeat(indent)}${kv[1] ?? ""}${kv[2]}${kv[3]}${kv[2]}: ${redactValue(kv[4])}`;
      return line;
    })
    .join("\n");
}

/** Small unified diff (LCS on lines), enough for compose files and specs. */
export function unifiedDiff(a: string, b: string, labelA = "backup", labelB = "current", context = 2): string {
  const x = a.split("\n");
  const y = b.split("\n");
  if (a === b) return "";
  const n = x.length;
  const m = y.length;
  if (n * m > 4_000_000) return `--- ${labelA}\n+++ ${labelB}\n@@ files too large for a line diff (${n} vs ${m} lines) @@\n`;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops: Array<{ t: " " | "-" | "+"; s: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      ops.push({ t: " ", s: x[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push({ t: "-", s: x[i++] });
    else ops.push({ t: "+", s: y[j++] });
  }
  while (i < n) ops.push({ t: "-", s: x[i++] });
  while (j < m) ops.push({ t: "+", s: y[j++] });
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => {
    if (o.t !== " ") for (let d = -context; d <= context; d++) if (ops[k + d]) keep[k + d] = true;
  });
  const out = [`--- ${labelA}`, `+++ ${labelB}`];
  let gap = false;
  ops.forEach((o, k) => {
    if (keep[k]) {
      if (gap) out.push("@@ … @@");
      gap = false;
      out.push(`${o.t}${o.s}`);
    } else gap = true;
  });
  return out.join("\n") + "\n";
}

const redactEnv = (_k: string, v: string) => redactValue(v);

function specText(i: DockerInspect) {
  return toYaml(composeFromInspects([i], { redactEnv }));
}

// ───────────────────────── restore ─────────────────────────

export interface RestoreInput {
  backupId: string;
  names?: string[];
  dryRun?: boolean;
  confirm?: boolean;
  /** export the backup's files under this directory instead of their original paths (migration) */
  targetDir?: string;
  /** after writing compose files back, run `docker compose up -d` for those projects */
  composeUp?: boolean;
  /** create containers that no longer exist (and are not compose-managed) from the saved spec */
  recreateMissing?: boolean;
}

export interface RestorePlanItem {
  name: string;
  container: "exists" | "missing";
  protected: boolean;
  files: Array<{ original: string; status: "same" | "differs" | "missing_now"; diff?: string }>;
  spec: { status: "same" | "differs" | "missing_now"; diff?: string };
  actions: string[];
}

const ALLOWED_TARGET = [/^\/DATA\//, /^\/media\//, /^\/mnt\//];

export function validateTargetDir(dir: string, root = dataDir()): string {
  const abs = path.resolve(dir);
  if (!path.isAbsolute(dir)) throw new Error("targetDir must be an absolute path");
  if (!(abs.startsWith(root + path.sep) || ALLOWED_TARGET.some((r) => r.test(abs + "/")))) throw new Error("targetDir must be under /DATA, /media, /mnt or the ZimaTools data directory");
  if (fs.existsSync(abs) && fs.readdirSync(abs).length) throw new Error("targetDir must be empty or not exist");
  return abs;
}

export async function restoreBackup(input: RestoreInput, deps: { exec?: Exec } = {}) {
  const exec = deps.exec ?? hostExec;
  const dryRun = input.dryRun !== false;
  if (!dryRun && input.confirm !== true) throw new Error("confirm=true is required to restore (use dry_run=true to preview)");
  const manifest = readManifest(input.backupId);
  const dir = path.join(backupsRoot(), manifest.id);
  const wanted = input.names?.length ? new Set(input.names.map(stripName)) : null;
  const selected = manifest.containers.filter((c) => !wanted || wanted.has(c.name));
  if (!selected.length) throw new Error("no container of this backup matches");
  const dockerOk = await dockerSockAvailable();

  const plan: RestorePlanItem[] = [];
  for (const c of selected) {
    const current = dockerOk ? await dockerSockJson<DockerInspect>("GET", `/containers/${encodeURIComponent(c.name)}/json`).catch(() => null) : null;
    const saved = JSON.parse(fs.readFileSync(path.join(dir, c.spec), "utf8")).inspect as DockerInspect;
    const files: RestorePlanItem["files"] = [];
    for (const f of c.compose?.files ?? []) {
      const stored = fs.readFileSync(path.join(dir, f.stored), "utf8");
      let now: string | null = null;
      try {
        now = fs.readFileSync(f.original, "utf8");
      } catch {
        now = null;
      }
      if (now === null) files.push({ original: f.original, status: "missing_now" });
      else if (sha256(now) === f.sha256) files.push({ original: f.original, status: "same" });
      else files.push({ original: f.original, status: "differs", diff: unifiedDiff(redactConfigText(stored, f.original), redactConfigText(now, f.original), `backup ${manifest.id}`, "current") });
    }
    const spec: RestorePlanItem["spec"] = current
      ? (() => {
          const d = unifiedDiff(specText(saved), specText(current), `backup ${manifest.id}`, "current");
          return d ? { status: "differs" as const, diff: d } : { status: "same" as const };
        })()
      : { status: "missing_now" as const };
    const actions: string[] = [];
    if (input.targetDir) actions.push("export files to targetDir");
    else {
      for (const f of files) if (f.status !== "same") actions.push(`write ${f.original} (current file kept as .zimatools-<ts>.bak)`);
      if (input.composeUp && c.compose && !isProtected(c.name)) actions.push(`docker compose -p ${c.compose.project} up -d`);
      if (input.recreateMissing && !current && !c.compose) actions.push(`create container ${c.name} from the saved spec`);
      if (current && !c.compose && spec.status === "differs") actions.push("existing container differs: not replaced (recreate it yourself if needed)");
    }
    plan.push({ name: c.name, container: current ? "exists" : "missing", protected: isProtected(c.name), files, spec, actions });
  }

  if (dryRun) return { backupId: manifest.id, dryRun: true, plan };

  const done: string[] = [];
  const errors: string[] = [];
  const ts = backupId();
  if (input.targetDir) {
    const target = validateTargetDir(input.targetDir);
    ensurePrivateDir(target);
    for (const rel of ["manifest.json", manifest.composeYaml]) fs.copyFileSync(path.join(dir, rel), path.join(target, rel));
    for (const c of selected) {
      ensurePrivateDir(path.join(target, "containers"));
      fs.copyFileSync(path.join(dir, c.spec), path.join(target, c.spec));
      for (const f of c.compose?.files ?? []) {
        const out = path.join(target, "files", f.original.replace(/^\/+/, ""));
        ensurePrivateDir(path.dirname(out));
        fs.copyFileSync(path.join(dir, f.stored), out);
      }
    }
    done.push(`exported to ${target}`);
    return { backupId: manifest.id, dryRun: false, plan, done, errors };
  }

  const projects = new Map<string, { files: string[]; workingDir: string | null; names: string[] }>();
  for (const c of selected) {
    for (const f of c.compose?.files ?? []) {
      const item = plan.find((p) => p.name === c.name)!.files.find((x) => x.original === f.original)!;
      if (item.status === "same") continue;
      try {
        if (fs.existsSync(f.original)) fs.copyFileSync(f.original, `${f.original}.zimatools-${ts}.bak`);
        else ensurePrivateDir(path.dirname(f.original));
        fs.copyFileSync(path.join(dir, f.stored), f.original);
        fs.chmodSync(f.original, 0o600);
        item.status = "same";
        done.push(`restored ${f.original}`);
      } catch (e: any) {
        errors.push(`${f.original}: ${e?.message || e}`);
      }
    }
    if (c.compose && input.composeUp && !isProtected(c.name)) {
      const yamls = c.compose.files.map((f) => f.original).filter((f) => !f.endsWith(".env"));
      const primary = yamls.filter((f) => !f.startsWith("/var/lib/casaos/apps/"));
      const p = projects.get(c.compose.project) ?? { files: primary.length ? primary : yamls, workingDir: c.compose.workingDir, names: [] };
      p.names.push(c.name);
      projects.set(c.compose.project, p);
    }
    const planItem = plan.find((p) => p.name === c.name)!;
    if (input.recreateMissing && planItem.container === "missing" && !c.compose) {
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(dir, c.spec), "utf8")).inspect as DockerInspect;
        const ref = saved.Config?.Image || c.image;
        const have = await dockerSockRequest("GET", `/images/${encodeURIComponent(ref)}/json`);
        if (have.status === 404) await dockerPullImage(ref);
        const { body, extraNetworks } = buildCreateRequest(saved, ref);
        const created = await dockerSockJson<{ Id: string }>("POST", `/containers/create?name=${encodeURIComponent(c.name)}`, { body: JSON.stringify(body), timeoutMs: 30_000 });
        for (const n of extraNetworks) await dockerSockRequest("POST", `/networks/${encodeURIComponent(n.name)}/connect`, { body: JSON.stringify({ Container: created.Id, EndpointConfig: n.endpoint }) });
        if (c.state === "running") await dockerSockRequest("POST", `/containers/${created.Id}/start`, 60_000);
        done.push(`created ${c.name}`);
      } catch (e: any) {
        errors.push(`${c.name}: ${e?.message || e}`);
      }
    }
  }
  for (const [project, p] of projects) {
    const files = p.files.filter((f) => fs.existsSync(f));
    if (!files.length) {
      errors.push(`${project}: no compose file to run`);
      continue;
    }
    const args = ["compose", "-p", project, ...files.flatMap((f) => ["-f", f]), "up", "-d"];
    const r = await exec("docker", args, { timeoutMs: 300_000 });
    if (r.code === 0) done.push(`docker compose -p ${project} up -d`);
    else errors.push(`${project}: docker compose failed (${r.missing ? "docker CLI not found" : (r.stderr || "").trim().split("\n").slice(-1)[0]})`);
  }
  return { backupId: manifest.id, dryRun: false, plan, done, errors };
}
