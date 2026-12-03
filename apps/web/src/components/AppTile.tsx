import { t } from "../lib/i18n";
import { useState } from "preact/hooks";
import { iconSources } from "../lib/appIcons";
import { AppIcon, Collapse } from "./ui";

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
}

export type UpdateHint = "updated" | "error";

interface Props {
  app: AppInfo;
  /** détient actuellement le bail GPU */
  holder?: boolean;
  updateHint?: UpdateHint;
  /** animation d'entrée : rang dans la grille */
  index?: number;
}

function shortPort(ports: string) {
  const m = ports?.match(/(\d{2,5})->/) || ports?.match(/(\d{2,5})/);
  return m ? `:${m[1]}` : "";
}

/** Tuile d'app : titre + état ; les détails (image, ports, statut) s'ouvrent au clic. */
export default function AppTile({ app, holder, updateHint, index = 0 }: Props) {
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
        <AppIcon title={app.title || app.name} sources={iconSources(app)} />
        <div class="min-w-0 flex-1">
          <div class="app-title font-semibold leading-tight">{app.title || app.name}</div>
          <div class="app-meta text-xs muted mt-1">
            <span class={`dot ${app.running ? "ok" : ""}`} />
            <span class="num">{sub}</span>
            {app.gpu && <span class="chip accent !py-0 !px-1.5 !text-[0.65rem]">GPU</span>}
            {holder && <span class="chip warn !py-0 !px-1.5 !text-[0.65rem]">{t("using")}</span>}
            {updateHint === "updated" && <span class="chip ok !py-0 !px-1.5 !text-[0.65rem]">{t("updated")}</span>}
            {updateHint === "error" && <span class="chip bad !py-0 !px-1.5 !text-[0.65rem]">{t("error")}</span>}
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
        </dl>
      </Collapse>
    </div>
  );
}
