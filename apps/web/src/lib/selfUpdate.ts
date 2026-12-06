// Mise à jour du module ZimaTools lui-même depuis l'UI (routes /api/self-update/*).
// Un seul état partagé par page (Nav, accueil, page MCP) : une seule lecture à la fois.
import { useEffect, useState } from "preact/hooks";
import { jsonFetch, sendJson } from "./api";

export interface SelfUpdateStatus {
  state: string;
  phase?: string;
  from?: string;
  to?: string;
  message?: string;
  finishedAt?: string | null;
  stale?: boolean;
}

export interface SelfUpdateCheck {
  runtime: string;
  selfUpdate: { enabled: boolean; applicable: boolean; reason: string | null };
  installed: { version: string | null };
  latest: { tag: string; version: string; url: string | null; publishedAt: string | null } | null;
  updateAvailable: boolean | null;
  lastUpdate: SelfUpdateStatus | null;
  error?: string;
}

export const FINAL_STATES = ["success", "failed", "rolled_back", "rollback_failed"];
export const ACTIVE_STATES = ["scheduled", "running", "rolling_back"];

type Listener = (c: SelfUpdateCheck | null) => void;
let current: SelfUpdateCheck | null = null;
let inflight: Promise<SelfUpdateCheck | null> | null = null;
let lastAt = 0;
const listeners = new Set<Listener>();

/** Lit /api/self-update/check (le serveur garde le résultat GitHub 10 min). null si pas de session. */
export function loadSelfUpdate(refresh = false): Promise<SelfUpdateCheck | null> {
  if (inflight && !refresh) return inflight;
  inflight = jsonFetch(`/api/self-update/check${refresh ? "?refresh=1" : ""}`)
    .then((c: SelfUpdateCheck) => c)
    .catch(() => null)
    .then((c) => {
      inflight = null;
      lastAt = Date.now();
      if (c || refresh) {
        current = c;
        listeners.forEach((l) => l(c));
      }
      return c;
    });
  return inflight;
}

/** État partagé, relu toutes les 10 min (et une fois au montage). */
export function useSelfUpdate(): SelfUpdateCheck | null {
  const [c, setC] = useState<SelfUpdateCheck | null>(current);
  useEffect(() => {
    listeners.add(setC);
    if (!current || Date.now() - lastAt > 60_000) void loadSelfUpdate();
    const id = setInterval(() => void loadSelfUpdate(), 10 * 60 * 1000);
    return () => {
      listeners.delete(setC);
      clearInterval(id);
    };
  }, []);
  return c;
}

export function updateOffered(c: SelfUpdateCheck | null): boolean {
  return !!c && c.updateAvailable === true && c.selfUpdate.applicable && !!c.latest;
}

export async function startSelfUpdate(version: string) {
  return sendJson("/api/self-update/apply", "POST", { version, confirm: true });
}

export async function readHealth(): Promise<{ ok?: boolean; version?: string } | null> {
  try {
    return await jsonFetch(`/health?t=${Date.now()}`);
  } catch {
    return null;
  }
}
