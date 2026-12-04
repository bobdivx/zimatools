import { t } from "../lib/i18n";
import { useEffect, useState } from "preact/hooks";
import { iconSources } from "../lib/appIcons";
import { jsonFetch, sendJson } from "../lib/api";
import { SECTION_ORDER, type AppGroupInfo, type GroupRow, type GroupSection, type GroupView } from "../lib/groups";
import { AppIcon } from "./ui";

const SECTION_LABEL: Record<GroupSection, string> = {
  services: "Services",
  deployed: "Deployed apps",
  databases: "Databases",
  runners: "CI runners",
};

const SOURCE_LABEL: Record<AppGroupInfo["source"], string> = {
  devforge: "Grouped by DevForge labels",
  coolify: "Grouped by Coolify labels",
  compose: "Grouped by Compose project",
  zimaos: "Grouped by ZimaOS app",
  prefix: "Grouped by name prefix",
  single: "Single container",
  override: "Grouped manually",
};

interface TileProps {
  view: GroupView;
  open: boolean;
  index?: number;
  /** nombre de sous-apps avec une mise à jour disponible, dont celles protégées */
  updates: number;
  updatesProtected: number;
  holder?: boolean;
  onToggle: () => void;
}

/** Tuile d'un groupe de plusieurs conteneurs : icône de l'app principale, pastille du nombre, état agrégé. */
export function GroupTile({ view, open, index = 0, updates, updatesProtected, holder, onToggle }: TileProps) {
  const g = view.group;
  const tone = g.status === "ok" ? "ok" : g.status === "partial" ? "warn" : "";
  return (
    <div
      role="button"
      tabIndex={0}
      id={`g-${g.id}`}
      class={`app-card group-card pop-in ${holder ? "holder" : ""} ${g.status === "stopped" ? "off" : ""}`}
      style={{ "--i": String(Math.min(index, 14)) } as any}
      aria-expanded={open}
      aria-label={`${g.name} — ${t("{n} containers", { n: g.total })}`}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      <div class="flex items-center gap-3">
        <div class="group-icon">
          <AppIcon title={g.name} sources={iconSources(view.main)} />
          <span class="group-count num" title={t("{n} containers", { n: g.total })}>{g.total}</span>
        </div>
        <div class="min-w-0 flex-1">
          <div class="app-title font-semibold leading-tight">{g.name}</div>
          <div class="app-meta text-xs muted mt-1">
            <span class={`dot ${tone}`} />
            <span class="num">{t("{r}/{n} running", { r: g.running, n: g.total })}</span>
            {updates > 0 && (
              <span class={`chip ${updatesProtected === updates ? "" : "warn"} !py-0 !px-1.5 !text-[0.65rem]`} title={updatesProtected === updates ? t("Protected: not updated by ZimaTools") : undefined}>
                {updatesProtected === updates ? (updates > 1 ? t("{n} updates · protected", { n: updates }) : t("update · protected")) : updates > 1 ? t("{n} updates", { n: updates }) : t("update")}
              </span>
            )}
          </div>
        </div>
        <svg class="app-chev" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </div>
    </div>
  );
}

interface DetailProps {
  view: GroupView;
  /** sous-apps à afficher (filtre actif / recherche) */
  rows: GroupRow[];
  filteredBySearch: boolean;
  renderTile: (row: GroupRow, i: number) => any;
  allViews: GroupView[];
  onClose: () => void;
  onChanged: () => void;
}

type Overrides = { groups?: Record<string, { name?: string; hidden?: boolean }>; containers?: Record<string, { group?: string | null; hidden?: boolean }> };

