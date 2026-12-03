/**
 * Authentification par jeton de session ZimaOS (module natif).
 *
 * Activé par ZIMATOOLS_ZIMAOS_AUTH=1. Le jeton présenté (Authorization brut à la
 * CasaOS, ou "Bearer <jeton>") est validé en appelant l'API utilisateur ZimaOS
 * locale. Résultats mis en cache brièvement pour ne pas marteler ZimaOS.
 *
 * À AJUSTER QUAND L'ALPHA 2.0 SORT : la route de validation officielle et le
 * format de jeton ne sont pas encore publiés. Valeur par défaut : la route
 * CasaOS-UserService `GET /v1/users/current` (pratique communautaire).
 */
const OK_TTL_MS = 60_000;
const KO_TTL_MS = 10_000;
const MAX_CACHE = 256;
const cache = new Map<string, { ok: boolean; exp: number }>();

export function zimaosAuthEnabled(): boolean {
  const raw = (process.env.ZIMATOOLS_ZIMAOS_AUTH || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** Extrait le jeton : "Bearer xxx" ou valeur brute (convention CasaOS). */
export function extractZimaosToken(authorization: string | undefined): string | null {
  if (!authorization) return null;
  const trimmed = authorization.trim();
  if (!trimmed) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  if (match) return match[1];
  if (/\s/.test(trimmed)) return null;
  return trimmed;
}

function checkUrl(): string {
  const base = (process.env.ZIMAOS_API_BASE || "http://127.0.0.1").replace(/\/$/, "");
  const path = process.env.ZIMAOS_AUTH_CHECK_PATH || "/v1/users/current";
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

let fetcher: Fetcher = (url, init) => fetch(url, init);

/** Pour les tests. */
export function setZimaosFetcher(f: Fetcher | null): void {
  fetcher = f ?? ((url, init) => fetch(url, init));
  cache.clear();
}

function remember(token: string, ok: boolean, now: number) {
  if (cache.size >= MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(token, { ok, exp: now + (ok ? OK_TTL_MS : KO_TTL_MS) });
}

export async function zimaosTokenValid(token: string | null, now = Date.now()): Promise<boolean> {
  if (!token || token.length < 8 || token.length > 4096) return false;
  const hit = cache.get(token);
  if (hit && hit.exp > now) return hit.ok;
  let ok = false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetcher(checkUrl(), {
        headers: { Authorization: token, Accept: "application/json" },
        signal: ctrl.signal,
      });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { success?: number } | null;
        // CasaOS renvoie {success: 200, data: {...}} ; un 200 HTTP sans champ success est accepté.
        ok = !body || body.success === undefined || body.success === 200;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    ok = false;
  }
  remember(token, ok, now);
  return ok;
}
