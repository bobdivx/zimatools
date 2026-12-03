import type { AppInfo } from "./AppTile";
import Gauge from "./Gauge";
import LiveChart, { type Series } from "./LiveChart";
import { AnimatedNumber, AppIcon, Dot, Skeleton } from "./ui";
import { appForClient, type GpuSample, type Lease } from "../lib/gpu";

const gib = (mib: number) => mib / 1024;

const SERIES: Series[] = [
  { label: "VRAM", color: "#4da3ff", fill: true, get: (s) => (s.total > 0 ? (s.used / s.total) * 100 : null) },
  { label: "Charge GPU", color: "#a78bfa", get: (s) => s.util },
];

interface Props {
  status: any;
  apps: AppInfo[];
  samples: GpuSample[];
  /** carte compacte (accueil) : max 3 éléments en file, graphe plus bas */
  compact?: boolean;
}

export function GpuHeroSkeleton() {
  return (
    <section class="card-z" aria-busy="true">
      <Skeleton class="h-5 w-56" />
      <div class="mt-6 grid gap-6 md:grid-cols-[230px_1fr]">
        <Skeleton class="mx-auto h-[200px] w-[200px] !rounded-full" />
        <div class="grid gap-4">
          <Skeleton class="h-16 w-full" />
          <Skeleton class="h-10 w-2/3" />
          <Skeleton class="h-16 w-full" />
        </div>
      </div>
      <Skeleton class="mt-6 h-[150px] w-full" />
    </section>
  );
}

export default function GpuHero({ status, apps, samples, compact }: Props) {
  const gpu = status?.gpus?.[0];
  if (!gpu) {
    return (
      <section class="card-z">
        <div class="kicker">GPU</div>
        <p class="mt-2 text-lg font-semibold">Aucun GPU détecté</p>
        <p class="muted text-sm mt-1">nvidia-smi ne répond pas sur cet hôte.</p>
      </section>
    );
  }
  const total = gpu.memoryTotalMiB || 0;
  const used = gpu.memoryUsedMiB || 0;
  const pct = total > 0 ? (used / total) * 100 : 0;
  const reservedPct = total > 0 ? ((status.reservedMiB || 0) / total) * 100 : 0;
  const leases: Lease[] = status.leases || (status.lease ? [status.lease] : []);
  const queue: any[] = status.queue || [];
  const busy = leases.length > 0;

  return (
    <section class="card-z">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="kicker">GPU</div>
          <h2 class="text-xl font-semibold mt-1 truncate">{gpu.name}</h2>
        </div>
        <div class="flex items-center gap-2">
          {status.stub && <span class="chip warn">simulé</span>}
          <span class={`chip ${busy ? "warn" : "ok"}`}>
            <Dot tone={busy ? "warn" : "ok"} pulse />
            {busy ? "Occupé" : "Libre"}
          </span>
        </div>
      </div>

      <div class="mt-6 grid items-center gap-7 md:grid-cols-[230px_1fr]">
        <Gauge pct={pct} reservedPct={reservedPct} />

        <div class="grid gap-5 min-w-0">
          <div>
            <div class="kicker mb-2.5">{busy ? "Utilise le GPU" : "Disponible"}</div>
            {busy ? (
              <div class="grid gap-2.5">
                {leases.slice(0, 3).map((l) => {
                  const app = appForClient(apps, l.client);
                  return (
                    <div class="flex items-center gap-3 min-w-0" key={l.id}>
                      <AppIcon title={app?.title || l.client} icon={app?.icon} />
                      <div class="min-w-0">
                        <div class="font-semibold leading-tight truncate">{app?.title || l.client}</div>
                        <div class="text-sm muted mt-0.5 num">
                          {l.exclusive ? "exclusif" : `${l.vramMiB ?? 0} MiB réservés`} · priorité {l.priority ?? "—"}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p class="text-[0.95rem]">Aucune application ne réserve le GPU.</p>
            )}
          </div>

          <div>
            <div class="kicker mb-2">File d'attente</div>
            {queue.length === 0 ? (
              <p class="text-sm muted">Personne n'attend.</p>
            ) : (
              <div class="flex flex-wrap gap-2">
                {queue.slice(0, compact ? 3 : 6).map((q: any, i: number) => (
                  <span class="chip pop-in" style={{ "--i": String(i) } as any} key={q.id}>
                    <span class="num muted">#{i + 1}</span> {appForClient(apps, q.client)?.title || q.client}
                  </span>
                ))}
                {queue.length > (compact ? 3 : 6) && <span class="chip muted">+{queue.length - (compact ? 3 : 6)}</span>}
              </div>
            )}
          </div>

          <div class="stat-grid">
            <div class="stat">
              <div class="kicker">Mémoire</div>
              <div class="v">
                <AnimatedNumber value={gib(used)} decimals={1} />
                <span class="u">/ {gib(total).toFixed(0)} Go</span>
              </div>
            </div>
            <div class="stat">
              <div class="kicker">Charge</div>
              <div class="v">
                <AnimatedNumber value={gpu.utilizationPercent} />
                <span class="u">%</span>
              </div>
            </div>
            <div class="stat">
              <div class="kicker">Temp.</div>
              <div class="v">
                <AnimatedNumber value={gpu.temperatureC} />
                <span class="u">°C</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="mt-6">
        <div class="flex items-center justify-between mb-2">
          <div class="legend">
            <span>
              <i style={{ background: "#4da3ff" }} />
              VRAM
            </span>
            <span>
              <i style={{ background: "#a78bfa" }} />
              Charge GPU
            </span>
          </div>
          <span class="text-xs muted">en direct</span>
        </div>
        {samples.length > 1 ? (
          <LiveChart samples={samples} series={SERIES} yMax={100} unit="%" height={compact ? 140 : 170} />
        ) : (
          <Skeleton class="w-full" style={{ height: compact ? "140px" : "170px" }} />
        )}
      </div>
    </section>
  );
}
