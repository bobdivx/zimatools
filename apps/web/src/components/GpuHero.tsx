import type { AppInfo } from "./AppTile";
import Gauge from "./Gauge";
import LiveChart, { type Series } from "./LiveChart";
import { AnimatedNumber, AppIcon, Dot, Skeleton } from "./ui";
import { iconSources } from "../lib/appIcons";
import { t } from "../lib/i18n";
import { appForClient, detectedUsers, type GpuSample, type Lease } from "../lib/gpu";

const gib = (mib: number) => mib / 1024;

const SERIES: Series[] = [
  { label: "VRAM", color: "#3d7bff", fill: true, get: (s) => (s.total > 0 ? (s.used / s.total) * 100 : null) },
  { label: t("GPU load"), color: "#a78bfa", get: (s) => s.util },
];

interface Props {
  status: any;
  apps: AppInfo[];
  samples: GpuSample[];
  /** compact card (home): chart + key figures only, no card chrome (parent is the link) */
  compact?: boolean;
}

export function GpuHeroSkeleton({ compact }: { compact?: boolean } = {}) {
  if (compact) {
    return (
      <div aria-busy="true">
        <Skeleton class="h-5 w-40" />
        <Skeleton class="mt-4 h-[150px] w-full !rounded-[16px]" />
        <div class="home-gpu-metrics mt-4">
          <Skeleton class="h-10 w-24" />
          <Skeleton class="h-10 w-28" />
          <Skeleton class="h-10 w-20" />
        </div>
      </div>
    );
  }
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
    const empty = (
      <>
        <div class="kicker">GPU</div>
        <p class="mt-2 text-lg font-semibold">{t("No GPU detected")}</p>
        <p class="muted text-sm mt-1">{t("nvidia-smi does not respond on this host.")}</p>
      </>
    );
    return compact ? empty : <section class="card-z">{empty}</section>;
  }
  const total = gpu.memoryTotalMiB || 0;
  const used = gpu.memoryUsedMiB || 0;
  const pct = total > 0 ? (used / total) * 100 : 0;
  const reservedPct = total > 0 ? ((status.reservedMiB || 0) / total) * 100 : 0;
  const leases: Lease[] = status.leases || (status.lease ? [status.lease] : []);
  const queue: any[] = status.queue || [];
  const detected = detectedUsers(status);
  const busy = leases.length > 0 || detected.some((d) => d.yieldedTo);

  // Accueil : uniquement le graphique + une ligne de chiffres (%, VRAM, temp).
  // Les baux, la file et la jauge restent sur la page GPU.
  if (compact) {
    return (
      <>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="kicker">GPU</div>
            <h2 class="text-lg font-semibold mt-1 truncate">{gpu.name}</h2>
          </div>
          <div class="flex items-center gap-2">
            {status.stub && <span class="chip warn">{t("simulated")}</span>}
            <span class={`chip ${busy ? "warn" : "ok"}`}>
              <Dot tone={busy ? "warn" : "ok"} pulse />
              {busy ? t("Busy") : t("Free")}
            </span>
            <span class="link-arrow">
              {t("Details")} <span aria-hidden="true">→</span>
            </span>
          </div>
        </div>
        <div class="mt-4">
          <div class="flex items-center justify-between mb-2">
            <div class="legend">
              <span>
                <i style={{ background: "#3d7bff" }} />
                VRAM
              </span>
              <span>
                <i style={{ background: "#a78bfa" }} />
                {t("GPU load")}
              </span>
            </div>
            <span class="text-xs muted">{t("live")}</span>
          </div>
          {samples.length > 1 ? (
            <LiveChart samples={samples} series={SERIES} yMax={100} unit="%" height={150} />
          ) : (
            <div class="chart-wait" style={{ height: "150px" }}>
              <Skeleton class="absolute inset-0 !rounded-[16px]" />
              <span class="relative text-xs muted">{t("Collecting live samples…")}</span>
            </div>
          )}
        </div>
        <div class="home-gpu-metrics mt-4">
          <div class="metric">
            <div class="kicker">{t("Load")}</div>
            <div class="v">
              <AnimatedNumber value={gpu.utilizationPercent} />
              <span class="u">%</span>
            </div>
          </div>
          <div class="metric">
            <div class="kicker">{t("Memory")}</div>
            <div class="v">
              <AnimatedNumber value={gib(used)} decimals={1} />
              <span class="u">/ {gib(total).toFixed(0)} {t("GB")}</span>
            </div>
          </div>
          <div class="metric">
            <div class="kicker">{t("Temp.")}</div>
            <div class="v">
              <AnimatedNumber value={gpu.temperatureC} />
              <span class="u">°C</span>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <section class="card-z">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="kicker">GPU</div>
          <h2 class="text-xl font-semibold mt-1 truncate">{gpu.name}</h2>
        </div>
        <div class="flex items-center gap-2">
          {status.stub && <span class="chip warn">{t("simulated")}</span>}
          <span class={`chip ${busy ? "warn" : "ok"}`}>
            <Dot tone={busy ? "warn" : "ok"} pulse />
            {busy ? t("Busy") : t("Free")}
          </span>
        </div>
      </div>

      <div class="mt-6 grid items-center gap-7 md:grid-cols-[230px_1fr]">
        <Gauge pct={pct} reservedPct={reservedPct} />

        <div class="grid gap-5 min-w-0">
          <div>
            <div class="kicker mb-2.5">{busy ? t("Using the GPU") : t("Available")}</div>
            {busy ? (
              <div class="grid gap-2.5">
                {leases.slice(0, 3).map((l) => {
                  const app = appForClient(apps, l.client);
                  return (
                    <div class="flex items-center gap-3 min-w-0" key={l.id}>
                      <AppIcon title={app?.title || l.client} sources={iconSources(app ?? { name: l.client, image: "" })} />
                      <div class="min-w-0">
                        <div class="font-semibold leading-tight truncate">{app?.title || l.client}</div>
                        <div class="text-sm muted mt-0.5 num">
                          {l.exclusive ? t("exclusive") : t("{n} MiB reserved", { n: l.vramMiB ?? 0 })} · {t("priority")} {l.priority ?? "—"}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {detected.slice(0, 3).map((d) => (
                  <div class="flex items-center gap-3 min-w-0" key={`det:${d.client}`}>
                    <AppIcon title={d.label} sources={iconSources({ name: d.client, image: "" })} />
                    <div class="min-w-0">
                      <div class="font-semibold leading-tight truncate">{d.label}</div>
                      <div class="text-sm muted mt-0.5 num">
                        {t("{n} MiB in use", { n: Math.round(d.vramMiB) })} · {t("detected, no reservation")} · {t("priority")} {d.priority}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p class="text-[0.95rem]">{t("No application is reserving the GPU.")}</p>
            )}
          </div>

          <div>
            <div class="kicker mb-2">{t("Queue")}</div>
            {queue.length === 0 ? (
              <p class="text-sm muted">{t("Nobody is waiting.")}</p>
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
              <div class="kicker">{t("Memory")}</div>
              <div class="v">
                <AnimatedNumber value={gib(used)} decimals={1} />
                <span class="u">/ {gib(total).toFixed(0)} {t("GB")}</span>
              </div>
            </div>
            <div class="stat">
              <div class="kicker">{t("Load")}</div>
              <div class="v">
                <AnimatedNumber value={gpu.utilizationPercent} />
                <span class="u">%</span>
              </div>
            </div>
            <div class="stat">
              <div class="kicker">{t("Temp.")}</div>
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
              <i style={{ background: "#3d7bff" }} />
              VRAM
            </span>
            <span>
              <i style={{ background: "#a78bfa" }} />
              {t("GPU load")}
            </span>
          </div>
          <span class="text-xs muted">{t("live")}</span>
        </div>
        {samples.length > 1 ? (
          <LiveChart samples={samples} series={SERIES} yMax={100} unit="%" height={compact ? 140 : 170} />
        ) : (
          <div class="chart-wait" style={{ height: compact ? "140px" : "170px" }}>
            <Skeleton class="absolute inset-0 !rounded-[16px]" />
            <span class="relative text-xs muted">{t("Collecting live samples…")}</span>
          </div>
        )}
      </div>
    </section>
  );
}
