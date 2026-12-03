// App (container image) updates: detection by registry digest WITHOUT pulling, and a guarded
// update (confirm → backup → pull → recreate → health check → automatic rollback).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { dockerPullImage, dockerSockAvailable, dockerSockJson, dockerSockRequest, sockContainerLogs } from "./dockerSock.js";
import { buildCreateRequest, stripName, type DockerInspect, type ImageConfig } from "./containerSpec.js";
import { isProtected, protectionList } from "./appProtection.js";
import { dataDir, ensurePrivateDir, writePrivateFile } from "./dataDir.js";
import { mapLimit } from "./nas/exec.js";

// ───────────────────────── image references ─────────────────────────

export interface ImageRef {
  registry: string;
  /** host used for the registry API (Docker Hub → registry-1.docker.io) */
  apiHost: string;
  repository: string;
  tag: string | null;
  digest: string | null;
}

/** `nginx`, `ghcr.io/o/r:tag`, `localhost:5000/x@sha256:…` → parts (Docker's normalisation rules). */
export function parseImageReference(ref: string): ImageRef | null {
  let raw = String(ref || "").trim();
  if (!raw || /^(sha256:)?[0-9a-f]{12,64}$/.test(raw)) return null; // bare image id: not trackable
  let digest: string | null = null;
  const at = raw.indexOf("@");
  if (at >= 0) {
    digest = raw.slice(at + 1);
    raw = raw.slice(0, at);
  }
  let tag: string | null = null;
  const lastSlash = raw.lastIndexOf("/");
  const lastColon = raw.lastIndexOf(":");
  if (lastColon > lastSlash) {
    tag = raw.slice(lastColon + 1);
    raw = raw.slice(0, lastColon);
  }
  const first = raw.split("/")[0];
  let registry = "docker.io";
  let repository = raw;
  if (raw.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost")) {
    registry = first;
    repository = raw.slice(first.length + 1);
  }
  if (registry === "index.docker.io" || registry === "registry-1.docker.io") registry = "docker.io";
  if (registry === "docker.io" && !repository.includes("/")) repository = `library/${repository}`;
  if (!repository || !/^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/.test(repository.replace(/__/g, "_"))) return null;
  if (!tag && !digest) tag = "latest";
  return { registry, apiHost: registry === "docker.io" ? "registry-1.docker.io" : registry, repository, tag, digest };
}

/** Same repository, ignoring Docker Hub spelling differences. */
export function sameRepository(a: ImageRef, b: ImageRef) {
  return a.registry === b.registry && a.repository === b.repository;
}

/** Digests from `RepoDigests` (`repo@sha256:…`) that belong to the given repository. */
export function localDigestsFor(ref: ImageRef, repoDigests: string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const rd of repoDigests || []) {
    const p = parseImageReference(rd);
    if (p?.digest && sameRepository(p, ref)) out.push(p.digest);
  }
  return out;
}

export function parseWwwAuthenticate(header: string | null): { scheme: string; params: Record<string, string> } | null {
  if (!header) return null;
  const m = /^(\w+)\s+(.*)$/.exec(header.trim());
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of m[2].matchAll(/(\w+)="([^"]*)"/g)) params[p[1]] = p[2];
  return { scheme: m[1].toLowerCase(), params };
}

export const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
].join(", ");

export type Fetcher = (url: string, init?: any) => Promise<Response>;

export class RegistryError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/**
 * Remote digest of `ref` via a HEAD on the manifest (no layer download, does not count as a pull on
 * Docker Hub). Anonymous bearer tokens are fetched when the registry asks for one.
 */
