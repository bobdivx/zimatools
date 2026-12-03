import { useState } from "preact/hooks";
import { href, jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import ConnectClients from "./ConnectClients";
import { Chevron, Collapse, CopyButton, Disclosure, Dot, ErrorBanner, Skeleton } from "./ui";

type Tab = "grok" | "cursor";

function Category({ cat, index }: { cat: any; index: number }) {
  const [open, setOpen] = useState(false);
  const tools: any[] = cat.tools || [];
  return (
    <div class="card-z reveal !p-0 overflow-hidden" style={{ "--i": String(index) } as any}>
      <button type="button" class="disc-trigger !p-5" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span class="min-w-0">
          <span class="block font-semibold">{cat.title}</span>
          <span class="block text-sm muted mt-0.5">{cat.description}</span>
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
                <div class="text-sm mt-0.5">{tool.summary}</div>
                {tool.enabled === false && <div class="text-[11px] muted mt-0.5">non chargé dans le serveur</div>}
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
                <h2 class="text-xl font-semibold">{allOk ? "Serveur en ligne" : "Serveur indisponible"}</h2>
              </div>
              <div class="flex flex-wrap gap-2 text-xs">
                <span class={`chip ${restOk ? "ok" : "bad"}`}>REST {restOk ? "ok" : "down"}</span>
                <span class={`chip ${mcpOk ? "ok" : "bad"}`}>
                  MCP {authRequired ? "protégé" : mcpOk ? "ok" : "down"}
                </span>
                <span class="chip">v{data?.version || "—"}</span>
              </div>
            </div>
            <div class="url-pill mt-4">
              <code title={mcpUrl}>{mcpUrl || "…"}</code>
              <CopyButton text={mcpUrl} label="Copier l'URL" class="btn-primary" />
            </div>
            <p class="text-xs muted mt-3">
              Un GET sans session répond 401 : c'est le serveur qui exige un jeton, pas une panne.
            </p>
          </>
        )}
      </section>

      <section class="card-z reveal" style={{ "--i": "1" } as any}>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold">Connecter un client</h2>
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
            ZIMATOOLS_ADMIN_PASSWORD n'est pas défini : personne ne peut autoriser une application.
          </div>
        )}

        {tab === "grok" ? (
          <div class="mt-5 fade-in" key="grok">
            <ol class="stepper">
              <li>
                <span>Dans Grok : Connecteurs, puis nouveau connecteur personnalisé.</span>
              </li>
              <li>
                <span>
                  Colle l'URL <span class="font-mono text-xs break-all">{mcpUrl || "/mcp"}</span>. Laisse Client ID et
                  secret vides.
                </span>
              </li>
              <li>
                <span>Sur la page de consentement, saisis le mot de passe admin du NAS et autorise.</span>
              </li>
            </ol>
            <p class="text-sm muted mt-4">
              Le même mot de passe ouvre ce tableau de bord. Pour révoquer un accès :{" "}
              <a class="link" href={href("/oauth/apps")}>
                applications connectées
              </a>
              .
            </p>
          </div>
        ) : (
          <div class="mt-5 fade-in" key="cursor">
            <ol class="stepper">
              <li>
                <span>
                  Ouvre les réglages MCP de ton client (<span class="font-mono text-xs">mcp.json</span>).
                </span>
              </li>
              <li>
                <span>Ajoute le serveur HTTP ci-dessous, puis redémarre le client.</span>
              </li>
            </ol>
            <div class="flex items-center justify-between mt-5 mb-1.5">
              <span class="text-xs muted">mcp.json</span>
              <CopyButton text={httpConfig} label="Copier le JSON" class="btn-ghost btn-xs" />
            </div>
            <pre class="code-block">{httpConfig}</pre>
            <div class="mt-5 border-t border-white/[0.06] pt-4">
              <Disclosure title="Variante stdio" hint="sans NAS : process Node local">
                <div class="flex justify-end mb-1.5">
                  <CopyButton text={stdioConfig} label="Copier" class="btn-ghost btn-xs" />
                </div>
                <pre class="code-block">{stdioConfig}</pre>
              </Disclosure>
            </div>
          </div>
        )}
      </section>

      <ConnectClients mcpUrl={mcpUrl} publicBaseUrl={data?.oauth?.publicBaseUrl} />

      <div class="flex items-baseline justify-between mt-2 reveal" style={{ "--i": "2" } as any}>
        <h2 class="text-lg font-semibold">Outils disponibles</h2>
        {toolCount > 0 && <span class="text-sm muted num">{toolCount} outils</span>}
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
