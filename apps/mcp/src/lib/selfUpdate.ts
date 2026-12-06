import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Mise à jour du module ZimaOS (zimatools.raw) par le serveur MCP lui-même.
 * Conception et modèle de privilèges : docs/self-update.md.
 */

export const MODULE_TAG_PREFIX = "module-v";
export const ASSET_RAW = "zimatools.raw";
export const ASSET_SUMS = "SHA256SUMS";
/** Empreinte seule de zimatools.raw, publiée à côté de l'image (même format que SHA256SUMS). */
export const ASSET_RAW_SHA = `${ASSET_RAW}.sha256`;
/** Un job « actif » dont le statut n'a pas bougé depuis ce délai est considéré comme mort. */
export const STALE_AFTER_MS = 20 * 60 * 1000;
export const JOB_RUNTIME_MAX_SEC = 900;
const MAX_RAW_BYTES = 400 * 1024 * 1024;
const KEEP_RUNS = 3;

// ───────────────────────── versions ─────────────────────────

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseVersion(v: string): SemVer | null {
  const m = SEMVER_RE.exec(String(v ?? "").trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

/** "0.2.0", "v0.2.0" ou "module-v0.2.0" → "0.2.0" ; null si ce n'est pas un semver strict. */
export function normalizeVersion(input: string): string | null {
  let s = String(input ?? "").trim();
  if (s.startsWith(MODULE_TAG_PREFIX)) s = s.slice(MODULE_TAG_PREFIX.length);
  else if (s.startsWith("v")) s = s.slice(1);
  return parseVersion(s) ? s : null;
}

/** Précédence semver : négatif si a < b. Une pré-version est inférieure à la version finale. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`version invalide : ${!x ? a : b}`);
  for (const k of ["major", "minor", "patch"] as const) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.pre.length && !y.pre.length) return 0;
  if (!x.pre.length) return 1;
  if (!y.pre.length) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn) return -1;
    if (qn) return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// ───────────────────────── releases ─────────────────────────

export interface GithubAsset {
  name: string;
  size?: number;
}
export interface GithubRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  html_url?: string;
  assets?: GithubAsset[];
}
export interface ModuleRelease {
  tag: string;
  version: string;
  prerelease: boolean;
  publishedAt: string | null;
  url: string | null;
  hasRaw: boolean;
  hasSums: boolean;
}

/** Releases `module-v*` publiées (jamais les brouillons), semver strict uniquement. */
export function moduleReleases(releases: GithubRelease[], opts: { includePrerelease?: boolean } = {}): ModuleRelease[] {
  const out: ModuleRelease[] = [];
  for (const r of releases ?? []) {
    if (!r || r.draft || typeof r.tag_name !== "string" || !r.tag_name.startsWith(MODULE_TAG_PREFIX)) continue;
    const version = r.tag_name.slice(MODULE_TAG_PREFIX.length);
    const parsed = parseVersion(version);
    if (!parsed) continue;
    const prerelease = Boolean(r.prerelease) || parsed.pre.length > 0;
    if (prerelease && !opts.includePrerelease) continue;
    const names = new Set((r.assets ?? []).map((a) => a.name));
    out.push({
      tag: r.tag_name,
      version,
      prerelease,
      publishedAt: r.published_at ?? null,
      url: r.html_url ?? null,
      hasRaw: names.has(ASSET_RAW),
      hasSums: names.has(ASSET_SUMS),
    });
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

/** Dernière release installable (assets présents). */
export function selectLatest(releases: GithubRelease[], opts: { includePrerelease?: boolean } = {}): ModuleRelease | null {
  return moduleReleases(releases, opts).find((r) => r.hasRaw && r.hasSums) ?? null;
}

/** Release exactement égale à `version` (prérelease acceptée si on la demande explicitement). */
export function selectExact(releases: GithubRelease[], version: string): ModuleRelease | null {
  const v = normalizeVersion(version);
  if (!v) return null;
  return moduleReleases(releases, { includePrerelease: true }).find((r) => r.version === v) ?? null;
}

// ───────────────────────── SHA-256 ─────────────────────────

export function isSha256(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
}

/** Extrait le hash d'un fichier `SHA256SUMS` (format `sha256sum` : `<hash>  <nom>` ou `<hash> *<nom>`). */
export function parseSha256Sums(text: string, filename: string): string | null {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(?:\.\/)?(.+?)\s*$/.exec(line);
    if (m && m[2] === filename) return m[1].toLowerCase();
  }
  return null;
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

export class UpdateError extends Error {}

/** Compare deux hash sans exception si absents ; lève UpdateError en cas de différence. */
export function assertSha(actual: string, expected: string, what = "image"): void {
  if (!isSha256(expected) || actual !== expected) {
    throw new UpdateError(`SHA-256 de ${what} incorrect (attendu ${expected}, obtenu ${actual})`);
  }
}

// ───────────────────────── configuration ─────────────────────────

export interface UpdateConfig {
  repo: string;
  dataDir: string;
  updateDir: string;
  statusFile: string;
  root: string;
  sysextPath: string;
  port: number;
  enabled: boolean;
  isModuleRuntime: boolean;
  updaterScript: string;
}

export function updateConfig(env: NodeJS.ProcessEnv = process.env): UpdateConfig {
  const dataDir = env.ZIMATOOLS_DATA_DIR || "/DATA/AppData/zimatools";
  const root = env.ZIMATOOLS_ROOT || "/usr/lib/zimatools";
  const updateDir = join(dataDir, "update");
  const port = Number(env.ZIMATOOLS_PORT || 8484);
  return {
    repo: env.ZIMATOOLS_UPDATE_REPO || "bobdivx/zimatools",
    dataDir,
    updateDir,
    statusFile: join(updateDir, "status.json"),
    root,
    sysextPath: env.ZIMATOOLS_SYSEXT_PATH || "/var/lib/extensions/zimatools.raw",
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 8484,
    enabled: env.ZIMATOOLS_SELF_UPDATE !== "0",
    isModuleRuntime: (env.ZIMATOOLS_RUNTIME || "") === "zimaos-module",
    updaterScript: env.ZIMATOOLS_UPDATER_SCRIPT || join(root, "zimatools-update.sh"),
  };
}

/** Pourquoi l'application est impossible ici (null = possible). */
export function applyBlocker(cfg: UpdateConfig): string | null {
  if (!cfg.enabled) return "Mise à jour automatique désactivée (ZIMATOOLS_SELF_UPDATE=0).";
  if (!cfg.isModuleRuntime) return "Réservé au module ZimaOS natif (runtime zimaos-module) ; cette instance tourne sous un autre runtime (Docker ?).";
  return null;
}

// ───────────────────────── état local ─────────────────────────

export interface InstalledInfo {
  version: string | null;
  gitSha?: string;
  builtAt?: string;
}

export async function readInstalled(cfg: UpdateConfig): Promise<InstalledInfo> {
  try {
    const j = JSON.parse(await readFile(join(cfg.root, "VERSION.json"), "utf8"));
    return { version: typeof j.version === "string" ? j.version : null, gitSha: j.gitSha, builtAt: j.builtAt };
  } catch {
    return { version: null };
  }
}

export interface UpdateStatus {
  state: "scheduled" | "running" | "rolling_back" | "success" | "failed" | "rolled_back" | "rollback_failed" | string;
  phase?: string;
  from?: string;
  to?: string;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string | null;
  backup?: string;
  runDir?: string;
  unit?: string;
  message?: string;
  /** Calculé à la lecture : job actif dont le statut n'est plus mis à jour. */
  stale?: boolean;
}

const ACTIVE_STATES = new Set(["scheduled", "running", "rolling_back"]);

export function isActiveStatus(s: UpdateStatus | null, now = Date.now()): boolean {
  if (!s || !ACTIVE_STATES.has(s.state)) return false;
  const t = Date.parse(s.updatedAt || s.startedAt || "");
  return Number.isFinite(t) ? now - t < STALE_AFTER_MS : false;
}

export async function readStatus(cfg: UpdateConfig, now = Date.now()): Promise<UpdateStatus | null> {
  try {
    const s = JSON.parse(await readFile(cfg.statusFile, "utf8")) as UpdateStatus;
    if (ACTIVE_STATES.has(s.state) && !isActiveStatus(s, now)) s.stale = true;
    return s;
  } catch {
    return null;
  }
}

async function writeStatus(cfg: UpdateConfig, s: UpdateStatus): Promise<void> {
  await mkdir(cfg.updateDir, { recursive: true, mode: 0o700 });
  const tmp = `${cfg.statusFile}.tmp.${process.pid}`;
  await writeFile(tmp, JSON.stringify(s) + "\n", { mode: 0o600 });
  await rename(tmp, cfg.statusFile);
}

// ───────────────────────── GitHub ─────────────────────────

export type Fetcher = (url: string, init?: any) => Promise<any>;

export async function fetchReleases(cfg: UpdateConfig, fetcher: Fetcher = fetch as Fetcher): Promise<GithubRelease[]> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "zimatools-self-update" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetcher(`https://api.github.com/repos/${cfg.repo}/releases?per_page=50`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new UpdateError(`GitHub API ${res.status} (releases de ${cfg.repo})`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new UpdateError("réponse GitHub inattendue");
  return data as GithubRelease[];
}

export function assetUrl(cfg: UpdateConfig, tag: string, asset: string): string {
  return `https://github.com/${cfg.repo}/releases/download/${tag}/${asset}`;
}

async function downloadText(url: string, fetcher: Fetcher): Promise<string> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(30_000), redirect: "follow" });
  if (!res.ok) throw new UpdateError(`téléchargement impossible (${res.status}) : ${url}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new UpdateError("fichier SHA256SUMS anormalement gros");
  return text;
}

/**
 * Lit `zimatools.raw.sha256` publié avec la release (source indépendante de SHA256SUMS).
 * null si la release ne le contient pas (404) ; UpdateError si illisible ou réseau KO.
 */
export async function fetchPublishedSha256(cfg: UpdateConfig, tag: string, fetcher: Fetcher = fetch as Fetcher): Promise<string | null> {
  const url = assetUrl(cfg, tag, ASSET_RAW_SHA);
  const res = await fetcher(url, { signal: AbortSignal.timeout(30_000), redirect: "follow" });
  if (res.status === 404) return null;
  if (!res.ok) throw new UpdateError(`téléchargement impossible (${res.status}) : ${url}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new UpdateError(`fichier ${ASSET_RAW_SHA} anormalement gros`);
  const h = parseSha256Sums(text, ASSET_RAW);
  if (!h) throw new UpdateError(`${ASSET_RAW_SHA} ne contient pas d'empreinte pour ${ASSET_RAW}.`);
  return h;
}

/** Télécharge `url` dans `dest` (via .part), renvoie le SHA-256 calculé en flux. */
export async function downloadFile(url: string, dest: string, fetcher: Fetcher = fetch as Fetcher, maxBytes = MAX_RAW_BYTES): Promise<string> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(15 * 60_000), redirect: "follow" });
  if (!res.ok || !res.body) throw new UpdateError(`téléchargement impossible (${res.status}) : ${url}`);
  const len = Number(res.headers?.get?.("content-length") || 0);
  if (len > maxBytes) throw new UpdateError(`image trop grosse (${len} octets)`);
  const part = `${dest}.part`;
  const hash = createHash("sha256");
  let total = 0;
  const source = typeof res.body.getReader === "function" ? Readable.fromWeb(res.body) : (res.body as Readable);
  try {
    await pipeline(
      source,
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const c of chunks) {
          total += c.length;
          if (total > maxBytes) throw new UpdateError("image trop grosse");
          hash.update(c);
          yield c;
        }
      },
      createWriteStream(part, { mode: 0o600 }),
    );
    await rename(part, dest);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  return hash.digest("hex");
}

