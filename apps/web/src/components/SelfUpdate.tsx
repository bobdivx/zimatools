import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n";
import {
  ACTIVE_STATES,
  FINAL_STATES,
  loadSelfUpdate,
  readHealth,
  startSelfUpdate,
  updateOffered,
  useSelfUpdate,
  type SelfUpdateCheck,
} from "../lib/selfUpdate";

type Phase =
  | { kind: "idle" }
  | { kind: "confirm" }
  | { kind: "starting" }
  | { kind: "restarting"; from: string; to: string; since: number; sawDown: boolean }
  | { kind: "success"; to: string }
  | { kind: "rolled_back"; from: string; to: string; message?: string }
  | { kind: "failed"; message: string }
  | { kind: "timeout"; to: string };

const POLL_MS = 3000;
const TIMEOUT_MS = 10 * 60 * 1000;
/** Revenu sur l'ancienne version après ce délai : le job a fait un rollback. */
const ROLLBACK_GUESS_MS = 150_000;

/** Petit point dans la nav quand une nouvelle version est disponible. */
export function SelfUpdateDot() {
  const c = useSelfUpdate();
  if (!updateOffered(c)) return null;
  return <span class="su-dot" title={t("ZimaTools v{v} available", { v: c!.latest!.version })} aria-label={t("Update available")} />;
}

