import { useEffect, useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { jsonFetch, sendJson } from "../lib/api";
import { Chevron, Collapse, relTime } from "./ui";

type Backup = { id: string; createdAt: string; containers: number; composeFiles: number; zimatoolsVersion: string; host: string; note?: string; path: string };
type PlanItem = {
  name: string;
  container: "exists" | "missing";
  protected: boolean;
  files: Array<{ original: string; status: "same" | "differs" | "missing_now"; diff?: string }>;
  spec: { status: "same" | "differs" | "missing_now"; diff?: string };
  actions: string[];
};

/** Docker configuration snapshots. The UI only previews restores (dry-run); applying one goes through the MCP tool / API with confirm=true. */
export default function ConfigBackupPanel() {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{ id: string; plan: PlanItem[] } | null>(null);

  async function load() {
    try {
      setBackups(((await jsonFetch("/api/config-backups")) as { backups: Backup[] }).backups);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }
  useEffect(() => void load(), []);

  async function backupNow() {
    setBusy(true);
    setError(null);
    try {
      await sendJson("/api/config-backups", "POST", {});
      await load();
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  async function dryRun(id: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await sendJson(`/api/config-backups/${encodeURIComponent(id)}/restore`, "POST", { dryRun: true });
      setPreview({ id, plan: r.plan as PlanItem[] });
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  const last = backups?.[0];
  const changed = preview?.plan.filter((p) => p.container === "missing" || p.spec.status !== "same" || p.files.some((f) => f.status !== "same")) ?? [];
  return (
    <section class="card-z">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <h2 class="font-semibold">{t("Configuration backups")}</h2>
          <p class="text-sm muted mt-0.5">
            {backups == null ? t("Loading…") : last ? t("{n} snapshots · last {when}", { n: backups.length, when: relTime(last.createdAt) }) : t("Compose files and container settings, to restore or move to another NAS.")}
          </p>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" disabled={busy} onClick={backupNow}>
          {busy && <span class="loading loading-spinner loading-xs" />}
          {t("Back up now")}
        </button>
      </div>
      {error && <div class="banner mt-3">{error}</div>}
      {!!backups?.length && (
        <div class="mt-4 border-t border-white/[0.06] pt-4">
          <button type="button" class="disc-trigger text-sm muted" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span>{t("Snapshots and restore preview")}</span>
            <Chevron open={open} />
          </button>
          <Collapse open={open}>
            <div class="pt-3">
              {backups.map((b) => (
                <div key={b.id} class="row text-sm">
                  <div class="min-w-0 flex-1">
                    <div class="font-medium num">{b.id}</div>
                    <div class="text-xs muted truncate">
                      {t("{c} containers · {f} compose files", { c: b.containers, f: b.composeFiles })}{b.note ? ` · ${b.note}` : ""}
                    </div>
                  </div>
                  <button type="button" class="btn btn-ghost btn-xs" disabled={busy} onClick={() => dryRun(b.id)}>
                    {t("Compare with now")}
                  </button>
                </div>
              ))}
              {preview && (
                <div class="mt-4 grid gap-2">
                  <div class="text-sm">
                    {changed.length
                      ? t("{n} apps differ from snapshot {id}:", { n: changed.length, id: preview.id })
                      : t("Nothing changed since snapshot {id}.", { id: preview.id })}
                  </div>
                  {changed.map((p) => (
                    <details key={p.name} class="field">
                      <summary class="cursor-pointer text-sm">
                        <span class="font-medium">{p.name}</span>{" "}
                        <span class="muted text-xs">
                          {p.container === "missing" ? t("container missing") : [p.spec.status !== "same" ? t("settings changed") : "", p.files.some((f) => f.status !== "same") ? t("compose changed") : ""].filter(Boolean).join(" · ")}
                          {p.protected ? ` · ${t("protected")}` : ""}
                        </span>
                      </summary>
                      {[p.spec.diff, ...p.files.map((f) => f.diff)].filter(Boolean).map((d, i) => (
                        <pre key={i} class="code-block mt-2 text-[0.7rem] max-h-64 overflow-auto">{d}</pre>
                      ))}
                    </details>
                  ))}
                  <p class="text-xs muted">
                    {t("Secrets are masked. To restore, use the docker_config.restore MCP tool (dry-run by default, confirm=true to apply).")}
                  </p>
                </div>
              )}
            </div>
          </Collapse>
        </div>
      )}
    </section>
  );
}
