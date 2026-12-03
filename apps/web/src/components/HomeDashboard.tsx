import { iconSources } from "../lib/appIcons";
import { t } from "../lib/i18n";
import { useState } from "preact/hooks";
import { href, jsonFetch } from "../lib/api";
import { useGpu } from "../lib/gpu";
import { usePolling } from "../lib/motion";
import GpuHero, { GpuHeroSkeleton } from "./GpuHero";
import StorageAlerts from "./StorageAlerts";
import { AnimatedNumber, AppIcon, CopyButton, Dot, ErrorBanner, Skeleton } from "./ui";

export default function HomeDashboard() {
  const { status, apps, appsMeta, samples, error } = useGpu();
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

  const running = apps.filter((a) => a.running);
  const mcpLoaded = health !== null || mcp !== null;
  const mcpUp = !!health?.ok && (mcp?.mcp?.reachable !== false || !!mcp?.mcp?.authRequired);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const apiUrl: string = typeof mcp?.mcp?.url === "string" ? mcp.mcp.url : "";
  const internal = !apiUrl || /:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(?::|\/|$)/.test(apiUrl);
  const mcpUrl = !internal ? apiUrl : origin ? `${origin}${href("/mcp")}` : "";
  const toolCount = (mcp?.categories || []).reduce((n: number, c: any) => n + (c.tools?.length || 0), 0);

  return (
    <div class="grid gap-5">
      <ErrorBanner error={error} />

      <StorageAlerts />

      <div class="reveal" style={{ "--i": "1" } as any}>
        {status ? <GpuHero status={status} apps={apps} samples={samples} compact /> : <GpuHeroSkeleton />}
      </div>

      <div class="grid gap-5 md:grid-cols-2">
        <section class="card-z reveal" style={{ "--i": "1" } as any}>
          <div class="flex items-center justify-between">
            <div class="kicker">{t("Applications")}</div>
            <a href={href("/apps")} class="link-arrow">
              {t("View all")} <span aria-hidden="true">→</span>
            </a>
          </div>
          {appsMeta ? (
            <>
              <div class="mt-3 flex items-baseline gap-2">
                <span class="text-4xl font-semibold">
                  <AnimatedNumber value={running.length} />
                </span>
                <span class="muted">{t("running of {n}", { n: apps.length })}</span>
              </div>
              <div class="mt-4 flex items-center gap-3">
                <div class="avatars">
                  {running.slice(0, 7).map((a) => (
                    <AppIcon key={a.id} title={a.title || a.name} sources={iconSources(a)} small />
                  ))}
                </div>
                {running.length > 7 && <span class="text-sm muted num">+{running.length - 7}</span>}
              </div>
              {appsMeta.ok === false && <p class="text-xs muted mt-3">{appsMeta.error || t("Docker unavailable")}</p>}
            </>
          ) : (
            <div class="mt-3 grid gap-3">
              <Skeleton class="h-10 w-40" />
              <Skeleton class="h-7 w-56" />
            </div>
          )}
        </section>

        <section class="card-z reveal" style={{ "--i": "2" } as any}>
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
                <span class="text-2xl font-semibold">{mcpUp ? t("Online") : t("Offline")}</span>
                {toolCount > 0 && <span class="muted text-sm">· {t("{n} tools", { n: toolCount })}</span>}
              </div>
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
