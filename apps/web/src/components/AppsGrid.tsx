import { useMemo, useState } from "preact/hooks";
import { jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import AppTile, { type AppInfo, type UpdateHint } from "./AppTile";
import WatchdogPanel, { type WatchdogMap } from "./WatchdogPanel";
import { ErrorBanner, Skeleton } from "./ui";

type FilterId = "all" | "running" | "stopped" | "gpu";

export default function AppsGrid() {
  const [data, setData] = useState<any>(null);
  const [leaseClient, setLeaseClient] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterId>("all");
  const [wdResults, setWdResults] = useState<WatchdogMap>({});

  usePolling(async () => {
    try {
      const [listed, status] = await Promise.all([
        jsonFetch("/api/apps"),
        jsonFetch("/api/gpu/status").catch(() => null),
      ]);
      setError(null);
      setData(listed);
      setLeaseClient(status?.lease?.client || null);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }, 5000);

  const apps: AppInfo[] = data?.apps || [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return apps.filter((app) => {
      if (filter === "running" && !app.running) return false;
      if (filter === "stopped" && app.running) return false;
      if (filter === "gpu" && !app.gpu) return false;
      if (!q) return true;
      return `${app.title} ${app.name} ${app.image}`.toLowerCase().includes(q);
    });
  }, [apps, filter, query]);

  const running = filtered.filter((a) => a.running);
  const stopped = filtered.filter((a) => !a.running);

  const isHolder = (app: AppInfo) =>
    Boolean(leaseClient && (app.gpuClient === leaseClient || app.name === leaseClient));

  function hintFor(app: AppInfo): UpdateHint | undefined {
    const r = wdResults[app.name];
    if (r?.status === "updated") return "updated";
    if (r?.status === "error") return "error";
    return undefined;
  }

  const counts = {
    all: apps.length,
    running: apps.filter((a) => a.running).length,
    stopped: apps.filter((a) => !a.running).length,
    gpu: apps.filter((a) => a.gpu).length,
  };

  return (
    <div class="grid gap-5">
      <ErrorBanner error={error} />

      <div class="reveal" style={{ "--i": "0" } as any}>
        <WatchdogPanel onResults={setWdResults} />
      </div>

      <div
        class="reveal flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
        style={{ "--i": "1" } as any}
      >
        <div class="segmented" role="group" aria-label="Filtrer les applications">
          {(
            [
              ["all", "Toutes", counts.all],
              ["running", "En cours", counts.running],
              ["stopped", "Arrêtées", counts.stopped],
              ["gpu", "GPU", counts.gpu],
            ] as const
          ).map(([id, label, n]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
              {data && <span class="n num">{n}</span>}
            </button>
          ))}
        </div>
        <input
          type="search"
          class="input input-bordered input-sm w-full sm:w-60"
          placeholder="Rechercher une app…"
          aria-label="Rechercher une application"
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
      </div>

      {data?.error && <p class="text-sm muted">{data.error}</p>}

      {!data ? (
        <div class="app-grid" aria-busy="true">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} class="h-[70px] !rounded-[18px]" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div class="card-z muted text-center fade-in">Aucune application ne correspond.</div>
      ) : (
        <div class="grid gap-7">
          {running.length > 0 && (
            <section class="grid gap-3">
              <h2 class="kicker">
                En cours <span class="num opacity-60 ml-1">{running.length}</span>
              </h2>
              <div class="app-grid">
                {running.map((app, i) => (
                  <AppTile key={app.id} app={app} index={i} holder={isHolder(app)} updateHint={hintFor(app)} />
                ))}
              </div>
            </section>
          )}
          {stopped.length > 0 && (
            <section class="grid gap-3">
              <h2 class="kicker">
                Arrêtées <span class="num opacity-60 ml-1">{stopped.length}</span>
              </h2>
              <div class="app-grid">
                {stopped.map((app, i) => (
                  <AppTile key={app.id} app={app} index={i} holder={isHolder(app)} updateHint={hintFor(app)} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
