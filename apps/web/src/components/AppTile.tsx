import { t } from "../lib/i18n";
import { useState } from "preact/hooks";
import { iconSources } from "../lib/appIcons";
import { AppIcon, Collapse } from "./ui";
import type { AppUpdateInfo, UpdateJob } from "../lib/appUpdates";

export interface AppInfo {
  id: string;
  name: string;
  title: string;
  image: string;
  state: string;
  running: boolean;
  status: string;
  ports: string;
  icon?: string | null;
  runtime?: string | null;
  gpu?: boolean;
  gpuClient?: string;
  gpuPriority?: number;
  /** groupe auquel le serveur rattache ce conteneur (additif, absent sur un ancien serveur) */
  group?: { id: string; name: string; section: string; label: string; main: boolean } | null;
}

export type UpdateHint = "updated" | "error";

interface Props {
  app: AppInfo;
  /** détient actuellement le bail GPU */
  holder?: boolean;
  updateHint?: UpdateHint;
  /** animation d'entrée : rang dans la grille */
  index?: number;
  /** registry check result (digest comparison) */
  update?: AppUpdateInfo;
  /** last update job for this app */
  job?: UpdateJob;
  onUpdate?: (app: AppInfo) => void;
  /** sous-app d'un groupe : nom affiché (ex. nom d'app DevForge) et origine du rattachement */
  label?: string;
  via?: "label" | "inferred" | "override" | "auto";
}

function shortPort(ports: string) {
  const m = ports?.match(/(\d{2,5})->/) || ports?.match(/(\d{2,5})/);
  return m ? `:${m[1]}` : "";
}

/** Tuile d'app : titre + état ; les détails (image, ports, statut) s'ouvrent au clic. */
export default function AppTile({ app, holder, updateHint, index = 0, update, job, onUpdate, label, via }: Props) {
  const shown = label || app.title || app.name;
  const running = job?.status === "running";
  const available = update?.state === "update_available";
  const [open, setOpen] = useState(false);
  const sub = app.running ? shortPort(app.ports) || t("running") : t("stopped");
  return (
    <div
      role="button"
      tabIndex={0}
      class={`app-card pop-in ${holder ? "holder" : ""} ${app.running ? "" : "off"}`}
      style={{ "--i": String(Math.min(index, 14)) } as any}
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setOpen((v) => !v);
        }
      }}
    >
      <div class="flex items-center gap-3">
        <AppIcon title={shown} sources={iconSources(app)} />
        <div class="min-w-0 flex-1">
          <div class="app-title font-semibold leading-tight">{shown}</div>
          <div class="app-meta text-xs muted mt-1">
            <span class={`dot ${app.running ? "ok" : ""}`} />
            <span class="num">{sub}</span>
            {app.gpu && <span class="chip accent !py-0 !px-1.5 !text-[0.65rem]">GPU</span>}
            {holder && <span class="chip warn !py-0 !px-1.5 !text-[0.65rem]">{t("using")}</span>}
            {updateHint === "updated" && <span class="chip ok !py-0 !px-1.5 !text-[0.65rem]">{t("updated")}</span>}
            {updateHint === "error" && <span class="chip bad !py-0 !px-1.5 !text-[0.65rem]">{t("error")}</span>}
            {running ? (
              <span class="chip accent !py-0 !px-1.5 !text-[0.65rem]">{t("updating…")}</span>
            ) : job?.status === "rolled_back" || job?.status === "rollback_failed" || job?.status === "failed" ? (
              <span class="chip bad !py-0 !px-1.5 !text-[0.65rem]" title={job.error}>{t(job.status === "rolled_back" ? "rolled back" : "update failed")}</span>
            ) : available ? (
              <span class={`chip ${update!.protected ? "" : "warn"} !py-0 !px-1.5 !text-[0.65rem]`} title={update!.protected ? t("Protected: not updated by ZimaTools") : undefined}>
                {update!.protected ? t("update · protected") : t("update")}
              </span>
            ) : null}
          </div>
        </div>
        <svg class="app-chev" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </div>
      <Collapse open={open}>
        <dl class="kv">
          <dt>{t("Image")}</dt>
          <dd>{app.image || "—"}</dd>
          {app.ports && (
            <>
              <dt>{t("Ports")}</dt>
              <dd>{app.ports}</dd>
            </>
          )}
          <dt>{t("Status")}</dt>
          <dd>{app.status || app.state}</dd>
          <dt>{t("Name")}</dt>
          <dd>{app.name}</dd>
          {via && via !== "auto" && (
            <>
              <dt>{t("Grouping")}</dt>
              <dd>{t(via === "inferred" ? "inferred from the name and the devforge network (no label)" : via === "override" ? "set manually" : "from the container labels")}</dd>
            </>
          )}
          {update && (
            <>
              <dt>{t("Update")}</dt>
              <dd>
                {t(
                  {
                    update_available: update.pulledNotApplied ? "newer image pulled, not applied" : "newer image on the registry",
                    up_to_date: "up to date",
                    untracked: "not tracked (local build)",
                    pinned: "pinned by digest",
                    error: "check failed",
                  }[update.state],
                )}
                {update.message && update.state === "error" ? ` — ${update.message}` : ""}
              </dd>
            </>
          )}
          {job && job.status !== "running" && (job.error || job.status === "succeeded") && (
            <>
              <dt>{t("Last")}</dt>
              <dd>{job.error || t("updated")}</dd>
            </>
          )}
        </dl>
        {available && !update!.protected && onUpdate && (
          <button
            type="button"
            class="btn btn-primary btn-sm mt-3 w-full"
            disabled={running}
            onClick={(e) => {
              e.stopPropagation();
              onUpdate(app);
            }}
          >
            {running && <span class="loading loading-spinner loading-xs" />}
            {t("Update now")}
          </button>
        )}
      </Collapse>
    </div>
  );
}
