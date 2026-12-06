import { buildViews, compareViews } from "../lib/groups";
import { t } from "../lib/i18n";
import { useState } from "preact/hooks";
import { href, jsonFetch } from "../lib/api";
import { useGpu } from "../lib/gpu";
import { usePolling } from "../lib/motion";
import type { UpdatesPayload } from "../lib/appUpdates";
import GpuHero, { GpuHeroSkeleton } from "./GpuHero";
import StorageAlerts from "./StorageAlerts";
import SelfUpdate from "./SelfUpdate";
import HomeWidgets from "./HomeWidgets";
import { AnimatedNumber, CopyButton, Dot, ErrorBanner, Skeleton } from "./ui";

export default function HomeDashboard() {
  const { status, apps, appGroups, appsMeta, samples, error } = useGpu();
  const [health, setHealth] = useState<any>(null);
  const [mcp, setMcp] = useState<any>(null);
  const [updates, setUpdates] = useState<UpdatesPayload | null>(null);

  usePolling(async () => {
    const [h, m] = await Promise.all([
      jsonFetch("/health").catch(() => null),
      jsonFetch("/api/mcp").catch(() => null),
    ]);
    setHealth(h);
    setMcp(m);
  }, 10000);

  usePolling(async () => {
    const u = (await jsonFetch("/api/apps/updates").catch(() => null)) as UpdatesPayload | null;
    if (u) setUpdates(u);
  }, 30_000);

  const views = buildViews(apps, appGroups).sort(compareViews);
  const running = views.filter((v) => v.group.running > 0).length;
  const stopped = views.filter((v) => v.group.running === 0).length;
  const updateCount = (updates?.results || []).filter((r) => r.state === "update_available").length;
  const mcpLoaded = health !== null || mcp !== null;
  const mcpUp = !!health?.ok && (mcp?.mcp?.reachable !== false || !!mcp?.mcp?.authRequired);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const apiUrl: string = typeof mcp?.mcp?.url === "string" ? mcp.mcp.url : "";
  const internal = !apiUrl || /:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(?::|\/|$)/.test(apiUrl);
  const mcpUrl = !internal ? apiUrl : origin ? `${origin}${href("/mcp")}` : "";
  const toolCount = (mcp?.categories || []).reduce((n: number, c: any) => n + (c.tools?.length || 0), 0);
  const dockerDown = appsMeta && appsMeta.ok === false;

  return (
    <div class="grid gap-5">
      <ErrorBanner error={error} />

      <SelfUpdate variant="banner" />

      <StorageAlerts />

      <HomeWidgets />

      <div class="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <a href={href("/gpu")} class="card-z hoverable home-teaser reveal" style={{ "--i": "2" } as any} aria-label={t("GPU page")}>
          {status ? <GpuHero status={status} apps={apps} samples={samples} compact /> : <GpuHeroSkeleton compact />}
        </a>

        <div class="grid gap-5">
          <a href={href("/apps")} class="card-z hoverable home-teaser reveal" style={{ "--i": "3" } as any} aria-label={t("Applications page")}>
            <div class="flex items-center justify-between gap-3">
              <div class="kicker">{t("Applications")}</div>
              <span class="link-arrow">
                {t("View all")} <span aria-hidden="true">→</span>
              </span>
            </div>
            {!appsMeta ? (
              <div class="home-app-stats mt-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} class="h-[72px] !rounded-[16px]" />
                ))}
              </div>
            ) : dockerDown ? (
              <div class="mt-4">
                <p class="text-lg font-semibold">{t("Docker unavailable")}</p>
                {appsMeta.error && <p class="muted text-sm mt-1">{appsMeta.error}</p>}
              </div>
            ) : (
              <div class="home-app-stats mt-4">
                <div class="stat">
                  <div class="kicker">{t("Running")}</div>
                  <div class="v">
                    <AnimatedNumber value={running} />
                    <span class="u">/ {views.length}</span>
                  </div>
                </div>
                <div class="stat">
                  <div class="kicker">{t("Stopped")}</div>
                  <div class="v">
                    <AnimatedNumber value={stopped} />
                  </div>
                </div>
                <div class="stat">
                  <div class="kicker">{t("Updates")}</div>
                  <div class="v">
                    {updates?.checkedAt ? (
                      <>
                        <AnimatedNumber value={updateCount} />
                        {updateCount > 0 && <span class="chip warn !py-0 !px-1.5 !text-[0.65rem] ml-1.5">{t("available")}</span>}
                      </>
                    ) : (
                      <span class="u">—</span>
                    )}
                  </div>
                </div>
                <div class="stat">
                  <div class="kicker">{t("Groups")}</div>
                  <div class="v">
                    <AnimatedNumber value={views.length} />
                    {apps.length !== views.length && <span class="u">· {t("{n} containers", { n: apps.length })}</span>}
                  </div>
                </div>
              </div>
            )}
          </a>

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
    </div>
  );
}
