// Regroupement des conteneurs en « apps » : un projet = une tuile, ses conteneurs = des sous-apps.
//
// Ordre de priorité (le premier qui répond gagne) :
//   a) déployeur explicite par label : devforge.* / com.devforge.* (puis coolify.*) → groupe
//      « DevForge » (ou « Coolify »), sections « Apps déployées », « Bases de données »,
//      « Runners CI », « Services ». Les conteneurs df-<id> n'ont AUCUN label d'origine : ils sont
//      reconnus par leur nom ET leur réseau `devforge` (ou une image locale df-<id>:*), et nommés
//      d'après leur règle Traefik Host(`…`).
//   b) projet docker compose, ou id d'app ZimaOS/CasaOS (io.zimaos.app.id = zimaapp://v2app/<id>)
//   c) préfixe de nom commun (nom-xxx, nom_xxx) — seulement à partir de 2 conteneurs sans projet
//   d) sinon une app seule
// Puis un groupe dont la clé est « <autre groupe>-suite » est absorbé par cet autre groupe
// (devforge-sso → DevForge), et enfin les surcharges manuelles (renommer, fusionner, séparer, masquer).
import type { ZimaApp } from "./zimaApps.js";

export type GroupSection = "services" | "deployed" | "databases" | "runners";
export type GroupSource = "devforge" | "coolify" | "compose" | "zimaos" | "prefix" | "single" | "override";
export type GroupStatus = "ok" | "partial" | "stopped";

export interface GroupMember {
  /** nom du conteneur (clé de recherche dans la liste des apps) */
  name: string;
  /** libellé : nom d'app déduit des labels (ex. aline-farm, devforge-esp.jeser.app) sinon titre du conteneur */
  label: string;
  section: GroupSection;
  /** true = app principale du groupe (son icône sert d'icône au groupe) */
  main: boolean;
  running: boolean;
  /** d'où vient le rattachement : label explicite, inféré (nom + réseau) ou manuel */
  via: "label" | "inferred" | "override" | "auto";
}

export interface AppGroup {
  id: string;
  name: string;
  source: GroupSource;
  /** nom du conteneur principal */
  main: string;
  total: number;
  running: number;
  status: GroupStatus;
  members: GroupMember[];
  hidden?: boolean;
}

export interface GroupOverrides {
  /** par id de groupe */
  groups?: Record<string, { name?: string; hidden?: boolean }>;
  /** par nom de conteneur : group = id de groupe cible, null = app seule ; hidden = masqué */
  containers?: Record<string, { group?: string | null; hidden?: boolean }>;
}

export interface GroupRef {
  id: string;
  name: string;
  section: GroupSection;
  label: string;
  main: boolean;
}

export interface GroupingResult {
  groups: AppGroup[];
  /** nom de conteneur → groupe (pour annoter la liste des apps) */
  byContainer: Record<string, GroupRef>;
  hidden: string[];
}

interface Slot {
  key: string;
  source: GroupSource;
  section: GroupSection;
  label?: string;
  via: GroupMember["via"];
}

