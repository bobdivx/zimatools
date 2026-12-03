import { useState } from "preact/hooks";
import { jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import { Chevron, Collapse, CopyButton, Dot, relTime } from "./ui";

type WatchdogResult = {
  name: string;
  image: string;
  status: "updated" | "unchanged" | "skipped" | "error";
  message?: string;
  at: string;
};

type WatchdogStatus = {
  ok?: boolean;
  config: { enabled: boolean; intervalMinutes: number; excludeNames: string[] };
  lastCheckAt: string | null;
  lastRun: {
    startedAt: string;
    finishedAt: string;
    trigger: string;
    results: WatchdogResult[];
  } | null;
  running: boolean;
  webhookConfigured: boolean;
  webhookSecret: string;
  webhookSecretSource: "env" | "stored";
  webhookUrl: string;
  publicBaseUrl?: string | null;
};

const INTERVALS = [
  { value: 15, label: "15 min" },
  { value: 30, label: "30 min" },
  { value: 60, label: "1 h" },
  { value: 360, label: "6 h" },
  { value: 1440, label: "24 h" },
];

export type WatchdogMap = Record<string, WatchdogResult>;

interface Props {
  onResults?: (byName: WatchdogMap) => void;
}

export default function WatchdogPanel({ onResults }: Props) {
  const [wd, setWd] = useState<WatchdogStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [showSecret, setShowSecret] = useState(false);

  async function refresh() {
    try {
      setError(null);
      const data = (await jsonFetch("/api/apps/watchdog")) as WatchdogStatus;
      setWd(data);
      if (data.lastRun?.results && onResults) {
        const map: WatchdogMap = {};
        for (const r of data.lastRun.results) map[r.name] = r;
        onResults(map);
      }
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }

  usePolling(refresh, 12_000);

  async function patch(partial: {
    enabled?: boolean;
    intervalMinutes?: number;
    rotateSecret?: boolean;
  }) {
    setBusy(true);
    try {
      const data = (await jsonFetch("/api/apps/watchdog", {
        method: "PATCH",
        body: JSON.stringify(partial),
      })) as WatchdogStatus;
      setWd(data);
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runNow() {
    setBusy(true);
    try {
      const data = (await jsonFetch("/api/apps/watchdog/run", {
        method: "POST",
        body: "{}",
      })) as WatchdogStatus & { run?: WatchdogStatus["lastRun"] };
      setWd(data);
      if (data.lastRun?.results && onResults) {
        const map: WatchdogMap = {};
        for (const r of data.lastRun.results) map[r.name] = r;
        onResults(map);
      }
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const webhookUrl =
    wd?.webhookUrl && !wd.webhookUrl.startsWith("/")
      ? wd.webhookUrl
      : `${origin}/api/apps/webhook`;
  const secret = wd?.webhookSecret || "";
  const baseUrl = wd?.publicBaseUrl || origin;

  const curlSnippet = secret
    ? `curl -fsS -X POST "${webhookUrl}" \\
  -H "Authorization: Bearer ${secret}" \\
  -H "Content-Type: application/json" \\
  -d '{"image":"bobdivx/mon-app:latest"}'`
    : "";

  const ghaSnippet = [
    "# 1. Repo → Settings → Secrets and variables → Actions",
    `#    ZIMA_URL              = ${baseUrl}`,
    `#    IMAGE_WEBHOOK_SECRET  = ${secret}`,
    "",
    "# 2. Après docker push, appeler le webhook :",
    "- name: Notify ZimaTools",
    "  run: |",
    '    curl -fsS -X POST "${{ secrets.ZIMA_URL }}/api/apps/webhook" \\',
    '      -H "Authorization: Bearer ${{ secrets.IMAGE_WEBHOOK_SECRET }}" \\',
    '      -H "Content-Type: application/json" \\',
    "      -d '{\"image\":\"bobdivx/mon-app:latest\"}'",
  ].join("\n");

  const updated = wd?.lastRun?.results.filter((r) => r.status === "updated").length ?? 0;
  const errored = wd?.lastRun?.results.filter((r) => r.status === "error").length ?? 0;

  return (
    <section class="card-z">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2.5">
            <Dot tone={wd?.config.enabled ? "ok" : ""} pulse={!!wd?.config.enabled} />
            <h2 class="text-lg font-semibold">Mises à jour automatiques</h2>
          </div>
          <p class="text-sm muted mt-1">
            {!wd
              ? "Chargement…"
              : wd.config.enabled
                ? `Vérifie les images toutes les ${INTERVALS.find((i) => i.value === wd.config.intervalMinutes)?.label || `${wd.config.intervalMinutes} min`} · dernière vérification ${relTime(wd.lastCheckAt)}`
                : "Désactivé"}
            {updated ? ` · ${updated} mise${updated > 1 ? "s" : ""} à jour` : ""}
            {errored ? ` · ${errored} erreur${errored > 1 ? "s" : ""}` : ""}
          </p>
        </div>
        {wd && (
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              disabled={busy || wd.running}
              onClick={runNow}
            >
              {wd.running || busy ? <span class="loading loading-spinner loading-xs" /> : null}
              Vérifier
            </button>
            <input
              type="checkbox"
              class="toggle toggle-primary toggle-sm"
              aria-label="Activer les mises à jour automatiques"
              checked={wd.config.enabled}
              disabled={busy}
              onChange={(e) => patch({ enabled: (e.target as HTMLInputElement).checked })}
            />
          </div>
        )}
      </div>

      {error && <div class="banner mt-4">{error}</div>}

      {wd && (
        <div class="mt-4 border-t border-white/[0.06] pt-4">
          <button type="button" class="disc-trigger text-sm muted" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span>Fréquence, webhook et intégration CI</span>
            <Chevron open={open} />
          </button>
          <Collapse open={open}>
            <div class="grid gap-6 pt-5">
              <div class="grid gap-5 lg:grid-cols-2">
                <div class="grid gap-3 content-start">
                  <label class="flex items-center justify-between gap-3">
                    <span class="text-sm">Fréquence</span>
                    <select
                      class="select select-bordered select-sm w-32"
                      value={wd.config.intervalMinutes}
                      disabled={busy}
                      onChange={(e) => patch({ intervalMinutes: Number((e.target as HTMLSelectElement).value) })}
                    >
                      {INTERVALS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p class="text-xs muted leading-relaxed">
                    Le webhook force un pull immédiat (ex. fin de build GitHub Actions). Exclus :{" "}
                    {(wd.config.excludeNames || []).join(", ") || "zimatools-* / infra"}.
                  </p>
                </div>

                <div class="grid gap-3 min-w-0">
                  <div class="field">
                    <div class="flex items-center justify-between gap-2 mb-1">
                      <span class="text-xs muted">URL du webhook</span>
                      <CopyButton text={webhookUrl} class="btn-ghost btn-xs" />
                    </div>
                    <div class="font-mono text-xs break-all select-all">{webhookUrl}</div>
                  </div>
                  <div class="field">
                    <div class="flex items-center justify-between gap-2 mb-1">
                      <span class="text-xs muted">
                        Secret ({wd.webhookSecretSource === "env" ? "via .env" : "auto"})
                      </span>
                      <div class="flex items-center gap-1">
                        <button type="button" class="btn btn-ghost btn-xs" onClick={() => setShowSecret((v) => !v)}>
                          {showSecret ? "Masquer" : "Afficher"}
                        </button>
                        <CopyButton text={secret} class="btn-ghost btn-xs" />
                        {wd.webhookSecretSource !== "env" && (
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            disabled={busy}
                            onClick={() => {
                              if (confirm("Régénérer le secret ? Les workflows GHA devront être mis à jour.")) {
                                void patch({ rotateSecret: true });
                              }
                            }}
                          >
                            Régénérer
                          </button>
                        )}
                      </div>
                    </div>
                    <div class="font-mono text-xs break-all select-all">
                      {showSecret ? secret : "•".repeat(Math.min(32, secret.length || 24))}
                    </div>
                  </div>
                </div>
              </div>

              <div class="grid gap-4">
                <ol class="stepper text-sm">
                  <li>
                    <span>
                      Créer les secrets du repo <code>ZIMA_URL</code> = <span class="font-mono">{baseUrl}</span> et{" "}
                      <code>IMAGE_WEBHOOK_SECRET</code> = le secret ci-dessus.
                    </span>
                  </li>
                  <li>
                    <span>Après le <code>docker push</code>, appeler le webhook avec l'image publiée.</span>
                  </li>
                  <li>
                    <span>
                      Body JSON : <code>{'{"image":"owner/repo:tag"}'}</code> ou{" "}
                      <code>{'{"images":["a:tag","b:tag"]}'}</code> — omettre pour tout scanner.
                    </span>
                  </li>
                </ol>
                <div>
                  <div class="flex items-center justify-between mb-1.5">
                    <span class="text-xs muted">curl (valeurs réelles)</span>
                    <CopyButton text={curlSnippet} class="btn-ghost btn-xs" />
                  </div>
                  <pre class="code-block">{curlSnippet}</pre>
                </div>
                <div>
                  <div class="flex items-center justify-between mb-1.5">
                    <span class="text-xs muted">Snippet workflow YAML</span>
                    <CopyButton text={ghaSnippet} class="btn-ghost btn-xs" />
                  </div>
                  <pre class="code-block">{ghaSnippet}</pre>
                </div>
              </div>
            </div>
          </Collapse>
        </div>
      )}
    </section>
  );
}