// ───────────────────────── update_check ─────────────────────────

export interface CheckResult {
  runtime: string;
  selfUpdate: { enabled: boolean; applicable: boolean; reason: string | null };
  installed: InstalledInfo;
  latest: ModuleRelease | null;
  updateAvailable: boolean | null;
  lastUpdate: UpdateStatus | null;
  error?: string;
}

export async function checkForUpdate(
  cfg: UpdateConfig = updateConfig(),
  opts: { includePrerelease?: boolean; fetcher?: Fetcher } = {},
): Promise<CheckResult> {
  const installed = await readInstalled(cfg);
  const blocker = applyBlocker(cfg);
  const result: CheckResult = {
    runtime: process.env.ZIMATOOLS_RUNTIME || "docker",
    selfUpdate: { enabled: cfg.enabled, applicable: blocker === null, reason: blocker },
    installed,
    latest: null,
    updateAvailable: null,
    lastUpdate: await readStatus(cfg),
  };
  try {
    const rel = selectLatest(await fetchReleases(cfg, opts.fetcher), { includePrerelease: opts.includePrerelease });
    result.latest = rel;
    if (rel && installed.version && parseVersion(installed.version)) result.updateAvailable = compareVersions(rel.version, installed.version) > 0;
  } catch (e: any) {
    result.error = `Impossible de lire les releases : ${e?.message || e}`;
  }
  return result;
}