const STORE_PREFIX = /^(big-?bear|casaos|zimaos)[-_]/i;
const GENERIC_FIRST_TOKENS = new Set(["docker", "app", "apps", "test", "my", "the", "new", "old", "container", "service"]);
const WEB_SERVICES = new Set(["web", "app", "server", "ui", "frontend", "main", "www", "site"]);
const SUPPORT_IMAGE_RE = /postgres|mariadb|mysql|mongo|redis|valkey|cloudflared|traefik|proxy|keeper|sentinel|runner|buildkit|memcached/i;
const DF_NAME_RE = /^df-[0-9a-f]{8}(?:-[0-9a-f]{3})?$/;
const HOST_RULE_RE = /Host\(`([^`]+)`\)/;

const PRETTY: Record<string, string> = { devforge: "DevForge", coolify: "Coolify" };

function hasLabelPrefix(labels: Record<string, string>, ...prefixes: string[]) {
  return Object.keys(labels).some((k) => prefixes.some((p) => k.startsWith(p)));
}

function traefikHost(labels: Record<string, string>): string | null {
  for (const [k, v] of Object.entries(labels)) {
    if (!/^traefik\.http\.routers\..+\.rule$/.test(k)) continue;
    const m = HOST_RULE_RE.exec(v);
    if (m) return m[1];
  }
  return null;
}

function zimaosAppId(labels: Record<string, string>): string | null {
  const v = labels["io.zimaos.app.id"] || labels["io.casaos.app.id"];
  if (!v) return null;
  const id = v.replace(/^.*\//, "").trim();
  return id || null;
}

function stripStore(name: string) {
  return name.replace(STORE_PREFIX, "");
}

/** Nom lisible d'un groupe de plusieurs conteneurs, depuis sa clé. */
export function prettyGroupName(key: string): string {
  if (PRETTY[key]) return PRETTY[key];
  const s = stripStore(key).replace(/[-_]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : key;
}

function deployerSlot(app: ZimaApp): Slot | null {
  const L = app.labels || {};
  if (hasLabelPrefix(L, "devforge.", "com.devforge.")) {
    const type = L["devforge.type"];
    let section: GroupSection = "services";
    let label = "";
    if (L["com.devforge.runner"] === "true" || hasLabelPrefix(L, "com.devforge.runner")) {
      section = "runners";
      const repo = (L["com.devforge.runner.repo_url"] || "").replace(/\/+$/, "").split("/").pop();
      label = repo || L["com.devforge.runner.name"] || "";
    } else if (type === "application") {
      section = "deployed";
      label = L["devforge.resourceName"] || L["devforge.serviceName"] || traefikHost(L) || "";
    } else if (type === "database") {
      section = "databases";
      label = L["devforge.resourceName"] || L["devforge.serviceName"] || "";
    }
    return { key: "devforge", source: "devforge", section, label, via: "label" };
  }
  if (hasLabelPrefix(L, "coolify.")) {
    const label = L["coolify.name"] || L["coolify.resourceName"] || "";
    return { key: "coolify", source: "coolify", section: L["coolify.type"] === "database" ? "databases" : "services", label, via: "label" };
  }
  // df-<id> : déploiement DevForge sans label d'origine → nom + réseau (ou image locale du même nom)
  if (DF_NAME_RE.test(app.name) && ((app.networks || []).includes("devforge") || app.image.startsWith(`${app.name}:`))) {
    return { key: "devforge", source: "devforge", section: "deployed", label: traefikHost(L) || "", via: "inferred" };
  }
  return null;
}

function projectSlot(app: ZimaApp): Slot | null {
  const L = app.labels || {};
  const project = L["com.docker.compose.project"];
  const zid = zimaosAppId(L);
  const key = zid || project;
  if (!key) return null;
  return { key, source: zid ? "zimaos" : "compose", section: "services", via: "label" };
}

/** Plus long préfixe commun, en jetons séparés par - ou _ (séparateur d'origine conservé). */
function commonTokenPrefix(names: string[]): string {
  const split = names.map((n) => n.split(/[-_]/));
  const seps = names[0].match(/[-_]/g) || [];
  let i = 0;
  while (split.every((t) => t[i] !== undefined && t[i] === split[0][i])) i++;
  i = Math.max(i, 1);
  let out = split[0][0];
  for (let j = 1; j < i; j++) out += (seps[j - 1] || "-") + split[0][j];
  return out;
}

function prefixClusters(apps: ZimaApp[]): Map<string, ZimaApp[]> {
  const byFirst = new Map<string, ZimaApp[]>();
  for (const a of apps) {
    const first = stripStore(a.name).toLowerCase().split(/[-_]/)[0];
    if (first.length < 3 || GENERIC_FIRST_TOKENS.has(first)) continue;
    (byFirst.get(first) || byFirst.set(first, []).get(first)!).push(a);
  }
  const out = new Map<string, ZimaApp[]>();
  for (const members of byFirst.values()) {
    if (members.length < 2) continue;
    out.set(commonTokenPrefix(members.map((m) => stripStore(m.name).toLowerCase())), members);
  }
  return out;
}

function portCount(a: ZimaApp) {
  return (a.ports.match(/->/g) || []).length;
}

function pickMain(key: string, members: ZimaApp[]): ZimaApp {
  const nk = stripStore(key).toLowerCase();
  const score = (a: ZimaApp) => {
    let s = 0;
    if (portCount(a) > 0) s += 4 + Math.min(portCount(a), 4) * 0.1;
    const svc = (a.labels?.["com.docker.compose.service"] || "").toLowerCase();
    if (WEB_SERVICES.has(svc)) s += 3;
    const n = stripStore(a.name).toLowerCase().replace(/-\d+$/, "");
    if (n === nk) s += 3;
    if (SUPPORT_IMAGE_RE.test(`${a.image} ${a.name}`)) s -= 3;
    if (a.running) s += 1;
    return s;
  };
  return members.slice().sort((a, b) => score(b) - score(a) || a.name.length - b.name.length || a.name.localeCompare(b.name))[0];
}

/** Nom d'une app seule : son titre, sauf s'il est générique (« app », « web »…) ou vient du nom de store. */
function singleName(key: string, main: ZimaApp): string {
  const title = (main.title || main.name).trim();
  if (WEB_SERVICES.has(title.toLowerCase()) || STORE_PREFIX.test(title)) return prettyGroupName(key);
  return title;
}

/** Libellé court d'un membre d'un groupe par préfixe : « rustdesk-hbbr » → « hbbr », uuid raccourci. */
function shortLabel(key: string, name: string): string {
  const rest = name.startsWith(key) ? name.slice(key.length).replace(/^[-_]+/, "") : name;
  if (!rest) return name;
  const hex = /^([0-9a-f]{8})-[0-9a-f-]{20,}$/.exec(rest);
  return hex ? hex[1] : rest;
}

interface Bucket {
  key: string;
  source: GroupSource;
  items: Array<{ app: ZimaApp; slot: Slot }>;
}

export function groupApps(apps: ZimaApp[], overrides: GroupOverrides = {}): GroupingResult {
  const buckets = new Map<string, Bucket>();
  const put = (app: ZimaApp, slot: Slot) => {
    const b = buckets.get(slot.key) || { key: slot.key, source: slot.source, items: [] };
    if (!buckets.has(slot.key)) buckets.set(slot.key, b);
    // la source la plus explicite l'emporte (devforge > compose > préfixe)
    const rank: Record<GroupSource, number> = { devforge: 5, coolify: 5, zimaos: 4, compose: 3, override: 6, prefix: 2, single: 1 };
    if (rank[slot.source] > rank[b.source]) b.source = slot.source;
    b.items.push({ app, slot });
  };

  const hidden: string[] = [];
  const visible = apps.filter((a) => {
    if (overrides.containers?.[a.name]?.hidden) {
      hidden.push(a.name);
      return false;
    }
    return true;
  });

  // a) déployeur, b) projet / id ZimaOS
  const rest: ZimaApp[] = [];
  for (const a of visible) {
    const slot = deployerSlot(a) || projectSlot(a);
    if (slot) put(a, slot);
    else rest.push(a);
  }

  // c) préfixe commun (≥ 2 conteneurs sans projet), d) app seule
  const clusters = prefixClusters(rest);
  const clustered = new Set<string>();
  for (const [key, members] of clusters) {
    for (const a of members) {
      clustered.add(a.name);
      put(a, { key, source: "prefix", section: "services", via: "auto" });
    }
  }
  for (const a of rest) if (!clustered.has(a.name)) put(a, { key: a.name, source: "single", section: "services", via: "auto" });

  // « devforge-sso » (projet) ou « devforge-pg » (seul) rejoignent le groupe « devforge » qui existe déjà
  const keys = [...buckets.keys()].sort((x, y) => x.length - y.length);
  for (const key of keys) {
    const b = buckets.get(key);
    if (!b) continue;
    const parent = keys.find((k) => k !== key && k.length >= 3 && buckets.has(k) && (key.startsWith(`${k}-`) || key.startsWith(`${k}_`)));
    if (!parent) continue;
    const target = buckets.get(parent)!;
    for (const it of b.items) target.items.push({ app: it.app, slot: { ...it.slot, key: parent } });
    buckets.delete(key);
  }

  // surcharges manuelles : fusionner / séparer
  for (const [name, o] of Object.entries(overrides.containers || {})) {
    if (o.group === undefined || o.hidden) continue;
    let from: Bucket | undefined;
    let item: Bucket["items"][number] | undefined;
    for (const b of buckets.values()) {
      const i = b.items.find((x) => x.app.name === name);
      if (i) {
        from = b;
        item = i;
        break;
      }
    }
    if (!from || !item) continue;
    const targetKey = o.group === null ? name : o.group;
    if (targetKey === from.key) continue;
    from.items = from.items.filter((x) => x !== item);
    if (!from.items.length) buckets.delete(from.key);
    const dest = buckets.get(targetKey) || { key: targetKey, source: "override" as GroupSource, items: [] };
    buckets.set(targetKey, dest);
    dest.items.push({ app: item.app, slot: { ...item.slot, key: targetKey, via: "override" } });
  }

  const groups: AppGroup[] = [];
  const byContainer: Record<string, GroupRef> = {};
  for (const b of buckets.values()) {
    const apps2 = b.items.map((i) => i.app);
    const main = pickMain(b.key, apps2);
    const single = b.items.length === 1;
    const ov = overrides.groups?.[b.key];
    const baseName = single ? singleName(b.key, main) : prettyGroupName(b.key);
    const members: GroupMember[] = b.items
      .map(({ app, slot }) => ({
        name: app.name,
        label:
          slot.label ||
          (b.source === "prefix" && !single ? shortLabel(b.key, app.name) : app.title && app.title !== app.name ? app.title : app.name),
        section: slot.section,
        main: app === main,
        running: app.running,
        via: slot.via,
      }))
      .sort((x, y) => Number(y.main) - Number(x.main) || Number(y.running) - Number(x.running) || x.label.localeCompare(y.label, "fr", { numeric: true, sensitivity: "base" }));
    const running = members.filter((m) => m.running).length;
    const g: AppGroup = {
      id: b.key,
      name: ov?.name?.trim() || baseName,
      source: b.source,
      main: main.name,
      total: members.length,
      running,
      status: running === 0 ? "stopped" : running === members.length ? "ok" : "partial",
      members,
      ...(ov?.hidden ? { hidden: true } : {}),
    };
    groups.push(g);
    for (const m of members) byContainer[m.name] = { id: g.id, name: g.name, section: m.section, label: m.label, main: m.main };
  }
  groups.sort(
    (a, b) =>
      Number(b.running > 0) - Number(a.running > 0) ||
      b.total - a.total ||
      a.name.localeCompare(b.name, "fr", { numeric: true, sensitivity: "base" }),
  );
  return { groups, byContainer, hidden };
}