export async function remoteDigest(ref: ImageRef, fetcher: Fetcher = fetch as Fetcher, timeoutMs = 10_000): Promise<string> {
  const url = `https://${ref.apiHost}/v2/${ref.repository}/manifests/${ref.tag ?? ref.digest}`;
  const call = (method: string, token?: string) =>
    fetcher(url, {
      method,
      headers: { Accept: MANIFEST_ACCEPT, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  let res = await call("HEAD");
  let token: string | undefined;
  if (res.status === 401) {
    const auth = parseWwwAuthenticate(res.headers.get("www-authenticate"));
    if (auth?.scheme !== "bearer" || !auth.params.realm) throw new RegistryError("registry requires authentication", 401);
    const q = new URLSearchParams();
    if (auth.params.service) q.set("service", auth.params.service);
    q.set("scope", auth.params.scope || `repository:${ref.repository}:pull`);
    const tr = await fetcher(`${auth.params.realm}?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!tr.ok) throw new RegistryError(`token request failed (${tr.status}) — private image?`, tr.status);
    const tj: any = await tr.json();
    token = tj.token || tj.access_token;
    if (!token) throw new RegistryError("registry returned no token");
    res = await call("HEAD", token);
  }
  if (res.status === 401 || res.status === 403) throw new RegistryError("access denied (private image? credentials are not used)", res.status);
  if (res.status === 404) throw new RegistryError("tag not found in registry", 404);
  if (res.status === 429) throw new RegistryError("registry rate limit reached", 429);
  if (!res.ok && res.status !== 405) throw new RegistryError(`registry answered ${res.status}`, res.status);
  const header = res.headers.get("docker-content-digest");
  if (header && res.ok) return header.trim();
  // Some registries omit the header on HEAD: hash the manifest body (that is what the digest is)
  const g = await call("GET", token);
  if (!g.ok) throw new RegistryError(`registry answered ${g.status}`, g.status);
  const h = g.headers.get("docker-content-digest");
  if (h) return h.trim();
  return "sha256:" + crypto.createHash("sha256").update(Buffer.from(await g.arrayBuffer())).digest("hex");
}

// ───────────────────────── detection ─────────────────────────

export type UpdateState = "update_available" | "up_to_date" | "untracked" | "pinned" | "error";

export interface AppUpdateInfo {
  name: string;
  image: string;
  state: UpdateState;
  protected: boolean;
  localDigest: string | null;
  remoteDigest: string | null;
  /** the tag already points to a newer local image (pulled but container not recreated) */
  pulledNotApplied?: boolean;
  message?: string;
  checkedAt: string;
}

/** Pure decision, unit-tested. */
export function decideUpdate(input: {
  ref: ImageRef | null;
  containerImageId: string;
  repoDigests: string[];
  remote: string | null;
  tagImageId?: string | null;
}): { state: UpdateState; localDigest: string | null; pulledNotApplied?: boolean; message?: string } {
  if (!input.ref) return { state: "untracked", localDigest: null, message: "container uses a bare image id or a locally built image" };
  if (input.ref.digest) return { state: "pinned", localDigest: input.ref.digest, message: "image is pinned by digest: it never changes" };
  const locals = input.ref ? localDigestsFor(input.ref, input.repoDigests) : [];
  if (!locals.length) return { state: "untracked", localDigest: null, message: "image was not pulled from a registry (no RepoDigests)" };
  if (input.tagImageId && input.tagImageId !== input.containerImageId) {
    return { state: "update_available", localDigest: locals[0], pulledNotApplied: true, message: "a newer image is already pulled; the container still runs the old one" };
  }
  if (!input.remote) return { state: "error", localDigest: locals[0], message: "remote digest unknown" };
  return locals.includes(input.remote)
    ? { state: "up_to_date", localDigest: input.remote }
    : { state: "update_available", localDigest: locals[0] };
}

interface Cache {
  checkedAt: string | null;
  results: AppUpdateInfo[];
}

function storeDir() {
  return path.join(dataDir(), "app-updates");
}

function cachePath() {
  return path.join(storeDir(), "check.json");
}

export function cachedUpdates(): Cache {
  try {
    return JSON.parse(fs.readFileSync(cachePath(), "utf8")) as Cache;
  } catch {
    return { checkedAt: null, results: [] };
  }
}

interface ListItem {
  Id: string;
  Names?: string[];
  Image?: string;
  ImageID?: string;
}

export async function checkUpdates(opts: { names?: string[]; fetcher?: Fetcher } = {}): Promise<Cache & { protection: string[] }> {
  if (!(await dockerSockAvailable())) throw new Error("docker.sock unavailable");
  const list = await dockerSockJson<ListItem[]>("GET", "/containers/json?all=true");
  const wanted = opts.names?.length ? new Set(opts.names.map((n) => stripName(n))) : null;
  const items = (list || []).filter((c) => !wanted || wanted.has(stripName(c.Names?.[0] || "")));
  const remoteCache = new Map<string, Promise<string>>();
  const now = new Date().toISOString();
  const results = await mapLimit(items, 4, async (c): Promise<AppUpdateInfo> => {
    const name = stripName(c.Names?.[0] || c.Id.slice(0, 12));
    const base = { name, image: c.Image || "", protected: isProtected(name), checkedAt: now, remoteDigest: null as string | null };
    try {
      const inspect = await dockerSockJson<DockerInspect>("GET", `/containers/${c.Id}/json`);
      const imageRefStr = inspect.Config?.Image || c.Image || "";
      base.image = imageRefStr;
      const ref = parseImageReference(imageRefStr);
      const img = await dockerSockJson<{ Id: string; RepoDigests?: string[] }>("GET", `/images/${encodeURIComponent(inspect.Image)}/json`);
      let tagImageId: string | null = null;
      if (ref?.tag) {
        try {
          tagImageId = (await dockerSockJson<{ Id: string }>("GET", `/images/${encodeURIComponent(imageRefStr)}/json`)).Id;
        } catch {
          tagImageId = null;
        }
      }
      let remote: string | null = null;
      let message: string | undefined;
      const pre = decideUpdate({ ref, containerImageId: inspect.Image, repoDigests: img.RepoDigests || [], remote: null, tagImageId });
      if (pre.state === "error" && ref) {
        const key = `${ref.registry}/${ref.repository}:${ref.tag}`;
        if (!remoteCache.has(key)) remoteCache.set(key, remoteDigest(ref, opts.fetcher));
        try {
          remote = await remoteCache.get(key)!;
        } catch (e: any) {
          message = e?.message || String(e);
        }
      }
      const d = pre.state === "error" ? decideUpdate({ ref, containerImageId: inspect.Image, repoDigests: img.RepoDigests || [], remote, tagImageId }) : pre;
      return { ...base, ...d, remoteDigest: remote, message: message ?? d.message };
    } catch (e: any) {
      return { ...base, state: "error", localDigest: null, message: e?.message || String(e) };
    }
  });
  const prev = cachedUpdates();
  const merged = wanted ? [...prev.results.filter((r) => !wanted.has(r.name)), ...results] : results;
  const cache: Cache = { checkedAt: now, results: merged.sort((a, b) => a.name.localeCompare(b.name)) };
  try {
    writePrivateFile(cachePath(), JSON.stringify(cache, null, 2));
  } catch {
    /* read-only data dir: keep in memory only */
  }
  return { ...cache, protection: protectionList().patterns };
}

// ───────────────────────── guarded update ─────────────────────────

export type JobStatus = "running" | "succeeded" | "up_to_date" | "rolled_back" | "rollback_failed" | "failed";

export interface UpdateJob {
  id: string;
  name: string;
  image: string;
  status: JobStatus;
  startedAt: string;
  finishedAt?: string;
  oldImageId?: string;
  newImageId?: string;
  backupPath?: string;
  rollbackTag?: string;
  steps: Array<{ at: string; step: string }>;
  error?: string;
  logsTail?: string;
}

const jobs = new Map<string, UpdateJob>();
const inProgress = new Set<string>();

function jobsPath() {
  return path.join(storeDir(), "jobs.json");
}

function persistJobs() {
  try {
    const all = [...loadJobs().filter((j) => !jobs.has(j.id)), ...jobs.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 50);
    writePrivateFile(jobsPath(), JSON.stringify(all, null, 2));
  } catch {
    /* ignore */
  }
}

export function loadJobs(): UpdateJob[] {
  try {
    return JSON.parse(fs.readFileSync(jobsPath(), "utf8")) as UpdateJob[];
  } catch {
    return [];
  }
}

export function recentJobs(limit = 10): UpdateJob[] {
  const all = new Map<string, UpdateJob>();
  for (const j of loadJobs()) all.set(j.id, j);
  for (const j of jobs.values()) all.set(j.id, j);
  return [...all.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit);
}

export function getJob(id: string): UpdateJob | null {
  return jobs.get(id) ?? loadJobs().find((j) => j.id === id) ?? null;
}

export class UpdateRefused extends Error {}

export interface ApplyAppUpdateInput {
  name: string;
  confirm: boolean;
  /** max time for the new container to become healthy / stay running */
  timeoutSec?: number;
  /** without healthcheck: how long the container must stay up without restarting */
  stableSec?: number;
}

/** Verifies a freshly started container: Docker healthcheck if any, else "still running and not restarting". */
export function verdictFromState(
  state: DockerInspect["State"] | undefined,
  hasHealthcheck: boolean,
  startRestartCount: number,
  restartCount: number,
): "ok" | "fail" | "wait" {
  if (!state) return "wait";
  if (hasHealthcheck) {
    const h = state.Health?.Status;
    if (h === "healthy") return "ok";
    if (h === "unhealthy") return "fail";
    if (!state.Running && state.Status !== "restarting") return "fail";
    return "wait";
  }
  if (!state.Running || state.Status === "restarting" || restartCount > startRestartCount) return "fail";
  return "wait";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function inspectContainer(id: string) {
  return dockerSockJson<DockerInspect>("GET", `/containers/${encodeURIComponent(id)}/json`);
}

async function expectOk(p: Promise<{ status: number; body: string }>, what: string, allow: number[] = []) {
  const r = await p;
  if (r.status >= 400 && !allow.includes(r.status)) throw new Error(`${what} failed (${r.status}): ${r.body.slice(0, 200)}`);
  return r;
}

export async function startAppUpdate(input: ApplyAppUpdateInput): Promise<UpdateJob> {
  if (input.confirm !== true) throw new UpdateRefused("confirm=true is required (the container is recreated)");
  const name = stripName(String(input.name || "").trim());
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) throw new UpdateRefused("invalid container name");
  if (isProtected(name)) throw new UpdateRefused(`${name} is on the protection list (${protectionList().patterns.join(", ")}); remove it from the list first`);
  if (inProgress.has(name)) throw new UpdateRefused(`an update of ${name} is already running`);
  if (!(await dockerSockAvailable())) throw new UpdateRefused("docker.sock unavailable");
  const inspect = await inspectContainer(name).catch(() => null);
  if (!inspect) throw new UpdateRefused(`container ${name} not found`);
  const imageRef = inspect.Config?.Image || "";
  const ref = parseImageReference(imageRef);
  if (!ref || !ref.tag || ref.digest) throw new UpdateRefused(`${name} does not use a tagged registry image (${imageRef || "?"}); nothing to update`);

  const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
  const job: UpdateJob = { id: `${name}-${ts}`, name, image: imageRef, status: "running", startedAt: new Date().toISOString(), oldImageId: inspect.Image, steps: [] };
  jobs.set(job.id, job);
  inProgress.add(name);
  persistJobs();
  void runUpdate(job, inspect, imageRef, ts, input)
    .catch((e) => {
      job.status = job.status === "running" ? "failed" : job.status;
      job.error = job.error || e?.message || String(e);
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      inProgress.delete(name);
      persistJobs();
    });
  return job;
}

export async function waitForJob(id: string, maxMs: number): Promise<UpdateJob | null> {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    const j = jobs.get(id);
    if (!j || j.status !== "running") return j ?? getJob(id);
    await sleep(500);
  }
  return jobs.get(id) ?? null;
}

async function runUpdate(job: UpdateJob, old: DockerInspect, imageRef: string, ts: string, input: ApplyAppUpdateInput) {
  const step = (s: string) => {
    job.steps.push({ at: new Date().toISOString(), step: s });
    persistJobs();
  };
  const name = job.name;
  const wasRunning = Boolean(old.State?.Running);

  // 1. backup: full inspect + a tag on the old image so it survives the pull
  const dir = path.join(storeDir(), "backups", name);
  ensurePrivateDir(dir);
  job.backupPath = path.join(dir, `${ts}.json`);
  const oldImage = await dockerSockJson<{ Id: string; Config?: ImageConfig; RepoDigests?: string[] }>("GET", `/images/${encodeURIComponent(old.Image)}/json`);
  writePrivateFile(job.backupPath, JSON.stringify({ savedAt: new Date().toISOString(), imageRef, oldImageId: old.Image, repoDigests: oldImage.RepoDigests || [], inspect: old }, null, 2));
  const tagRepo = `zimatools-rollback/${name.toLowerCase().replace(/[^a-z0-9_.-]/g, "-")}`;
  await expectOk(dockerSockRequest("POST", `/images/${encodeURIComponent(old.Image)}/tag?repo=${encodeURIComponent(tagRepo)}&tag=${ts.toLowerCase()}`, 15_000), "tag old image");
  job.rollbackTag = `${tagRepo}:${ts.toLowerCase()}`;
  step(`backup saved, old image tagged ${job.rollbackTag}`);

  // 2. pull
  await dockerPullImage(imageRef);
  const pulled = await dockerSockJson<{ Id: string }>("GET", `/images/${encodeURIComponent(imageRef)}/json`);
  job.newImageId = pulled.Id;
  step(`pulled ${imageRef}`);
  if (pulled.Id === old.Image) {
    job.status = "up_to_date";
    await dockerSockRequest("DELETE", `/images/${encodeURIComponent(job.rollbackTag)}?noprune=true`, 15_000).catch(() => undefined);
    job.rollbackTag = undefined;
    step("image unchanged: container left untouched");
    return;
  }

  // 3. recreate (old container renamed and kept until the new one is verified)
  const parked = `${name}-zt-old-${ts.toLowerCase()}`;
  await expectOk(dockerSockRequest("POST", `/containers/${old.Id}/rename?name=${encodeURIComponent(parked)}`, 15_000), "rename old container");
  step(`old container parked as ${parked}`);
  let newId: string | null = null;
  try {
    if (wasRunning) await expectOk(dockerSockRequest("POST", `/containers/${old.Id}/stop?t=30`, 90_000), "stop old container", [304]);
    const { body, extraNetworks } = buildCreateRequest(old, imageRef, { imageDefaults: oldImage.Config });
    const created = await dockerSockJson<{ Id: string }>("POST", `/containers/create?name=${encodeURIComponent(name)}`, { body: JSON.stringify(body), timeoutMs: 30_000 });
    newId = created.Id;
    for (const n of extraNetworks) {
      await expectOk(dockerSockRequest("POST", `/networks/${encodeURIComponent(n.name)}/connect`, { body: JSON.stringify({ Container: newId, EndpointConfig: n.endpoint }), timeoutMs: 15_000 }), `connect ${n.name}`);
    }
    step("new container created");
    if (wasRunning) {
      await expectOk(dockerSockRequest("POST", `/containers/${newId}/start`, 60_000), "start new container");
      step("new container started, verifying");
      await verify(newId, old, input);
      step("verification passed");
    }
    await dockerSockRequest("DELETE", `/containers/${old.Id}?force=true&v=false`, 30_000);
    job.status = "succeeded";
    step("old container removed (volumes kept)");
  } catch (e: any) {
    job.error = e?.message || String(e);
    step(`failed: ${job.error} — rolling back`);
    if (newId) {
      job.logsTail = await sockContainerLogs(newId, 20).then((l) => l.slice(-4000)).catch(() => undefined);
      await dockerSockRequest("DELETE", `/containers/${newId}?force=true&v=false`, 30_000).catch(() => undefined);
    }
    try {
      await expectOk(dockerSockRequest("POST", `/containers/${old.Id}/rename?name=${encodeURIComponent(name)}`, 15_000), "restore old name");
      if (wasRunning) await expectOk(dockerSockRequest("POST", `/containers/${old.Id}/start`, 60_000), "restart old container", [304]);
      job.status = "rolled_back";
      step("rolled back to the previous container and image");
    } catch (re: any) {
      job.status = "rollback_failed";
      job.error += ` | rollback: ${re?.message || re}. Old container kept as ${parked}, old image tagged ${job.rollbackTag}.`;
      step("ROLLBACK FAILED — manual action needed");
    }
  }
}

async function verify(newId: string, old: DockerInspect, input: ApplyAppUpdateInput) {
  const timeoutMs = Math.max(10, Math.min(input.timeoutSec ?? 120, 900)) * 1000;
  const stableMs = Math.max(5, Math.min(input.stableSec ?? 20, 300)) * 1000;
  const first = await inspectContainer(newId);
  const test = first.Config?.Healthcheck?.Test;
  const hasHealthcheck = Array.isArray(test) && test.length > 0 && test[0] !== "NONE";
  const startCount = first.RestartCount ?? 0;
  const begin = Date.now();
  while (Date.now() - begin < timeoutMs) {
    const cur = await inspectContainer(newId);
    const v = verdictFromState(cur.State, hasHealthcheck, startCount, cur.RestartCount ?? 0);
    if (v === "fail") throw new Error(hasHealthcheck ? `healthcheck: ${cur.State?.Health?.Status ?? cur.State?.Status}` : `container ${cur.State?.Status ?? "stopped"} (restarts: ${cur.RestartCount ?? 0})`);
    if (v === "ok") return;
    if (!hasHealthcheck && Date.now() - begin >= stableMs) return;
    await sleep(2000);
  }
  if (hasHealthcheck) throw new Error(`not healthy after ${Math.round(timeoutMs / 1000)} s`);
}
