import { useEffect, useRef, useState } from "preact/hooks";
import { apiBase, jsonFetch } from "./api";
import { usePolling } from "./motion";
import type { AppInfo } from "../components/AppTile";
import type { AppGroupInfo } from "./groups";

export interface GpuSample {
  t: number;
  used: number;
  reserved: number;
  total: number;
  util: number | null;
  temp: number | null;
}

export interface Lease {
  id: string;
  client: string;
  exclusive?: boolean;
  vramMiB?: number;
  priority?: number;
  preemptedFrom?: string;
}

/** GPU user seen by nvidia-smi (e.g. ZimaOS Movies, which has no acquire/release hook). */
export interface DetectedGpuUser {
  client: string;
  label: string;
  kind: "systemd" | "docker" | "process";
  source: string | null;
  vramMiB: number;
  priority: number;
  /** true when the client also holds a lease (then it is already listed with the holders) */
  reserved: boolean;
  /** lower priorities leave it room and wait for it */
  yieldedTo: boolean;
}

/** Detected users that have no lease. */
export function detectedUsers(status: any): DetectedGpuUser[] {
  return ((status?.detected as DetectedGpuUser[] | undefined) || []).filter((d) => !d.reserved);
}

export const MAX_SAMPLES = 60;

export function appHoldsLease(app: AppInfo, clients: string[]) {
  return clients.some((client) => app.gpuClient === client || app.name === client);
}

export function appForClient(apps: AppInfo[], client: string) {
  return apps.find((a) => a.gpuClient === client || a.name === client);
}

/** Statut GPU + apps + échantillons live (poll 5 s) ; SSE de l'arbitre pour rafraîchir immédiatement. */
export function useGpu({ events = true }: { events?: boolean } = {}) {
  const [status, setStatus] = useState<any>(null);
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [appGroups, setAppGroups] = useState<AppGroupInfo[] | null>(null);
  const [appsMeta, setAppsMeta] = useState<any>(null);
  const [samples, setSamples] = useState<GpuSample[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastAt, setLastAt] = useState<number | null>(null);
  const alive = useRef(true);

  async function refresh() {
    try {
      const [s, a] = await Promise.all([
        jsonFetch("/api/gpu/status"),
        jsonFetch("/api/apps").catch(() => null),
      ]);
      if (!alive.current) return;
      setError(null);
      setStatus(s);
      if (a) {
        setApps(a.apps || []);
        setAppGroups(a.groups || null);
        setAppsMeta(a);
      }
      setLastAt(Date.now());
      const g = s?.gpus?.[0];
      if (g) {
        const point: GpuSample = {
          t: Date.now(),
          used: g.memoryUsedMiB || 0,
          reserved: s?.reservedMiB || 0,
          total: g.memoryTotalMiB || 0,
          util: g.utilizationPercent ?? null,
          temp: g.temperatureC ?? null,
        };
        setSamples((prev) => [...prev, point].slice(-MAX_SAMPLES));
      }
    } catch (e: any) {
      if (alive.current) setError(e.message || String(e));
    }
  }

  usePolling(refresh, 5000);

  const ready = status != null;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!events || !ready || typeof EventSource === "undefined") return;
    const es = new EventSource(`${apiBase()}/api/gpu/events`);
    const again = () => void refresh();
    for (const name of ["queued", "granted", "released", "preempted", "position"]) {
      es.addEventListener(name, again);
    }
    return () => es.close();
  }, [events, ready]);

  return { status, apps, appGroups, appsMeta, samples, error, lastAt, refresh, ready };
}
