import { useState } from "preact/hooks";
import { jsonFetch } from "../lib/api";
import { appForClient, appHoldsLease, useGpu, type Lease } from "../lib/gpu";
import type { AppInfo } from "./AppTile";
import GpuHero, { GpuHeroSkeleton } from "./GpuHero";
import LiveChart, { type Series } from "./LiveChart";
import { AppIcon, Disclosure, ErrorBanner, Skeleton, Toasts, toast } from "./ui";

const TEMP_SERIES: Series[] = [{ label: "Température", color: "#f5b042", fill: true, get: (s) => s.temp }];
const MEM_SERIES: Series[] = [
  { label: "Utilisée", color: "#4da3ff", fill: true, get: (s) => s.used },
  { label: "Réservée", color: "#f5b042", dashed: true, get: (s) => s.reserved },
];

export default function GpuPanel() {
  const { status, apps, samples, error, refresh } = useGpu();
  const [busy, setBusy] = useState<string | null>(null);
  const [prioClient, setPrioClient] = useState("popcorn");
  const [prio, setPrio] = useState(100);

  async function run<T>(key: string, fn: () => Promise<T>) {
    setBusy(key);
    try {
      return await fn();
    } catch (e: any) {
      toast(e.message || String(e), true);
    } finally {
      setBusy(null);
    }
  }

  const leases: Lease[] = status?.leases || (status?.lease ? [status.lease] : []);
  const queue: any[] = status?.queue || [];
  const clients = leases.map((l) => String(l.client));
  const picker = apps.filter((a) => a.gpu);

  const acquire = (app: AppInfo) =>
    run(`acq:${app.id}`, async () => {
      const client = app.gpuClient || app.name;
      if (client !== "popcorn" && client !== "ollama" && client !== "agents") {
        await jsonFetch("/api/gpu/priority", {
          method: "POST",
          body: JSON.stringify({ client, priority: app.gpuPriority || 25 }),
        });
      }
      const res = await jsonFetch("/api/gpu/acquire", { method: "POST", body: JSON.stringify({ client }) });
      toast(
        res.granted
          ? `GPU accordé à ${app.title || client}`
          : `${app.title || client} est en file d'attente (#${res.position ?? "?"})`,
      );
      await refresh();
    });

  const release = (client?: string) =>
    run(`rel:${client || "all"}`, async () => {
      await jsonFetch("/api/gpu/release", { method: "POST", body: JSON.stringify(client ? { client } : {}) });
      toast(client ? `GPU libéré (${appForClient(apps, client)?.title || client})` : "GPU libéré");
      await refresh();
    });

  const savePriority = () =>
    run("prio", async () => {
      await jsonFetch("/api/gpu/priority", {
        method: "POST",
        body: JSON.stringify({ client: prioClient, priority: prio }),
      });
      toast("Priorité enregistrée");
      await refresh();
    });

  return (
    <div class="grid gap-5">
      <Toasts />
      <ErrorBanner error={error} />

      <div class="reveal" style={{ "--i": "0" } as any}>
        {status ? <GpuHero status={status} apps={apps} samples={samples} /> : <GpuHeroSkeleton />}
      </div>

      <section class="card-z reveal" style={{ "--i": "1" } as any}>
        <div class="flex items-center justify-between gap-3">
          <h2 class="text-lg font-semibold">Réservations et file</h2>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            disabled={!!busy || leases.length === 0}
            onClick={() => release()}
          >
            Tout libérer
          </button>
        </div>
        {!status ? (
          <Skeleton class="mt-4 h-24 w-full" />
        ) : (
          <div class="mt-4 grid gap-6 md:grid-cols-2">
            <div>
              <div class="kicker mb-3">Détenteurs</div>
              {leases.length === 0 ? (
                <p class="text-sm muted">Le GPU est libre.</p>
              ) : (
                leases.map((l) => {
                  const app = appForClient(apps, l.client);
                  return (
                    <div class="row" key={l.id}>
                      <AppIcon title={app?.title || l.client} icon={app?.icon} small />
                      <div class="min-w-0 flex-1">
                        <div class="font-medium truncate">{app?.title || l.client}</div>
                        <div class="text-xs muted num">
                          {l.exclusive ? "exclusif" : `${l.vramMiB ?? 0} MiB`} · priorité {l.priority ?? "—"}
                          {l.preemptedFrom ? ` · a pris la place de ${l.preemptedFrom}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        class="btn btn-xs btn-ghost"
                        disabled={!!busy}
                        onClick={() => release(l.client)}
                      >
                        Libérer
                      </button>
                    </div>
                  );
                })
              )}
            </div>
            <div>
              <div class="kicker mb-3">File d'attente</div>
              {queue.length === 0 ? (
                <p class="text-sm muted">Personne n'attend.</p>
              ) : (
                queue.map((q, i) => (
                  <div class="row" key={q.id}>
                    <span class="num muted w-6 text-sm">#{i + 1}</span>
                    <div class="min-w-0 flex-1 font-medium truncate">{appForClient(apps, q.client)?.title || q.client}</div>
                    <span class="text-xs muted num">
                      {q.exclusive ? "exclusif" : q.vramMiB ? `${q.vramMiB} MiB` : ""} · prio {q.priority}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </section>

      <section class="card-z reveal" style={{ "--i": "2" } as any}>
        <h2 class="text-lg font-semibold">Donner le GPU à une app</h2>
        <p class="text-sm muted mt-1">Réserve la VRAM pour l'app choisie, ou la met en file si le GPU est pris.</p>
        {!status ? (
          <Skeleton class="mt-4 h-20 w-full" />
        ) : picker.length === 0 ? (
          <p class="text-sm muted mt-4">Aucune app GPU détectée sur le NAS.</p>
        ) : (
          <div class="mt-4">
            {picker.map((app) => {
              const holds = appHoldsLease(app, clients);
              return (
                <div class="row" key={app.id}>
                  <AppIcon title={app.title || app.name} icon={app.icon} small />
                  <div class="min-w-0 flex-1">
                    <div class="font-medium truncate">{app.title || app.name}</div>
                    <div class="text-xs muted flex items-center gap-1.5">
                      <span class={`dot ${app.running ? "ok" : ""}`} />
                      {app.running ? "en cours" : "arrêtée"}
                    </div>
                  </div>
                  {holds ? (
                    <span class="chip warn">Détient le GPU</span>
                  ) : (
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      disabled={!!busy}
                      onClick={() => acquire(app)}
                    >
                      {busy === `acq:${app.id}` ? <span class="loading loading-spinner loading-xs" /> : "Demander"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section class="card-z reveal" style={{ "--i": "3" } as any}>
        <Disclosure title="Historique détaillé" hint="mémoire · température">
          {samples.length > 1 ? (
            <div class="grid gap-6 md:grid-cols-2">
              <div>
                <div class="legend mb-2">
                  <span>
                    <i style={{ background: "#4da3ff" }} />
                    Utilisée
                  </span>
                  <span>
                    <i style={{ background: "#f5b042" }} />
                    Réservée
                  </span>
                </div>
                <LiveChart samples={samples} series={MEM_SERIES} height={150} unit=" MiB" />
              </div>
              <div>
                <div class="legend mb-2">
                  <span>
                    <i style={{ background: "#f5b042" }} />
                    Température
                  </span>
                </div>
                <LiveChart samples={samples} series={TEMP_SERIES} height={150} unit="°C" />
              </div>
            </div>
          ) : (
            <p class="text-sm muted">En attente des premiers échantillons…</p>
          )}
        </Disclosure>
      </section>

      <section class="card-z reveal" style={{ "--i": "4" } as any}>
        <Disclosure title="Avancé" hint="priorités de l'arbitre">
          <p class="text-sm muted mb-3">
            Popcorn (100) prend la place d'Ollama (50) et des agents (25). Ne modifier que si nécessaire.
          </p>
          <div class="flex flex-wrap items-end gap-2">
            <input
              class="input input-bordered input-sm w-full sm:w-48"
              value={prioClient}
              onInput={(e) => setPrioClient(e.currentTarget.value)}
              placeholder="client"
              aria-label="Client"
            />
            <input
              class="input input-bordered input-sm w-full sm:w-24"
              type="number"
              value={prio}
              onInput={(e) => setPrio(Number(e.currentTarget.value))}
              aria-label="Priorité"
            />
            <button type="button" class="btn btn-sm btn-secondary" onClick={savePriority} disabled={!!busy}>
              Enregistrer
            </button>
          </div>
        </Disclosure>
      </section>
    </div>
  );
}