// ───────────────────────── update_apply ─────────────────────────

export type Runner = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: Runner = (cmd, args) =>
  new Promise((resolve, reject) => {
    // execFile : pas de shell, les arguments ne sont jamais interprétés.
    execFile(cmd, args, { timeout: 15_000 }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })));
  });

/**
 * Première version dont /health publie la vraie version (avant : "0.1.0" en dur). À partir d'elle,
 * le job exige aussi /health.version == version attendue ; en dessous, seul VERSION.json fait foi.
 */
export const HEALTH_VERSION_FIXED_FROM = "0.2.1";

export function healthVersionTrusted(version: string): boolean {
  return parseVersion(version) !== null && compareVersions(version, HEALTH_VERSION_FIXED_FROM) >= 0;
}

export function buildSystemdRunArgs(unit: string, script: string, jobArgs: string[], env: Record<string, string> = {}): string[] {
  return [
    `--unit=${unit}`,
    "--no-block",
    "--collect",
    "--description=ZimaTools self-update",
    `--property=RuntimeMaxSec=${JOB_RUNTIME_MAX_SEC}`,
    ...Object.entries(env).map(([k, v]) => `--setenv=${k}=${v}`),
    "/bin/sh",
    script,
    ...jobArgs,
  ];
}

export interface ApplyInput {
  version: string;
  confirm: boolean;
  sha256?: string;
  force?: boolean;
}

