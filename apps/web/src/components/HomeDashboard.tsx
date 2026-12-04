import { iconSources } from "../lib/appIcons";
import { buildViews, compareViews, isMulti } from "../lib/groups";
import { t } from "../lib/i18n";
import { useState } from "preact/hooks";
import { href, jsonFetch } from "../lib/api";
import { useGpu } from "../lib/gpu";
import { usePolling } from "../lib/motion";
import GpuHero, { GpuHeroSkeleton } from "./GpuHero";
import StorageAlerts from "./StorageAlerts";
import HomeWidgets from "./HomeWidgets";
import { AnimatedNumber, AppIcon, CopyButton, Dot, EmptyState, ErrorBanner, Skeleton } from "./ui";

export default function HomeDashboard() {
  const { status, apps, appGroups, appsMeta, samples, error } = useGpu();
  const [health, setHealth] = useState<any>(null);
  const [mcp, setMcp] = useState<any>(null);

  usePolling(async () => {
    const [h, m] = await Promise.all([
      jsonFetch("/health").catch(() => null),
      jsonFetch("/api/mcp").catch(() => null),
    ]);
    setHealth(h);
    setMcp(m);
  }, 10000);

  // Le dock montre des apps (groupes), pas 55 conteneurs : DevForge = une tuile avec son nombre de conteneurs.
  const views = buildViews(apps, appGroups).sort(compareViews);
  const running = views.filter((v) => v.group.running > 0);
  const mcpLoaded = health !== null || mcp !== null;
  const mcpUp = !!health?.ok && (mcp?.mcp?.reachable !== false || !!mcp?.mcp?.authRequired);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const apiUrl: string = typeof mcp?.mcp?.url === "string" ? mcp.mcp.url : "";
  const internal = !apiUrl || /:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(?::|\/|$)/.test(apiUrl);
  const mcpUrl = !internal ? apiUrl : origin ? `${origin}${href("/mcp")}` : "";
  const toolCount = (mcp?.categories || []).reduce((n: number, c: any) => n + (c.tools?.length || 0), 0);

  const dock = running.slice(0, 11);

  return (
    <div class="grid gap-5">
      <ErrorBanner error={error} />

      <StorageAlerts />

      <HomeWidgets />

      <div class="reveal" style={{ "--i": "2" } as any}>
        {status ? <GpuHero status={status} apps={apps} samples={samples} compact /> : <GpuHeroSkeleton />}
      </div>

      <div class="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section class="card-z reveal" style={{ "--i": "3" } as any}>
          <div class="flex items-center justify-between gap-3">
            <div>
              <div class="kicker">{t("Applications")}</div>
              {appsMeta && (
                <div class="mt-1 flex items-baseline gap-2">
                  <span class="display text-2xl font-semibold">
                    <AnimatedNumber value={running.length} />
                  </span>
                  <span class="muted text-sm">{t("running of {n}", { n: views.length })}</span>
                  {apps.length > views.length && <span class="muted text-xs">· {t("{n} containers", { n: apps.length })}</span>}
                </div>
              )}
            </div>
            <a href={href("/apps")} class="link-arrow">
              {t("View all")} <span aria-hidden="true">→</span>
            </a>
          </div>
          {!appsMeta ? (
            <div class="app-dock mt-5">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} class="grid justify-items-center gap-2">
                  <Skeleton class="h-[60px] w-[60px] !rounded-[18px]" />
                  <Skeleton class="h-3 w-14" />
                </div>
              ))}
            </div>
          ) : running.length === 0 ? (
            <EmptyState
              icon="apps"
              title={appsMeta.ok === false ? t("Docker unavailable") : t("No app running")}
              hint={appsMeta.ok === false ? appsMeta.error : t("Start an app from ZimaOS: it shows up here automatically.")}
            />
          ) : (
            <div class="app-dock mt-5">
              {dock.map((v, i) => (
                <a key={v.group.id} href={href("/apps") + (isMulti(v) ? `#g=${encodeURIComponent(v.group.id)}` : "")} class="dock-tile pop-in" style={{ "--i": String(i) } as any} title={isMulti(v) ? `${v.group.name} · ${t("{r}/{n} running", { r: v.group.running, n: v.group.total })}` : v.group.name}>
                  <span class="dock-icon-wrap">
                    <AppIcon title={v.group.name} sources={iconSources(v.main)} />
                    {v.rows.some((r) => r.app.gpu) && <span class="dock-badge">GPU</span>}
                    {isMulti(v) && <span class="group-count num">{v.group.total}</span>}
                  </span>
                  <span class="dock-name">{v.group.name}</span>
                </a>
              ))}
              {running.length > dock.length && (
                <a href={href("/apps")} class="dock-tile" title={t("View all")}>
                  <span class="app-icon !bg-[var(--surface-2)] num">+{running.length - dock.length}</span>
                  <span class="dock-name muted">{t("More")}</span>
                </a>
              )}
            </div>
          )}
        </section>

        <section class="card-z reveal" style={{ "--i": "4" } as any}>
          <div class="flex items-center justify-between">
            <div class="kicker">{t("MCP server")}</div>
            <a href={href("/mcp")} class="link-arrow">
              {t("Configure")} <span aria-hidden="true">→</span>
            </a>
          </div>
          {mcpLoaded ? (
            <>
              <div class="mt-3 flex items-center gap-3">
                <Dot tone={mcpUp ? "ok" : "bad"} pulse={mcpUp} />
                <span class="display text-2xl font-semibold">{mcpUp ? t("Online") : t("Offline")}</span>
              </div>
              {toolCount > 0 && <p class="muted text-sm mt-1">{t("{n} tools for your AI agents", { n: toolCount })}</p>}
              <div class="url-pill mt-4">
                <code title={mcpUrl}>{mcpUrl || "…"}</code>
                <CopyButton text={mcpUrl} />
              </div>
            </>
          ) : (
            <div class="mt-3 grid gap-3">
              <Skeleton class="h-9 w-40" />
              <Skeleton class="h-11 w-full" />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