/** Détail d'un groupe : sous-apps rangées par section (DevForge → Apps déployées…), éditeur de surcharges. */
export function GroupDetail({ view, rows, filteredBySearch, renderTile, allViews, onClose, onChanged }: DetailProps) {
  const g = view.group;
  const [editing, setEditing] = useState(false);
  const sections = SECTION_ORDER.map((s) => ({ id: s, rows: rows.filter((r) => r.member.section === s) })).filter((s) => s.rows.length);
  const single = sections.length === 1 && sections[0].id === "services";
  return (
    <section class="group-detail card-z" aria-label={g.name}>
      <div class="flex items-start gap-3">
        <AppIcon title={g.name} sources={iconSources(view.main)} small />
        <div class="min-w-0 flex-1">
          <h3 class="font-semibold leading-tight">{g.name}</h3>
          <p class="text-xs muted mt-0.5">
            {t(SOURCE_LABEL[g.source])} · {t("{r}/{n} running", { r: g.running, n: g.total })}
            {filteredBySearch ? ` · ${t("{n} shown", { n: rows.length })}` : ""}
          </p>
        </div>
        <button type="button" class="btn btn-xs btn-ghost" aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
          {editing ? t("Done") : t("Edit")}
        </button>
        <button type="button" class="btn btn-xs btn-ghost" onClick={onClose} aria-label={t("Close")}>
          ✕
        </button>
      </div>

      {editing ? (
        <GroupEditor view={view} allViews={allViews} onChanged={onChanged} />
      ) : (
        <div class="grid gap-5 mt-4">
          {sections.map((sec) => (
            <div key={sec.id} class="grid gap-2">
              {!single && (
                <h4 class="kicker group-sec">
                  {g.name} <span aria-hidden="true">→</span> {t(SECTION_LABEL[sec.id])} <span class="num opacity-60 ml-1">{sec.rows.length}</span>
                </h4>
              )}
              <div class="app-grid">{sec.rows.map((r, i) => renderTile(r, i))}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Éditeur simple : renommer le groupe, déplacer / séparer / masquer chaque conteneur. */
function GroupEditor({ view, allViews, onChanged }: { view: GroupView; allViews: GroupView[]; onChanged: () => void }) {
  const g = view.group;
  const [ov, setOv] = useState<Overrides | null>(null);
  const [name, setName] = useState(g.name);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    jsonFetch("/api/apps/groups")
      .then((r) => setOv(r.overrides || {}))
      .catch((e) => setErr(e.message || String(e)));
  }, []);

  async function save(next: Overrides) {
    setBusy(true);
    setErr(null);
    try {
      const r = await sendJson("/api/apps/groups/overrides", "PUT", next);
      setOv(r.overrides || next);
      onChanged();
    } catch (e: any) {
      setErr(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }
  const targets = allViews.filter((v) => v.rows.length > 1 && v.group.id !== g.id);

  function setContainer(container: string, patch: { group?: string | null; hidden?: boolean } | null) {
    if (!ov) return;
    const containers = { ...(ov.containers || {}) };
    if (patch === null) delete containers[container];
    else containers[container] = { ...containers[container], ...patch };
    void save({ ...ov, containers });
  }

  function rename() {
    if (!ov) return;
    const groups = { ...(ov.groups || {}) };
    const clean = name.trim();
    if (clean && clean !== g.name) groups[g.id] = { ...groups[g.id], name: clean };
    else if (!clean) delete groups[g.id];
    void save({ ...ov, groups });
  }

  return (
    <div class="grid gap-4 mt-4" aria-busy={!ov || busy}>
      {err && <div class="banner">{err}</div>}
      <form
        class="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          rename();
        }}
      >
        <label class="grid gap-1 text-xs muted flex-1 min-w-[10rem]">
          {t("Group name")}
          <input class="input input-bordered input-sm" value={name} maxLength={80} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        <button type="submit" class="btn btn-sm" disabled={!ov || busy}>
          {t("Save")}
        </button>
      </form>
      <ul class="group-edit-list">
        {view.rows.map(({ app, member }) => {
          const o = ov?.containers?.[app.name];
          const value = o?.group === null ? "__alone" : typeof o?.group === "string" ? o.group : "__auto";
          return (
            <li key={app.name} class="group-edit-row">
              <div class="min-w-0 flex-1">
                <div class="text-sm font-medium truncate">{member.label}</div>
                <div class="text-xs muted truncate num">{app.name}</div>
              </div>
              <select
                class="select select-bordered select-sm group-edit-select"
                aria-label={t("Move {name}", { name: member.label })}
                value={value}
                disabled={!ov || busy}
                onChange={(e) => {
                  const v = (e.target as HTMLSelectElement).value;
                  setContainer(app.name, v === "__auto" ? (o?.hidden ? { group: undefined } : null) : { group: v === "__alone" ? null : v });
                }}
              >
                <option value="__auto">{t("Automatic")}</option>
                <option value="__alone">{t("Alone (own tile)")}</option>
                {targets.map((v) => (
                  <option key={v.group.id} value={v.group.id}>
                    {t("Move to {name}", { name: v.group.name })}
                  </option>
                ))}
              </select>
              <button type="button" class="btn btn-xs btn-ghost" disabled={!ov || busy} onClick={() => setContainer(app.name, { hidden: true })}>
                {t("Hide")}
              </button>
            </li>
          );
        })}
      </ul>
      <p class="text-xs muted">{t("Changes are saved in the ZimaTools data folder (app-groups.json). No container is touched.")}</p>
    </div>
  );
}

/** Rend les conteneurs masqués visibles à nouveau. */
export async function showHidden(names: string[]) {
  const r = await jsonFetch("/api/apps/groups");
  const ov: Overrides = r.overrides || {};
  const containers = { ...(ov.containers || {}) };
  for (const n of names) {
    if (!containers[n]) continue;
    const { hidden: _h, ...rest } = containers[n];
    if (Object.keys(rest).length) containers[n] = rest;
    else delete containers[n];
  }
  await sendJson("/api/apps/groups/overrides", "PUT", { ...ov, containers });
}
