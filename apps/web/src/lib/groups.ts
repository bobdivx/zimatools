// Vues « groupées » des apps : un groupe = une tuile ; ses conteneurs = des sous-apps.
// Le regroupement vient du serveur (`groups` + `app.group` dans /api/apps) ; sans lui (ancien serveur),
// chaque conteneur est une app seule, donc l'écran reste correct.
import type { AppInfo } from "../components/AppTile";
import { categoryOf, compareApps, type CategoryId } from "./appIcons";

export type GroupSection = "services" | "deployed" | "databases" | "runners";
export type GroupStatus = "ok" | "partial" | "stopped";

export interface GroupMemberInfo {
  name: string;
  label: string;
  section: GroupSection;
  main: boolean;
  running: boolean;
  via: "label" | "inferred" | "override" | "auto";
}

export interface AppGroupInfo {
  id: string;
  name: string;
  source: "devforge" | "coolify" | "compose" | "zimaos" | "prefix" | "single" | "override";
  main: string;
  total: number;
  running: number;
  status: GroupStatus;
  members: GroupMemberInfo[];
}

export interface GroupRow {
  app: AppInfo;
  member: GroupMemberInfo;
}

export interface GroupView {
  group: AppGroupInfo;
  main: AppInfo;
  /** tous les membres, dans l'ordre du serveur (principal d'abord) */
  rows: GroupRow[];
}

export const SECTION_ORDER: GroupSection[] = ["services", "deployed", "databases", "runners"];

function solo(app: AppInfo): GroupView {
  const member: GroupMemberInfo = { name: app.name, label: app.title || app.name, section: "services", main: true, running: app.running, via: "auto" };
  return {
    group: {
      id: app.name,
      name: app.title || app.name,
      source: "single",
      main: app.name,
      total: 1,
      running: app.running ? 1 : 0,
      status: app.running ? "ok" : "stopped",
      members: [member],
    },
    main: app,
    rows: [{ app, member }],
  };
}

export function buildViews(apps: AppInfo[], groups?: AppGroupInfo[] | null): GroupView[] {
  if (!groups || !groups.length) return apps.slice().sort(compareApps).map(solo);
  const byName = new Map(apps.map((a) => [a.name, a]));
  const views: GroupView[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    const rows = group.members.flatMap((member) => {
      const app = byName.get(member.name);
      if (!app) return [];
      seen.add(app.name);
      return [{ app, member }];
    });
    if (!rows.length) continue;
    const main = rows.find((r) => r.member.main)?.app || rows[0].app;
    // état recalculé sur les apps réellement présentes (le poll peut avoir changé depuis les groupes)
    const running = rows.filter((r) => r.app.running).length;
    views.push({ group: { ...group, total: rows.length, running, status: running === 0 ? "stopped" : running === rows.length ? "ok" : "partial" }, main, rows });
  }
  for (const app of apps) if (!seen.has(app.name)) views.push(solo(app));
  return views;
}

export function viewCategory(v: GroupView): CategoryId {
  if (v.group.source === "devforge" || v.group.source === "coolify") return "deploiements";
  return categoryOf(v.main);
}

export function isMulti(v: GroupView) {
  return v.rows.length > 1;
}

/** Tri : groupes en marche d'abord, puis plus gros groupes, puis alphabétique. */
export function compareViews(a: GroupView, b: GroupView): number {
  return (
    Number(b.group.running > 0) - Number(a.group.running > 0) ||
    b.rows.length - a.rows.length ||
    a.group.name.localeCompare(b.group.name, "fr", { numeric: true, sensitivity: "base" })
  );
}

export function rowMatches(row: GroupRow, q: string): boolean {
  return `${row.app.title} ${row.app.name} ${row.app.image} ${row.member.label}`.toLowerCase().includes(q);
}