export interface ApplyDeps {
  fetcher?: Fetcher;
  runner?: Runner;
  now?: () => number;
}

let applying = false;

export async function applyUpdate(input: ApplyInput, cfg: UpdateConfig = updateConfig(), deps: ApplyDeps = {}) {
  const fetcher = deps.fetcher ?? (fetch as Fetcher);
  const runner = deps.runner ?? defaultRunner;
  const nowMs = (deps.now ?? Date.now)();

  if (input.confirm !== true) throw new UpdateError("Confirmation requise : rappelle l'outil avec confirm=true (le service va redémarrer).");
  const blocker = applyBlocker(cfg);
  if (blocker) throw new UpdateError(blocker);
  const target = normalizeVersion(input.version);
  if (!target) throw new UpdateError(`Version cible invalide : « ${input.version} » (attendu : 0.2.1 ou module-v0.2.1).`);
  if (input.sha256 !== undefined && !isSha256(input.sha256)) throw new UpdateError("sha256 invalide (64 caractères hexadécimaux minuscules).");
  if (applying) throw new UpdateError("Une mise à jour est déjà en préparation.");

  applying = true;
  try {
    const previous = await readStatus(cfg, nowMs);
    if (isActiveStatus(previous, nowMs)) throw new UpdateError(`Une mise à jour est déjà en cours (état : ${previous!.state}).`);

    const installed = await readInstalled(cfg);
    const from = installed.version && parseVersion(installed.version) ? installed.version : "unknown";
    if (from !== "unknown" && compareVersions(target, from) <= 0 && !input.force) {
      throw new UpdateError(`La version cible ${target} n'est pas plus récente que la version installée ${from} (force=true pour réinstaller ou revenir en arrière).`);
    }

    const rel = selectExact(await fetchReleases(cfg, fetcher), target);
    if (!rel) throw new UpdateError(`Aucune release publiée ${MODULE_TAG_PREFIX}${target} dans ${cfg.repo}.`);
    if (!rel.hasRaw || !rel.hasSums) throw new UpdateError(`La release ${rel.tag} n'a pas les fichiers ${ASSET_RAW} et ${ASSET_SUMS}.`);

    const ts = Math.floor(nowMs / 1000);
    const tag = `${ts}-${randomBytes(2).toString("hex")}`;
    const runDir = join(cfg.updateDir, `run-${tag}`);
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    const backupDir = join(cfg.updateDir, "backups", `${tag}-v${from}`);
    let launched = false;
    try {

      // 1) téléchargement + vérification SHA-256
      const sums = await downloadText(assetUrl(cfg, rel.tag, ASSET_SUMS), fetcher);
      const expected = parseSha256Sums(sums, ASSET_RAW);
      if (!expected) throw new UpdateError(`${ASSET_SUMS} ne contient pas ${ASSET_RAW}.`);
      if (input.sha256 && input.sha256 !== expected) throw new UpdateError("Le sha256 fourni ne correspond pas à SHA256SUMS de la release.");
      const raw = join(runDir, ASSET_RAW);
      const got = await downloadFile(assetUrl(cfg, rel.tag, ASSET_RAW), raw, fetcher);
      assertSha(got, expected);

      // 2) sauvegarde de l'image installée (nommée zimatools.raw : zpkg déduit le nom du module du fichier)
      await mkdir(backupDir, { recursive: true, mode: 0o700 });
      const backup = join(backupDir, ASSET_RAW);
      try {
        await stat(cfg.sysextPath);
      } catch {
        throw new UpdateError(`Image installée introuvable (${cfg.sysextPath}) : pas de sauvegarde possible, mise à jour annulée.`);
      }
      await copyFile(cfg.sysextPath, backup);
      await chmod(backup, 0o600);
      if ((await sha256File(backup)) !== (await sha256File(cfg.sysextPath))) throw new UpdateError("Sauvegarde corrompue, mise à jour annulée.");

      // 3) le script du job est copié hors de l'image sysext (qui est démontée pendant l'installation)
      const script = join(runDir, "updater.sh");
      await copyFile(cfg.updaterScript, script).catch(() => {
        throw new UpdateError(`Script de mise à jour introuvable (${cfg.updaterScript}) : module trop ancien ?`);
      });
      await chmod(script, 0o700);

      // 4) job détaché dans sa propre unité transitoire : il survit à l'arrêt de zimatools.service
      const unit = `zimatools-update-${ts}`;
      await writeStatus(cfg, {
        state: "scheduled",
        phase: "scheduled",
        from,
        to: target,
        startedAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
        finishedAt: null,
        backup,
        runDir,
        unit,
        message: "job planifié",
      });
      try {
        await runner(
          "systemd-run",
          buildSystemdRunArgs(unit, script, [runDir, target, from, expected, backup, cfg.statusFile, String(cfg.port)], {
            ZIMATOOLS_UPDATE_REPO: cfg.repo,
            ZIMATOOLS_UPDATE_STRICT_TARGET: healthVersionTrusted(target) ? "1" : "0",
            ZIMATOOLS_UPDATE_STRICT_FROM: healthVersionTrusted(from) ? "1" : "0",
          }),
        );
      } catch (e: any) {
        await writeStatus(cfg, {
          state: "failed",
          phase: "launch",
          from,
          to: target,
          startedAt: new Date(nowMs).toISOString(),
          updatedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          backup,
          runDir,
          unit,
          message: "systemd-run a échoué : rien n'a été modifié",
        });
        throw new UpdateError(`Impossible de lancer le job détaché (systemd-run) : ${String(e?.stderr || e?.message || e).trim().slice(0, 300)}. Rien n'a été modifié.`);
      }

      launched = true;
      await pruneOldRuns(cfg).catch(() => {});
      return {
        scheduled: true,
        unit,
        from,
        to: target,
        tag: rel.tag,
        sha256: expected,
        backup,
        statusFile: cfg.statusFile,
        note: "Le service va redémarrer dans quelques secondes (MCP indisponible ~30 s). Rappelle zimatools.update_check pour lire le résultat ; retour arrière automatique si /health ou la version ne sont pas confirmés.",
      };
    } finally {
      // échec avant le lancement : on ne laisse ni image partielle ni sauvegarde orpheline
      if (!launched) {
        await rm(runDir, { recursive: true, force: true }).catch(() => {});
        await rm(backupDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  } finally {
    applying = false;
  }
}

/** Garde les KEEP_RUNS dernières exécutions et sauvegardes (jamais la plus récente de chaque). */
export async function pruneOldRuns(cfg: UpdateConfig): Promise<void> {
  for (const [dir, prefix] of [
    [cfg.updateDir, "run-"],
    [join(cfg.updateDir, "backups"), ""],
  ] as const) {
    const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.startsWith(prefix) && /^\D*\d{9,}-[0-9a-f]{4}/.test(n)).sort();
    for (const n of names.slice(0, Math.max(0, names.length - KEEP_RUNS))) await rm(join(dir, n), { recursive: true, force: true });
  }
}

