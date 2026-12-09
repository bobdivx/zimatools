// Detects who is really using the GPU, whether or not they asked the arbiter first.
// Read-only: nvidia-smi compute apps + /proc/<pid>/cgroup (+ Docker container names).
// Why: ZimaOS Movies (native systemd/sysext app) transcodes with NVENC/NVDEC but has no acquire/release hook.
import { containerIdFromCgroup } from "./hardware.js";
import { hostExec, type Exec } from "./exec.js";
import { dockerSockAvailable, dockerSockJson } from "../dockerSock.js";
import { readFile } from "node:fs/promises";

export interface ComputeApp {
  pid: number;
  processName: string;
  usedMiB: number | null;
}

export type ConsumerKind = "systemd" | "docker" | "process";

export interface DetectedConsumer {
  /** arbiter client name (movies, popcorn, ollama, agents…) or the container / unit name */
  client: string;
  label: string;
  kind: ConsumerKind;
  /** systemd unit or Docker container behind it */
  source: string | null;
  vramMiB: number;
  pids: number[];
  processes: string[];
}

/** Native ZimaOS Movies: systemd unit installed by install-movies.sh (extension zimaos-movies.raw). */
export const MOVIES_UNIT = "zimaos-movies.service";

export function parseComputeApps(csv: string): ComputeApp[] {
  const out: ComputeApp[] = [];
  for (const line of (csv || "").split("\n")) {
    const parts = line.split(",").map((s) => s.trim());
    if (parts.length < 2) continue;
    const pid = Number.parseInt(parts[0], 10);
    if (!Number.isFinite(pid)) continue;
    const mem = Number.parseFloat(parts[2] ?? "");
    out.push({ pid, processName: parts[1] || "?", usedMiB: Number.isFinite(mem) ? mem : null });
  }
  return out;
}

/** "0::/system.slice/zimaos-movies.service/..." → "zimaos-movies.service" (innermost *.service). */
export function systemdUnitFromCgroup(text: string): string | null {
  const units = [...(text || "").matchAll(/([A-Za-z0-9:_.\\@-]+\.service)(?=\/|\s|$)/g)].map((m) => m[1]);
  return units.length ? units[units.length - 1] : null;
}

export interface ClassifyInput {
  cgroup: string;
  /** Docker container name when the cgroup points to a container */
  containerName?: string | null;
  processName: string;
  movieUnit?: string;
}

export interface Classified {
  client: string;
  label: string;
  kind: ConsumerKind;
  source: string | null;
}

export function classifyConsumer(i: ClassifyInput): Classified {
  const movieUnit = i.movieUnit || MOVIES_UNIT;
  const unit = systemdUnitFromCgroup(i.cgroup);
  if (unit && (unit === movieUnit || /^(zimaos|icewhale)[-_]movies\.service$/i.test(unit))) {
    return { client: "movies", label: "Movies", kind: "systemd", source: unit };
  }
  const name = (i.containerName || "").replace(/^\//, "");
  if (name) {
    if (/popcorn/i.test(name)) return { client: "popcorn", label: name, kind: "docker", source: name };
    if (/^ollama$/i.test(name)) return { client: "ollama", label: name, kind: "docker", source: name };
    if (/devforge|agent/i.test(name)) return { client: "agents", label: name, kind: "docker", source: name };
    return { client: name, label: name, kind: "docker", source: name };
  }
  if (unit) return { client: unit.replace(/\.service$/, ""), label: unit, kind: "systemd", source: unit };
  return { client: i.processName, label: i.processName, kind: "process", source: null };
}

export function groupConsumers(rows: Array<ComputeApp & Classified>): DetectedConsumer[] {
  const map = new Map<string, DetectedConsumer>();
  for (const r of rows) {
    const cur = map.get(r.client) ?? { client: r.client, label: r.label, kind: r.kind, source: r.source, vramMiB: 0, pids: [], processes: [] };
    cur.vramMiB += r.usedMiB ?? 0;
    cur.pids.push(r.pid);
    if (!cur.processes.includes(r.processName)) cur.processes.push(r.processName);
    map.set(r.client, cur);
  }
  return [...map.values()].sort((a, b) => b.vramMiB - a.vramMiB || a.client.localeCompare(b.client));
}

export interface ConsumerDeps {
  exec?: Exec;
  readText?: (path: string) => Promise<string>;
  containerNames?: () => Promise<Map<string, string>>;
  nvidiaSmi?: string;
  movieUnit?: string;
}

async function defaultContainerNames(): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  try {
    if (!(await dockerSockAvailable())) return m;
    const list = await dockerSockJson<Array<{ Id: string; Names?: string[] }>>("GET", "/containers/json");
    for (const c of list || []) m.set(c.Id, (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, ""));
  } catch {
    /* docker unavailable: container processes stay unnamed */
  }
  return m;
}

/** Never throws: no nvidia-smi / no process => []. */
export async function detectGpuConsumers(deps: ConsumerDeps = {}): Promise<DetectedConsumer[]> {
  const exec = deps.exec ?? hostExec;
  const readText = deps.readText ?? ((p: string) => readFile(p, "utf8"));
  try {
    const res = await exec(
      deps.nvidiaSmi || process.env.NVIDIA_SMI_PATH?.trim() || "nvidia-smi",
      ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"],
      { timeoutMs: 5000 },
    );
    if (res.code !== 0) return [];
    const apps = parseComputeApps(res.stdout);
    if (apps.length === 0) return [];
    const names = await (deps.containerNames ?? defaultContainerNames)();
    const rows = await Promise.all(
      apps.map(async (a) => {
        let cgroup = "";
        try {
          cgroup = await readText(`/proc/${a.pid}/cgroup`);
        } catch {
          /* process gone or not visible */
        }
        const cid = containerIdFromCgroup(cgroup);
        const containerName = cid ? names.get(cid) ?? cid.slice(0, 12) : null;
        return { ...a, ...classifyConsumer({ cgroup, containerName, processName: a.processName, movieUnit: deps.movieUnit }) };
      }),
    );
    return groupConsumers(rows);
  } catch {
    return [];
  }
}
