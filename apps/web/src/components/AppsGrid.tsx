import { t } from "../lib/i18n";
import { useEffect, useMemo, useState } from "preact/hooks";
import { jsonFetch, sendJson } from "../lib/api";
import type { UpdateJob, UpdatesPayload } from "../lib/appUpdates";
import { CATEGORIES, categoryOf, compareApps } from "../lib/appIcons";
import { usePolling } from "../lib/motion";
import AppTile, { type AppInfo, type UpdateHint } from "./AppTile";
import { GroupDetail, GroupTile, showHidden } from "./AppGroupTile";
import { buildViews, compareViews, isMulti, rowMatches, viewCategory, type GroupRow, type GroupView } from "../lib/groups";
import WatchdogPanel, { type WatchdogMap } from "./WatchdogPanel";
import { EmptyState, ErrorBanner, Skeleton, relTime } from "./ui";

type FilterId = "all" | "running" | "stopped" | "gpu";
type GroupId = "state" | "category";
type ViewId = "grouped" | "list";

export default function AppsGrid() {
  const [data, setData] = useState<any>(null);
  const [leaseClient, setLeaseClient] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(() => (typeof location !== "undefined" ? new URLSearchParams(location.search).get("q") || "" : ""));
  const [filter, setFilter] = useState<FilterId>("all");
  const [group, setGroup] = useState<GroupId>(() => (typeof localStorage !== "undefined" && localStorage.getItem("zt-apps-group") === "category" ? "category" : "state"));
  const pickGroup = (g: GroupId) => {
    setGroup(g);
    try { localStorage.setItem("zt-apps-group", g); } catch { /* stockage indisponible */ }
  };
  const [view, setView] = useState<ViewId>(() => (typeof localStorage !== "undefined" && localStorage.getItem("zt-apps-view") === "list" ? "list" : "grouped"));
  const pickView = (v: ViewId) => {
    setView(v);
    try { localStorage.setItem("zt-apps-view", v); } catch { /* stockage indisponible */ }
  };
  const [openGroup, setOpenGroup] = useState<string | null>(() => (typeof location !== "undefined" ? /^#g=(.+)$/.exec(decodeURIComponent(location.hash))?.[1] || null : null));
  const [wdResults, setWdResults] = useState<WatchdogMap>({});
  const [updates, setUpdates] = useState<UpdatesPayload | null>(null);
  const [checking, setChecking] = useState(false);
  const [jobs, setJobs] = useState<Record<string, UpdateJob>>({});
  const [updError, setUpdError] = useState<string | null>(null);

  async function loadUpdates() {
    const u = (await jsonFetch("/api/apps/updates").catch(() => null)) as UpdatesPayload | null;
    if (!u) return;
    setUpdates(u);
    setJobs((prev) => {
      const next = { ...prev };
      for (const j of [...(u.jobs || [])].reverse()) if (!next[j.name] || next[j.name].startedAt <= j.startedAt) next[j.name] = j;
      return next;
    });
  }
  usePolling(loadUpdates, 30_000);

  async function checkUpdates() {
    setChecking(true);
    setUpdError(null);
    try {
      setUpdates((await sendJson("/api/apps/updates/check", "POST", {})) as UpdatesPayload);
    } catch (e: any) {
      setUpdError(e.message || String(e));
    } finally {
      setChecking(false);
    }
  }

  async function updateApp(app: AppInfo) {
    if (!confirm(t("Update {name}? ZimaTools backs up its configuration, pulls the new image and recreates the container. If it does not come back healthy, the previous version is restored automatically.", { name: app.title || app.name }))) return;
    setUpdError(null);
    try {
      const r = await sendJson(`/api/apps/${encodeURIComponent(app.name)}/update`, "POST", { confirm: true });
      let job = r.job as UpdateJob;
      setJobs((m) => ({ ...m, [app.name]: job }));
      while (job.status === "running") {
        await new Promise((res) => setTimeout(res, 2500));
        job = (await jsonFetch(`/api/apps/updates/jobs/${job.id}`)) as UpdateJob;
        setJobs((m) => ({ ...m, [app.name]: job }));
      }
      if (job.status !== "succeeded" && job.status !== "up_to_date") setUpdError(`${app.name}: ${job.error || job.status}`);
      void loadUpdates();
    } catch (e: any) {
      setUpdError(e.message || String(e));
    }
  }
  const updateFor = (app: AppInfo) => updates?.results.find((r) => r.name === app.name);
  const available = (updates?.results || []).filter((r) => r.state === "update_available");

  const refreshApps = async () => {
    try {
      const [listed, status] = await Promise.all([
        jsonFetch("/api/apps"),
        jsonFetch("/api/gpu/status").catch(() => null),
      ]);
      setError(null);
      setData(listed);
      setLeaseClient(status?.lease?.client || null);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  };
  usePolling(refreshApps, 5000);

  const apps: AppInfo[] = data?.apps || [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return apps.slice().sort(compareApps).filter((app) => {
      if (filter === "running" && !app.running) return false;
      if (filter === "stopped" && app.running) return false;
      if (filter === "gpu" && !app.gpu) return false;
      if (!q) return true;
      return `${app.title} ${app.name} ${app.image}`.toLowerCase().includes(q);
    });
  }, [apps, filter, query]);

  // Vue groupée : un groupe garde les sous-apps qui passent le filtre et la recherche (le nom du groupe compte aussi).
  const views = useMemo(() => buildViews(apps, data?.groups).sort(compareViews), [apps, data?.groups]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Array<{ view: GroupView; rows: GroupRow[]; viaMembers: boolean }> = [];
    for (const v of views) {
      const nameHit = Boolean(q) && `${v.group.name} ${v.group.id}`.toLowerCase().includes(q);
      const rows = v.rows.filter((r) => {
        if (filter === "running" && !r.app.running) return false;
        if (filter === "stopped" && r.app.running) return false;
        if (filter === "gpu" && !r.app.gpu) return false;
        return !q || nameHit || rowMatches(r, q);
      });
      if (rows.length) out.push({ view: v, rows, viaMembers: Boolean(q) && !nameHit && isMulti(v) });
    }
    return out;
  }, [views, filter, query]);

  const running = filtered.filter((a) => a.running);
  const stopped = filtered.filter((a) => !a.running);
  const sections: Array<{ key: string; label: string; apps: AppInfo[] }> =
    group === "state"
      ? [
          { key: "run", label: t("Running"), apps: running },
          { key: "stop", label: t("Stopped"), apps: stopped },
        ]
      : CATEGORIES.map((c) => ({ key: c.id, label: t(c.label), apps: filtered.filter((a) => categoryOf(a) === c.id) }));
  const gsections: Array<{ key: string; label: string; items: typeof shown }> =
    group === "state"
      ? [
          { key: "run", label: t("Running"), items: shown.filter((x) => x.view.group.running > 0) },
          { key: "stop", label: t("Stopped"), items: shown.filter((x) => x.view.group.running === 0) },
        ]
      : CATEGORIES.map((c) => ({ key: c.id, label: t(c.label), items: shown.filter((x) => viewCategory(x.view) === c.id) }));

  const isHolder = (app: AppInfo) =>
    Boolean(leaseClient && (app.gpuClient === leaseClient || app.name === leaseClient));

  function hintFor(app: AppInfo): UpdateHint | undefined {
    const r = wdResults[app.name];
    if (r?.status === "updated") return "updated";
    if (r?.status === "error") return "error";
    return undefined;
  }

  const grouped = view === "grouped";
  const counts = grouped
    ? {
        all: views.length,
        running: views.filter((v) => v.group.running > 0).length,
        stopped: views.filter((v) => v.group.running === 0).length,
        gpu: views.filter((v) => v.rows.some((r) => r.app.gpu)).length,
      }
    : {
        all: apps.length,
        running: apps.filter((a) => a.running).length,
        stopped: apps.filter((a) => !a.running).length,
        gpu: apps.filter((a) => a.gpu).length,
      };
  const hiddenApps: string[] = data?.hiddenApps || [];
  const total = grouped ? shown.length : filtered.length;

  const updatesOf = (v: GroupView) => {
    const list = v.rows.map((r) => updateFor(r.app)).filter((u) => u?.state === "update_available");
    return { n: list.length, protectedN: list.filter((u) => u!.protected).length };
  };
  const tileFor = (r: GroupRow, i: number) => (
    <AppTile key={r.app.id} app={r.app} index={i} label={r.member.label} via={r.member.via} holder={isHolder(r.app)} updateHint={hintFor(r.app)} update={updateFor(r.app)} job={jobs[r.app.name]} onUpdate={updateApp} />
  );
  const toggleGroup = (id: string) => setOpenGroup((cur) => (cur === id ? null : id));
  useEffect(() => {
    if (!openGroup || !data || typeof document === "undefined" || !/^#g=/.test(location.hash)) return;
    document.getElementById(`g-${openGroup}`)?.scrollIntoView({ block: "center" });
    history.replaceState(null, "", location.pathname + location.search);
  }, [data !== null]);

  return (
    <div class="grid gap-5">
      <ErrorBanner error={error} />

      <div class="reveal" style={{ "--i": "0" } as any}>
        <WatchdogPanel onResults={setWdResults} />
      </div>

      <div class="card-z reveal flex flex-wrap items-center justify-between gap-3" style={{ "--i": "0" } as any}>
        <div class="min-w-0">
          <h2 class="font-semibold">{t("New versions")}</h2>
          <p class="text-sm muted mt-0.5">
            {!updates?.checkedAt
              ? t("Compares each image with its registry without downloading anything.")
              : available.length
                ? t(available.length > 1 ? "{n} apps have a newer image · checked {when}" : "{n} app has a newer image · checked {when}", { n: available.length, when: relTime(updates.checkedAt) })
                : t("Everything is up to date · checked {when}", { when: relTime(updates.checkedAt) })}
          </p>
          {updates && (
            <p class="text-xs muted mt-1">
              {t("Never updated here:")} {updates.protection.patterns.join(", ")}
            </p>
          )}
        </div>
        <button type="button" class="btn btn-sm btn-ghost" disabled={checking} onClick={checkUpdates}>
          {checking && <span class="loading loading-spinner loading-xs" />}
          {t("Check for updates")}
        </button>
        {updError && <div class="banner w-full">{updError}</div>}
      </div>

      <div class="reveal grid gap-3" style={{ "--i": "1" } as any}>
        <div class="seg-scroll">
          <div class="segmented" role="group" aria-label={t("Filter applications")}>
            {(
              [
                ["all", t("All"), counts.all],
                ["running", t("Running"), counts.running],
                ["stopped", t("Stopped"), counts.stopped],
                ["gpu", "GPU", counts.gpu],
              ] as const
            ).map(([id, label, n]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label}
                {data && <span class="n num">{n}</span>}
              </button>
            ))}
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input
            type="search"
            class="input input-bordered input-sm flex-1 min-w-[10rem] sm:flex-none sm:w-60 order-3 sm:order-1"
            placeholder={t("Search an app…")}
            aria-label={t("Search an application")}
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          <div class="segmented order-1 sm:order-2 sm:ml-auto" role="group" aria-label={t("Display mode")}>
            <button type="button" aria-pressed={grouped} onClick={() => pickView("grouped")}>{t("Grouped")}</button>
            <button type="button" aria-pressed={!grouped} onClick={() => pickView("list")}>{t("List")}</button>
          </div>
          <div class="segmented order-1 sm:order-3" role="group" aria-label={t("Group applications")}>
            <button type="button" aria-pressed={group === "state"} onClick={() => pickGroup("state")}>{t("By state")}</button>
            <button type="button" aria-pressed={group === "category"} onClick={() => pickGroup("category")}>{t("By category")}</button>
          </div>
        </div>
      </div>

      {data?.error && <p class="text-sm muted">{data.error}</p>}

      {!data ? (
        <div class="app-grid" aria-busy="true">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} class="h-[76px] !rounded-[20px]" />
          ))}
        </div>
      ) : total === 0 ? (
        <div class="card-z">
          {query ? (
            <EmptyState icon="search" title={t("No application matches.")} hint={t("Try another name, or clear the search.")}>
              <button type="button" class="btn btn-sm mt-1" onClick={() => setQuery("")}>
                {t("Clear search")}
              </button>
            </EmptyState>
          ) : (
            <EmptyState icon="apps" title={t("No application here")} hint={t("Apps installed from the ZimaOS App Store show up automatically.")} />
          )}
        </div>
      ) : (
        <div class="grid gap-7">
          {grouped
            ? gsections
                .filter((sec) => sec.items.length > 0)
                .map((sec) => (
                  <section class="grid gap-3" key={sec.key}>
                    <h2 class="kicker">
                      {sec.label} <span class="num opacity-60 ml-1">{sec.items.length}</span>
                    </h2>
                    <div class="app-grid">
                      {sec.items.flatMap(({ view: v, rows, viaMembers }, i) => {
                        if (!isMulti(v)) {
                          const r = v.rows[0];
                          return [<AppTile key={r.app.id} app={r.app} index={i} label={v.group.name} holder={isHolder(r.app)} updateHint={hintFor(r.app)} update={updateFor(r.app)} job={jobs[r.app.name]} onUpdate={updateApp} />];
                        }
                        const open = openGroup === v.group.id || viaMembers;
                        const upd = updatesOf(v);
                        const out = [
                          <GroupTile key={v.group.id} view={v} index={i} open={open} updates={upd.n} updatesProtected={upd.protectedN} holder={v.rows.some((r) => isHolder(r.app))} onToggle={() => toggleGroup(v.group.id)} />,
                        ];
                        if (open) out.push(<div class="group-detail-wrap" key={`${v.group.id}-detail`}><GroupDetail view={v} rows={rows} filteredBySearch={viaMembers || rows.length < v.rows.length} renderTile={tileFor} allViews={views} onClose={() => setOpenGroup(null)} onChanged={refreshApps} /></div>);
                        return out;
                      })}
                    </div>
                  </section>
                ))
            : sections
                .filter((sec) => sec.apps.length > 0)
                .map((sec) => (
                  <section class="grid gap-3" key={sec.key}>
                    <h2 class="kicker">
                      {sec.label} <span class="num opacity-60 ml-1">{sec.apps.length}</span>
                    </h2>
                    <div class="app-grid">
                      {sec.apps.map((app, i) => (
                        <AppTile key={app.id} app={app} index={i} holder={isHolder(app)} updateHint={hintFor(app)} update={updateFor(app)} job={jobs[app.name]} onUpdate={updateApp} />
                      ))}
                    </div>
                  </section>
                ))}
        </div>
      )}

      {grouped && hiddenApps.length > 0 && (
        <p class="text-sm muted">
          {t(hiddenApps.length > 1 ? "{n} containers are hidden." : "{n} container is hidden.", { n: hiddenApps.length })}{" "}
          <button type="button" class="link-arrow" onClick={() => showHidden(hiddenApps).then(refreshApps).catch((e) => setError(e.message || String(e)))}>
            {t("Show them")}
          </button>
        </p>
      )}
    </div>
  );
}
