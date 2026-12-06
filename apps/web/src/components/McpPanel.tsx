import { useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { href, jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import ConnectClients from "./ConnectClients";
import SelfUpdate from "./SelfUpdate";
import { Chevron, Collapse, CopyButton, Disclosure, Dot, ErrorBanner, Skeleton } from "./ui";

type Tab = "grok" | "cursor";

function Category({ cat, index }: { cat: any; index: number }) {
  const [open, setOpen] = useState(false);
  const tools: any[] = cat.tools || [];
  return (
    <div class="card-z reveal !p-0 overflow-hidden" style={{ "--i": String(index) } as any}>
      <button type="button" class="disc-trigger !p-5" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span class="min-w-0">
          <span class="block font-semibold">{t(cat.title)}</span>
          <span class="block text-sm muted mt-0.5">{t(cat.description)}</span>
        </span>
        <span class="flex items-center gap-2 shrink-0">
          <span class="chip num">{tools.length}</span>
          <Chevron open={open} />
        </span>
      </button>
      <Collapse open={open}>
        <div class="px-5 pb-5">
          {tools.map((tool) => (
            <div class="row !items-start" key={tool.name} style={{ opacity: tool.enabled === false ? 0.5 : 1 }}>
              <div class="min-w-0">
                <div class="font-mono text-xs text-secondary">{tool.name}</div>
                <div class="text-sm mt-0.5">{t(tool.summary)}</div>
                {tool.enabled === false && <div class="text-[11px] muted mt-0.5">{t("not loaded in the server")}</div>}
              </div>
            </div>
          ))}
        </div>
      </Collapse>
    </div>
  );
}

export default function McpPanel() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("grok");

  usePolling(async () => {
    try {
      const d = await jsonFetch("/api/mcp");
      setError(null);
      setData(d);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }, 5000);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const apiUrl = typeof data?.mcp?.url === "string" ? data.mcp.url : "";
  const apiIsInternal = !apiUrl || /:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(?::|\/|$)/.test(apiUrl);
  const mcpUrl = !apiIsInternal ? apiUrl : origin ? `${origin}${href("/mcp")}` : "";
  const httpConfig = JSON.stringify({ mcpServers: { zimatools: { url: mcpUrl } } }, null, 2);
  const stdioConfig = JSON.stringify(
    {
      mcpServers: {
        zimatools: {
          command: "node",
          args: ["<path>/apps/mcp/dist/index.js", "--stdio"],
          env: { ZIMAOS_API_BASE: origin || "http://<nas>", ZIMAOS_API_TOKEN: "..." },
        },
      },
    },
    null,
    2,
  );

  const pending = !data && !error;
  const restOk = data?.rest?.reachable !== false && !!data?.ok && !error;
  const authRequired = Boolean(data?.mcp?.authRequired) || data?.mcp?.status === 401;
  const mcpOk = Boolean(data?.mcp?.reachable) || authRequired;
  const allOk = restOk && mcpOk;
  const categories: any[] = data?.categories || [];
  const toolCount = categories.reduce((n, c) => n + (c.tools?.length || 0), 0);
  const adminConfigured = data?.oauth?.adminConfigured !== false;

  return (
    <div class="grid gap-5">
      <ErrorBanner error={error} />

      <section class="card-z reveal" style={{ "--i": "0" } as any}>
        {pending ? (
          <div class="grid gap-4">
            <Skeleton class="h-8 w-48" />
            <Skeleton class="h-12 w-full" />
          </div>
        ) : (
          <>
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex items-center gap-3">
                <Dot tone={allOk ? "ok" : "bad"} pulse={allOk} />
                <h2 class="text-xl font-semibold">{allOk ? t("Server online") : t("Server unavailable")}</h2>
              </div>
              <div class="flex flex-wrap gap-2 text-xs">
                <span class={`chip ${restOk ? "ok" : "bad"}`}>REST {restOk ? t("ok") : t("down")}</span>
                <span class={`chip ${mcpOk ? "ok" : "bad"}`}>
                  MCP {authRequired ? t("protected") : mcpOk ? t("ok") : t("down")}
                </span>
                <span class="chip">v{data?.version || "—"}</span>
              </div>
            </div>
            <div class="url-pill mt-4">
              <code title={mcpUrl}>{mcpUrl || "…"}</code>
              <CopyButton text={mcpUrl} label={t("Copy URL")} class="btn-primary" />
            </div>
            <p class="text-xs muted mt-3">
              {t("A GET without a session returns 401: the server requires a token, it is not an outage.")}
            </p>
          </>
        )}
      </section>

      <SelfUpdate />

      <section class="card-z reveal" style={{ "--i": "1" } as any}>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold">{t("Connect a client")}</h2>
          <div class="segmented" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "grok"} onClick={() => setTab("grok")}>
              Grok
            </button>
            <button type="button" role="tab" aria-selected={tab === "cursor"} onClick={() => setTab("cursor")}>
              Cursor
            </button>
          </div>
        </div>

        {!adminConfigured && data && (
          <div class="banner mt-4">
            {t("ZIMATOOLS_ADMIN_PASSWORD is not set: nobody can authorize an application.")}
          </div>
        )}

        {tab === "grok" ? (
          <div class="mt-5 fade-in" key="grok">
            <ol class="stepper">
              <li>
                <span>{t("In Grok: Connectors, then new custom connector.")}</span>
              </li>
              <li>
                <span>
                  {t("Paste the URL")} <span class="font-mono text-xs break-all">{mcpUrl || "/mcp"}</span>. {t("Leave Client ID and secret empty.")}
                </span>
              </li>
              <li>
                <span>{t("On the consent page, enter the NAS admin password and authorize.")}</span>
              </li>
            </ol>
            <p class="text-sm muted mt-4">
              {t("The same password opens this dashboard. To revoke access:")}{" "}
              <a class="link" href={href("/oauth/apps")}>
                {t("connected applications")}
              </a>
              .
            </p>
          </div>
        ) : (
          <div class="mt-5 fade-in" key="cursor">
            <ol class="stepper">
              <li>
                <span>
                  {t("Open your client's MCP settings")} (<span class="font-mono text-xs">mcp.json</span>).
                </span>
              </li>
              <li>
                <span>{t("Add the HTTP server below, then restart the client.")}</span>
              </li>
            </ol>
            <div class="flex items-center justify-between mt-5 mb-1.5">
              <span class="text-xs muted">mcp.json</span>
              <CopyButton text={httpConfig} label={t("Copy JSON")} class="btn-ghost btn-xs" />
            </div>
            <pre class="code-block">{httpConfig}</pre>
            <div class="mt-5 border-t border-white/[0.06] pt-4">
              <Disclosure title={t("stdio variant")} hint={t("without a NAS: local Node process")}>
                <div class="flex justify-end mb-1.5">
                  <CopyButton text={stdioConfig} label={t("Copy")} class="btn-ghost btn-xs" />
                </div>
                <pre class="code-block">{stdioConfig}</pre>
              </Disclosure>
            </div>
          </div>
        )}
      </section>

      <ConnectClients mcpUrl={mcpUrl} publicBaseUrl={data?.oauth?.publicBaseUrl} />

      <div class="flex items-baseline justify-between mt-2 reveal" style={{ "--i": "2" } as any}>
        <h2 class="text-lg font-semibold">{t("Available tools")}</h2>
        {toolCount > 0 && <span class="text-sm muted num">{t("{n} tools", { n: toolCount })}</span>}
      </div>
      {pending ? (
        <Skeleton class="h-[76px] !rounded-[22px]" />
      ) : (
        <div class="grid gap-3">
          {categories.map((cat, i) => (
            <Category key={cat.id} cat={cat} index={i + 3} />
          ))}
        </div>
      )}
    </div>
  );
}