function UpdateFlow({ c, variant }: { c: SelfUpdateCheck; variant: "banner" | "card" }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const installed = c.installed.version || "?";
  const latest = c.latest?.version || "";
  const offered = updateOffered(c);

  // Un job lancé ailleurs (MCP, autre onglet) : on suit sa progression.
  useEffect(() => {
    const s = c.lastUpdate;
    if (phase.kind === "idle" && s && ACTIVE_STATES.includes(s.state) && !s.stale) {
      setPhase({ kind: "restarting", from: s.from || installed, to: s.to || latest, since: Date.now(), sawDown: false });
    }
  }, [c.lastUpdate?.state]);

  useEffect(() => {
    if (phase.kind !== "restarting") return;
    let stop = false;
    const tick = async () => {
      const p = phaseRef.current;
      if (stop || p.kind !== "restarting") return;
      const h = await readHealth();
      if (!h?.ok) {
        if (!p.sawDown) setPhase({ ...p, sawDown: true });
      } else {
        const s = (await loadSelfUpdate())?.lastUpdate;
        if (s && s.to === p.to && FINAL_STATES.includes(s.state)) {
          if (s.state === "success") setPhase({ kind: "success", to: p.to });
          else if (s.state === "rolled_back") setPhase({ kind: "rolled_back", from: p.from, to: p.to, message: s.message });
          else setPhase({ kind: "failed", message: s.message || s.state });
          return;
        }
        if (h.version === p.to) {
          setPhase({ kind: "success", to: p.to });
          return;
        }
        if (h.version === p.from && p.sawDown && Date.now() - p.since > ROLLBACK_GUESS_MS) {
          setPhase({ kind: "rolled_back", from: p.from, to: p.to });
          return;
        }
      }
      if (Date.now() - p.since > TIMEOUT_MS) setPhase({ kind: "timeout", to: p.to });
    };
    const id = setInterval(() => void tick(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [phase.kind]);

  // Succès : on recharge pour charger la nouvelle interface.
  useEffect(() => {
    if (phase.kind !== "success") return;
    const id = setTimeout(() => location.reload(), 4000);
    return () => clearTimeout(id);
  }, [phase.kind]);

  async function confirmUpdate() {
    setPhase({ kind: "starting" });
    try {
      const r = await startSelfUpdate(latest);
      setPhase({ kind: "restarting", from: r.from || installed, to: r.to || latest, since: Date.now(), sawDown: false });
    } catch (e: any) {
      setPhase({ kind: "failed", message: e?.message || String(e) });
    }
  }

  const busy = phase.kind === "starting" || phase.kind === "restarting";

  let status: preact.ComponentChildren = null;
  if (phase.kind === "starting") status = <StatusLine tone="info" spin text={t("Downloading and verifying the release (SHA-256)…")} />;
  if (phase.kind === "restarting")
    status = (
      <StatusLine
        tone="info"
        spin
        text={phase.sawDown ? t("ZimaTools is restarting on v{v}… this page reconnects by itself.", { v: phase.to }) : t("Installing v{v}… the service will restart (about 1 min).", { v: phase.to })}
      />
    );
  if (phase.kind === "success") status = <StatusLine tone="ok" text={t("ZimaTools v{v} is installed. Reloading the page…", { v: phase.to })} />;
  if (phase.kind === "rolled_back")
    status = (
      <StatusLine
        tone="warn"
        text={t("v{to} did not start correctly: ZimaTools rolled back to v{from} automatically.", { to: phase.to, from: phase.from }) + (phase.message ? ` (${phase.message})` : "")}
      />
    );
  if (phase.kind === "failed") status = <StatusLine tone="bad" text={t("Update failed: {e}", { e: phase.message })} />;
  if (phase.kind === "timeout") status = <StatusLine tone="warn" text={t("No answer from ZimaTools yet. Reload this page in a minute.")} />;

  if (variant === "banner" && !offered && phase.kind === "idle") return null;

  const button = offered && !busy && phase.kind !== "success" && (
    <button type="button" class="btn btn-sm btn-primary" onClick={() => setPhase({ kind: "confirm" })}>
      {t("Update ZimaTools")}
    </button>
  );

  return (
    <>
      {variant === "banner" ? (
        <section class="card-z su-banner reveal" style={{ "--i": "1" } as any} id="zimatools-update">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="font-semibold">{offered ? t("ZimaTools v{v} available", { v: latest }) : t("ZimaTools update")}</div>
              <div class="text-sm muted mt-0.5">
                {t("Installed: v{v}", { v: installed })}
                {c.latest?.url && (
                  <>
                    {" · "}
                    <a class="link" href={c.latest.url} target="_blank" rel="noopener">
                      {t("Release notes")}
                    </a>
                  </>
                )}
              </div>
            </div>
            {button}
          </div>
          {status && <div class="mt-3">{status}</div>}
        </section>
      ) : (
        <section class="card-z reveal" style={{ "--i": "1" } as any} id="zimatools-update">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <h2 class="text-lg font-semibold">{t("ZimaTools version")}</h2>
              <div class="flex flex-wrap items-center gap-2 mt-1 text-sm">
                <span class="chip">v{installed}</span>
                {offered ? (
                  <span class="chip accent">{t("v{v} available", { v: latest })}</span>
                ) : c.updateAvailable === false ? (
                  <span class="chip ok">{t("Up to date")}</span>
                ) : null}
                {c.latest?.url && (
                  <a class="link text-xs" href={c.latest.url} target="_blank" rel="noopener">
                    {t("Release notes")}
                  </a>
                )}
              </div>
            </div>
            <div class="flex items-center gap-2">
              {button}
              {!busy && (
                <button type="button" class="btn btn-sm btn-ghost" onClick={() => void loadSelfUpdate(true)}>
                  {t("Check now")}
                </button>
              )}
            </div>
          </div>
          {!c.selfUpdate.applicable && (
            <p class="text-xs muted mt-3">
              {c.runtime === "zimaos-module"
                ? t("Updating from the UI is disabled: {r}", { r: c.selfUpdate.reason || "" })
                : t("Updating from the UI only works in the native ZimaOS module. With Docker, pull the new image instead.")}
            </p>
          )}
          {c.error && <p class="text-xs muted mt-3">{c.error}</p>}
          {status && <div class="mt-3">{status}</div>}
        </section>
      )}

      {phase.kind === "confirm" && (
        <dialog class="modal modal-open" open onClose={() => setPhase({ kind: "idle" })}>
          <div class="modal-box">
            <h3 class="text-lg font-semibold">{t("Update ZimaTools to v{v}?", { v: latest })}</h3>
            <ul class="text-sm mt-3 grid gap-1.5 list-disc pl-5">
              <li>{t("The release is downloaded from GitHub and its SHA-256 is checked before anything is installed.")}</li>
              <li>{t("ZimaTools restarts: the dashboard and the MCP server are unavailable for about a minute. Your apps and the NAS keep running.")}</li>
              <li>{t("The current version (v{v}) is backed up; if the new one does not start, it is restored automatically.", { v: installed })}</li>
            </ul>
            <div class="modal-action">
              <button type="button" class="btn btn-sm btn-ghost" onClick={() => setPhase({ kind: "idle" })}>
                {t("Cancel")}
              </button>
              <button type="button" class="btn btn-sm btn-primary" onClick={() => void confirmUpdate()}>
                {t("Update now")}
              </button>
            </div>
          </div>
          <div class="modal-backdrop" onClick={() => setPhase({ kind: "idle" })} />
        </dialog>
      )}
    </>
  );
}

function StatusLine({ tone, text, spin = false }: { tone: "info" | "ok" | "warn" | "bad"; text: string; spin?: boolean }) {
  const cls = { info: "alert-info", ok: "alert-success", warn: "alert-warning", bad: "alert-error" }[tone];
  return (
    <div role="status" aria-live="polite" class={`alert ${cls} alert-soft text-sm py-2`}>
      {spin && <span class="loading loading-spinner loading-sm" />}
      <span>{text}</span>
    </div>
  );
}

/** Bandeau (accueil) ou carte (page MCP) de mise à jour du module. Rien sans session admin. */
export default function SelfUpdate({ variant = "card" }: { variant?: "banner" | "card" }) {
  const c = useSelfUpdate();
  if (!c) return null;
  return <UpdateFlow c={c} variant={variant} />;
}
