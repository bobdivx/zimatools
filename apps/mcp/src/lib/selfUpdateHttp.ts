import {
  applyUpdate,
  checkForUpdate,
  fetchPublishedSha256,
  MODULE_TAG_PREFIX,
  normalizeVersion,
  readStatus,
  UpdateError,
  updateConfig,
  type ApplyDeps,
  type CheckResult,
  type Fetcher,
  type UpdateConfig,
} from "./selfUpdate.js";

/**
 * Mise à jour du module depuis l'UI web (routes /api/self-update/*).
 * Aucune logique propre : vérification et installation passent par checkForUpdate / applyUpdate,
 * exactement comme les outils MCP zimatools.update_check / zimatools.update_apply.
 * En plus : l'empreinte publiée `zimatools.raw.sha256` est lue et imposée à applyUpdate (qui la
 * compare à SHA256SUMS puis à l'image téléchargée).
 */

export const CHECK_CACHE_MS = 10 * 60 * 1000;

export interface SelfUpdateServiceOptions {
  config?: () => UpdateConfig;
  fetcher?: Fetcher;
  runner?: ApplyDeps["runner"];
  now?: () => number;
  cacheMs?: number;
}

export interface ApplyBody {
  version?: unknown;
  confirm?: unknown;
}

export type ApplyOutcome =
  | { status: 200; body: Record<string, unknown> }
  | { status: 400 | 500; body: { ok: false; refused: boolean; error: string } };

export function createSelfUpdateService(opts: SelfUpdateServiceOptions = {}) {
  const cfgOf = opts.config ?? (() => updateConfig());
  const now = opts.now ?? Date.now;
  const cacheMs = opts.cacheMs ?? CHECK_CACHE_MS;
  let cache: { at: number; result: CheckResult } | null = null;

  /** GitHub limite l'API anonyme à 60 req/h : le résultat est gardé 10 min, sauf refresh. */
  async function check(refresh = false): Promise<CheckResult> {
    const cfg = cfgOf();
    if (!refresh && cache && now() - cache.at < cacheMs) {
      return { ...cache.result, lastUpdate: await readStatus(cfg, now()) };
    }
    const result = await checkForUpdate(cfg, { fetcher: opts.fetcher });
    cache = result.error ? null : { at: now(), result };
    return result;
  }

  async function apply(body: ApplyBody): Promise<ApplyOutcome> {
    if (body?.confirm !== true) {
      return { status: 400, body: { ok: false, refused: true, error: "confirm=true is required (the service restarts)." } };
    }
    const version = typeof body.version === "string" ? body.version : "";
    const cfg = cfgOf();
    try {
      const target = normalizeVersion(version);
      const sha256 = target ? await fetchPublishedSha256(cfg, `${MODULE_TAG_PREFIX}${target}`, opts.fetcher) : null;
      const out = await applyUpdate({ version, confirm: true, sha256: sha256 ?? undefined }, cfg, {
        fetcher: opts.fetcher,
        runner: opts.runner,
        now: opts.now,
      });
      cache = null;
      return { status: 200, body: { ok: true, publishedSha256: sha256, ...out } };
    } catch (e: any) {
      const refused = e instanceof UpdateError;
      return { status: refused ? 400 : 500, body: { ok: false, refused, error: e?.message || String(e) } };
    }
  }

  return { check, apply, clearCache: () => void (cache = null) };
}

export type SelfUpdateService = ReturnType<typeof createSelfUpdateService>;
