import { useState } from "preact/hooks";
import { t } from "../lib/i18n";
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
  -d '{"image":"bobdivx/my-app:latest"}'`
    : "";

  const ghaSnippet = [
    "# 1. Repo → Settings → Secrets and variables → Actions",
    `#    ZIMA_URL              = ${baseUrl}`,
    `#    IMAGE_WEBHOOK_SECRET  = ${secret}`,
    "",
    "# 2. After docker push, call the webhook:",
    "- name: Notify ZimaTools",
    "  run: |",
    '    curl -fsS -X POST "${{ secrets.ZIMA_URL }}/api/apps/webhook" \\',
    '      -H "Authorization: Bearer ${{ secrets.IMAGE_WEBHOOK_SECRET }}" \\',
    '      -H "Content-Type: application/json" \\',
    "      -d '{\"image\":\"bobdivx/my-app:latest\"}'",
  ].join("\n");

  const updated = wd?.lastRun?.results.filter((r) => r.status === "updated").length ?? 0;
  const errored = wd?.lastRun?.results.filter((r) => r.status === "error").length ?? 0;

  return (
    <section class="card-z">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2.5">
            <Dot tone={wd?.config.enabled ? "ok" : ""} pulse={!!wd?.config.enabled} />
            <h2 class="text-lg font-semibold">{t("Automatic updates")}</h2>
          </div>
          <p class="text-sm muted mt-1">
            {!wd
              ? t("Loading…")
              : wd.config.enabled
                ? t("Checks images every {every} · last check {when}", { every: INTERVALS.find((i) => i.value === wd.config.intervalMinutes)?.label || `${wd.config.intervalMinutes} min`, when: relTime(wd.lastCheckAt) })
                : t("Disabled")}
            {updated ? ` · ${t(updated > 1 ? "{n} updates" : "{n} update", { n: updated })}` : ""}
            {errored ? ` · ${t(errored > 1 ? "{n} errors" : "{n} error", { n: errored })}` : ""}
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
              {t("Check now")}
            </button>
            <input
              type="checkbox"
              class="toggle toggle-primary toggle-sm"
              aria-label={t("Enable automatic updates")}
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
            <span>{t("Frequency, webhook and CI integration")}</span>
            <Chevron open={open} />
          </button>
          <Collapse open={open}>
            <div class="grid gap-6 pt-5">
              <div class="grid gap-5 lg:grid-cols-2">
                <div class="grid gap-3 content-start">
                  <label class="flex items-center justify-between gap-3">
                    <span class="text-sm">{t("Frequency")}</span>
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
                    {t("The webhook forces an immediate pull (e.g. at the end of a GitHub Actions build). Excluded:")}{" "}
                    {(wd.config.excludeNames || []).join(", ") || t("zimatools-* / infra")}.
                  </p>
                </div>

                <div class="grid gap-3 min-w-0">
                  <div class="field">
                    <div class="flex items-center justify-between gap-2 mb-1">
                      <span class="text-xs muted">{t("Webhook URL")}</span>
                      <CopyButton text={webhookUrl} class="btn-ghost btn-xs" />
                    </div>
                    <div class="font-mono text-xs break-all select-all">{webhookUrl}</div>
                  </div>
                  <div class="field">
                    <div class="flex items-center justify-between gap-2 mb-1">
                      <span class="text-xs muted">
                        {t("Secret")} ({wd.webhookSecretSource === "env" ? t("from .env") : t("auto")})
                      </span>
                      <div class="flex items-center gap-1">
                        <button type="button" class="btn btn-ghost btn-xs" onClick={() => setShowSecret((v) => !v)}>
                          {showSecret ? t("Hide") : t("Show")}
                        </button>
                        <CopyButton text={secret} class="btn-ghost btn-xs" />
                        {wd.webhookSecretSource !== "env" && (
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            disabled={busy}
                            onClick={() => {
                              if (confirm(t("Regenerate the secret? GitHub Actions workflows will need to be updated."))) {
                                void patch({ rotateSecret: true });
                              }
                            }}
                          >
                            {t("Regenerate")}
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
                      {t("Create the repo secrets")} <code>ZIMA_URL</code> = <span class="font-mono">{baseUrl}</span> {t("and")}{" "}
                      <code>IMAGE_WEBHOOK_SECRET</code> = {t("the secret above.")}
                    </span>
                  </li>
                  <li>
                    <span>{t("After")} <code>docker push</code>, {t("call the webhook with the published image.")}</span>
                  </li>
                  <li>
                    <span>
                      {t("JSON body:")} <code>{'{"image":"owner/repo:tag"}'}</code> ou{" "}
                      <code>{'{"images":["a:tag","b:tag"]}'}</code> — {t("omit to scan everything.")}
                    </span>
                  </li>
                </ol>
                <div>
                  <div class="flex items-center justify-between mb-1.5">
                    <span class="text-xs muted">{t("curl (actual values)")}</span>
                    <CopyButton text={curlSnippet} class="btn-ghost btn-xs" />
                  </div>
                  <pre class="code-block">{curlSnippet}</pre>
                </div>
                <div>
                  <div class="flex items-center justify-between mb-1.5">
                    <span class="text-xs muted">{t("Workflow YAML snippet")}</span>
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
