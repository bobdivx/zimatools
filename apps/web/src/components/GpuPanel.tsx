import { useState } from "preact/hooks";
import { iconSources } from "../lib/appIcons";
import { t } from "../lib/i18n";
import { jsonFetch } from "../lib/api";
import { appForClient, appHoldsLease, detectedUsers, useGpu, type Lease } from "../lib/gpu";
import type { AppInfo } from "./AppTile";
import GpuHero, { GpuHeroSkeleton } from "./GpuHero";
import LiveChart, { type Series } from "./LiveChart";
import { AppIcon, Disclosure, ErrorBanner, Skeleton, Toasts, toast } from "./ui";

const TEMP_SERIES: Series[] = [{ label: t("Temperature"), color: "#ffb020", fill: true, get: (s) => s.temp }];
const MEM_SERIES: Series[] = [
  { label: t("Used"), color: "#3d7bff", fill: true, get: (s) => s.used },
  { label: t("Reserved"), color: "#ffb020", dashed: true, get: (s) => s.reserved },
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
  const detected = detectedUsers(status);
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
          ? t("GPU granted to {app}", { app: app.title || client })
          : t("{app} is queued (#{pos})", { app: app.title || client, pos: res.position ?? "?" }),
      );
      await refresh();
    });

  const release = (client?: string) =>
    run(`rel:${client || "all"}`, async () => {
      await jsonFetch("/api/gpu/release", { method: "POST", body: JSON.stringify(client ? { client } : {}) });
      toast(client ? t("GPU released ({app})", { app: appForClient(apps, client)?.title || client }) : t("GPU released"));
      await refresh();
    });

  const savePriority = () =>
    run("prio", async () => {
      await jsonFetch("/api/gpu/priority", {
        method: "POST",
        body: JSON.stringify({ client: prioClient, priority: prio }),
      });
      toast(t("Priority saved"));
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
          <h2 class="text-lg font-semibold">{t("Reservations and queue")}</h2>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            disabled={!!busy || leases.length === 0}
            onClick={() => release()}
          >
            {t("Release all")}
          </button>
        </div>
        {!status ? (
          <Skeleton class="mt-4 h-24 w-full" />
        ) : (
          <div class="mt-4 grid gap-6 md:grid-cols-2">
            <div>
              <div class="kicker mb-3">{t("Holders")}</div>
              {leases.length === 0 && detected.length === 0 ? (
                <p class="text-sm muted">{t("The GPU is free.")}</p>
              ) : (
                [...leases].map((l) => {
                  const app = appForClient(apps, l.client);
                  return (
                    <div class="row" key={l.id}>
                      <AppIcon title={app?.title || l.client} sources={iconSources(app ?? { name: l.client, image: "" })} small />
                      <div class="min-w-0 flex-1">
                        <div class="font-medium truncate">{app?.title || l.client}</div>
                        <div class="text-xs muted num">
                          {l.exclusive ? t("exclusive") : `${l.vramMiB ?? 0} MiB`} · {t("priority")} {l.priority ?? "—"}
                          {l.preemptedFrom ? ` · ${t("took the place of {name}", { name: l.preemptedFrom })}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        class="btn btn-xs btn-ghost"
                        disabled={!!busy}
                        onClick={() => release(l.client)}
                      >
                        {t("Release")}
                      </button>
                    </div>
                  );
                })
              )}
              {detected.map((d) => (
                <div class="row" key={`det:${d.client}`}>
                  <AppIcon title={d.label} sources={iconSources({ name: d.client, image: "" })} small />
                  <div class="min-w-0 flex-1">
                    <div class="font-medium truncate">{d.label}</div>
                    <div class="text-xs muted num">
                      {t("{n} MiB in use", { n: Math.round(d.vramMiB) })} · {t("priority")} {d.priority}
                      {d.yieldedTo ? ` · ${t("lower priorities wait for it")}` : ""}
                    </div>
                  </div>
                  <span class="chip">{t("detected, no reservation")}</span>
                </div>
              ))}
            </div>
            <div>
              <div class="kicker mb-3">{t("Queue")}</div>
              {queue.length === 0 ? (
                <p class="text-sm muted">{t("Nobody is waiting.")}</p>
              ) : (
                queue.map((q, i) => (
                  <div class="row" key={q.id}>
                    <span class="num muted w-6 text-sm">#{i + 1}</span>
                    <div class="min-w-0 flex-1 font-medium truncate">{appForClient(apps, q.client)?.title || q.client}</div>
                    <span class="text-xs muted num">
                      {q.exclusive ? t("exclusive") : q.vramMiB ? `${q.vramMiB} MiB` : ""} · {t("prio")} {q.priority}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </section>

      <section class="card-z reveal" style={{ "--i": "2" } as any}>
        <h2 class="text-lg font-semibold">{t("Give the GPU to an app")}</h2>
        <p class="text-sm muted mt-1">{t("Reserves VRAM for the chosen app, or queues it if the GPU is taken.")}</p>
        {!status ? (
          <Skeleton class="mt-4 h-20 w-full" />
        ) : picker.length === 0 ? (
          <p class="text-sm muted mt-4">{t("No GPU app detected on the NAS.")}</p>
        ) : (
          <div class="mt-4">
            {picker.map((app) => {
              const holds = appHoldsLease(app, clients);
              return (
                <div class="row" key={app.id}>
                  <AppIcon title={app.title || app.name} sources={iconSources(app)} small />
                  <div class="min-w-0 flex-1">
                    <div class="font-medium truncate">{app.title || app.name}</div>
                    <div class="text-xs muted flex items-center gap-1.5">
                      <span class={`dot ${app.running ? "ok" : ""}`} />
                      {app.running ? t("running") : t("stopped")}
                    </div>
                  </div>
                  {holds ? (
                    <span class="chip warn">{t("Holds the GPU")}</span>
                  ) : (
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      disabled={!!busy}
                      onClick={() => acquire(app)}
                    >
                      {busy === `acq:${app.id}` ? <span class="loading loading-spinner loading-xs" /> : t("Request")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section class="card-z reveal" style={{ "--i": "3" } as any}>
        <Disclosure title={t("Detailed history")} hint={t("memory · temperature")}>
          {samples.length > 1 ? (
            <div class="grid gap-6 md:grid-cols-2">
              <div>
                <div class="legend mb-2">
                  <span>
                    <i style={{ background: "#3d7bff" }} />
                    {t("Used")}
                  </span>
                  <span>
                    <i style={{ background: "#ffb020" }} />
                    {t("Reserved")}
                  </span>
                </div>
                <LiveChart samples={samples} series={MEM_SERIES} height={150} unit=" MiB" />
              </div>
              <div>
                <div class="legend mb-2">
                  <span>
                    <i style={{ background: "#ffb020" }} />
                    {t("Temperature")}
                  </span>
                </div>
                <LiveChart samples={samples} series={TEMP_SERIES} height={150} unit="°C" />
              </div>
            </div>
          ) : (
            <p class="text-sm muted">{t("Waiting for the first samples…")}</p>
          )}
        </Disclosure>
      </section>

      <section class="card-z reveal" style={{ "--i": "4" } as any}>
        <Disclosure title={t("Advanced")} hint={t("arbiter priorities")}>
          <p class="text-sm muted mb-3">
            {t("Popcorn (100) takes the place of Movies (75), Ollama (50) and agents (25). Only change if needed.")}
          </p>
          <div class="flex flex-wrap items-end gap-2">
            <input
              class="input input-bordered input-sm w-full sm:w-48"
              value={prioClient}
              onInput={(e) => setPrioClient(e.currentTarget.value)}
              placeholder={t("client")}
              aria-label={t("Client")}
            />
            <input
              class="input input-bordered input-sm w-full sm:w-24"
              type="number"
              value={prio}
              onInput={(e) => setPrio(Number(e.currentTarget.value))}
              aria-label={t("Priority")}
            />
            <button type="button" class="btn btn-sm btn-secondary" onClick={savePriority} disabled={!!busy}>
              {t("Save")}
            </button>
          </div>
        </Disclosure>
      </section>
    </div>
  );
}
