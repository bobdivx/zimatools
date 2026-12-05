/**
 * Ghost ("stale") volumes of ZimaOS 1.8.x.
 *
 * ZimaOS keeps what the Storage page shows in a GORM sqlite database owned by zimaos-local-storage:
 *   <DBPath from /etc/casaos/local-storage.conf, default /var/lib/casaos/db>/local-storage.db
 *   - table `raids`  : one row per RAID volume (id, name, uuid = md array UUID, path = /dev/mdX, mount_point, members JSON…)
 *   - table `o_disk` : one row per single-disk volume (id, uuid = filesystem UUID, mount_point, is_deleted)
 * When an array fails and is recreated, the new array gets a new md UUID and a new row, but the old row can stay:
 * the Storage page then shows two volumes with the same name and the old one cannot be deleted from the UI
 * (the official DELETE /v2/local_storage/raid?path=/dev/mdX works BY PATH, which the new array now uses too).
 *
 * This module only ever touches ONE orphan row, after:
 *   1. a fresh scan of the live system (md arrays, filesystem UUIDs, mounts, disks + their RAID superblock UUID);
 *   2. hard refusals: entry mounted by its own device, its UUID still present, a member disk still carrying this
 *      array's superblock, a present member disk we cannot classify, unknown DB schema, or live scan unavailable;
 *   3. a consistent copy of the database (VACUUM INTO) + a JSON manifest of the exact row, in the ZimaTools data dir;
 *   4. explicit confirm=true.
 * It never runs mdadm, never mounts/unmounts, never touches a disk or any data. Restore re-inserts the saved row.
 * The row is changed while zimaos-local-storage is stopped (it keeps RAID state in memory and saves it back),
 * then the service is started again and the row is checked once more.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { dataDir, ensurePrivateDir, writePrivateFile } from "./dataDir.js";
import { hostExec, type Exec } from "./nas/exec.js";

// ───────────────────────── types ─────────────────────────

export interface LiveDisk {
  name: string;
  serial: string | null;
  /** fstype/uuid of the disk itself and of its partitions (linux_raid_member uuid = md array UUID). */
  signatures: Array<{ dev: string; fstype: string | null; uuid: string | null }>;
}

export interface LiveState {
  ok: boolean;
  errors: string[];
  /** normalized md array UUIDs that are assembled right now */
  mdUuids: Set<string>;
  /** /dev/mdX → normalized UUID (null when the array is inactive / unknown) */
  mdByPath: Map<string, string | null>;
  /** normalized UUIDs listed in /dev/disk/by-uuid */
  fsUuids: Set<string>;
  /** mount point → mount source (device) */
  mounts: Map<string, string>;
  disks: LiveDisk[];
}

export type StaleKind = "raid" | "disk";

export interface MemberStatus {
  serial: string | null;
  model: string | null;
  device: string | null;
  present: boolean;
  /** "this": disk still carries THIS array's superblock; "other": disk now belongs to another array/filesystem;
   *  "unknown": disk is present but carries no recognisable signature; "absent": not connected. */
  claim: "this" | "other" | "unknown" | "absent";
  claimedBy?: string | null;
}

export interface VolumeEntry {
  key: string; // e.g. "raid:4" or "disk:1"
  kind: StaleKind;
  table: "raids" | "o_disk";
  id: number;
  name: string;
  uuid: string;
  path: string | null;
  mountPoint: string | null;
  level: number | null;
  members: MemberStatus[];
  /** "ghost": orphan entry; "live": backed by a real array/filesystem */
  status: "ghost" | "live";
  reasons: string[];
  removable: boolean;
  blockers: string[];
  /** keys of other entries with the same name (or the same md UUID) */
  duplicates: string[];
  /** for a stale same-UUID duplicate: key of the row that owns the live array */
  owner?: string;
}

export interface StaleReport {
  available: boolean;
  reason?: string;
  db: string | null;
  zimaosVersion: string | null;
  schema: { raids: boolean; oDisk: boolean };
  liveErrors: string[];
  entries: VolumeEntry[];
  ghosts: VolumeEntry[];
  at: string;
}

export interface StaleDeps {
  /** Path of local-storage.db (tests). */
  dbPath?: string;
  /** Live system snapshot (tests). */
  live?: () => Promise<LiveState>;
  exec?: Exec;
  readText?: (p: string) => Promise<string>;
  now?: () => Date;
  backupDir?: string;
  /** systemctl wrapper for zimaos-local-storage (tests). Returns true on success. */
  service?: (action: "stop" | "start" | "is-active") => Promise<boolean>;
  /** ms to wait after restarting zimaos-local-storage before checking the row did not come back (default 8000). */
  settleMs?: number;
}

// ───────────────────────── helpers ─────────────────────────

/** "351978ec:c534f56d:73a89291:e74a2a11" / "351978ec-c534-f56d-…" → "351978ecc534f56d73a89291e74a2a11" */
export function normUuid(u: string | null | undefined): string {
  return String(u || "").toLowerCase().replace(/[^0-9a-f]/g, "");
}

function decodeMountField(s: string): string {
  return s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
}

/** /proc/self/mountinfo → mount point → source device */
export function parseMountinfo(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [left, right] = line.split(" - ");
    if (!right) continue;
    const l = left.split(" ");
    const r = right.split(" ");
    const mp = decodeMountField(l[4] || "");
    const src = decodeMountField(r[1] || "");
    if (mp) out.set(mp, src);
  }
  return out;
}

/** `lsblk -J -o NAME,TYPE,SERIAL,FSTYPE,UUID` → disks with their signatures (partitions folded in). */
export function parseLsblkDisks(json: string): LiveDisk[] {
  const j = JSON.parse(json);
  const out: LiveDisk[] = [];
  for (const d of j.blockdevices || []) {
    if (d.type !== "disk") continue;
    if (/^(loop|nbd|zram|ram|sr)\d/.test(d.name)) continue;
    const sigs: LiveDisk["signatures"] = [{ dev: d.name, fstype: d.fstype || null, uuid: d.uuid || null }];
    for (const c of d.children || []) {
      if (c.type === "part") sigs.push({ dev: c.name, fstype: c.fstype || null, uuid: c.uuid || null });
    }
    out.push({ name: d.name, serial: d.serial ? String(d.serial).trim() : null, signatures: sigs });
  }
  return out;
}

/** `[app] DBPath = /var/lib/casaos/db` from local-storage.conf */
export function parseDbPath(conf: string): string | null {
  let section = "";
  for (const raw of conf.split("\n")) {
    const line = raw.trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      section = sec[1].trim().toLowerCase();
      continue;
    }
    const kv = line.match(/^DBPath\s*=\s*(.+)$/i);
    if (kv && (section === "app" || section === "")) return kv[1].trim();
  }
  return null;
}

const readText = (p: string) => fsp.readFile(p, "utf8");

export async function resolveDbPath(deps: StaleDeps = {}): Promise<string> {
  if (deps.dbPath) return deps.dbPath;
  if (process.env.ZIMATOOLS_LOCAL_STORAGE_DB) return process.env.ZIMATOOLS_LOCAL_STORAGE_DB;
  let dir = "/var/lib/casaos/db";
  try {
    dir = parseDbPath(await (deps.readText ?? readText)("/etc/casaos/local-storage.conf")) || dir;
  } catch {
    /* default */
  }
  return path.join(dir, "local-storage.db");
}

/** Snapshot of the live storage state. Reads /proc, /sys and udev only: never wakes a disk. */
export async function readLiveState(deps: StaleDeps = {}): Promise<LiveState> {
  const read = deps.readText ?? readText;
  const exec = deps.exec ?? hostExec;
  const errors: string[] = [];
  const mdUuids = new Set<string>();
  const mdByPath = new Map<string, string | null>();
  const fsUuids = new Set<string>();
  let mounts = new Map<string, string>();
  let disks: LiveDisk[] = [];
  let ok = true;

  try {
    for (const n of await fsp.readdir("/sys/block")) {
      if (!/^md\d+$/.test(n)) continue;
      let u: string | null = null;
      try {
        u = normUuid(await read(`/sys/block/${n}/md/uuid`)) || null;
      } catch {
        /* inactive array */
      }
      mdByPath.set(`/dev/${n}`, u);
      if (u) mdUuids.add(u);
    }
  } catch (e: any) {
    errors.push(`/sys/block: ${e?.message || e}`);
  }
  try {
    for (const n of await fsp.readdir("/dev/disk/by-uuid")) fsUuids.add(normUuid(n));
  } catch (e: any) {
    errors.push(`/dev/disk/by-uuid: ${e?.message || e}`);
  }
  try {
    mounts = parseMountinfo(await read("/proc/self/mountinfo"));
  } catch (e: any) {
    ok = false;
    errors.push(`mountinfo: ${e?.message || e}`);
  }
  const r = await exec("lsblk", ["-J", "-o", "NAME,TYPE,SERIAL,FSTYPE,UUID"], { timeoutMs: 8000 });
  if (r.code !== 0) {
    ok = false;
    errors.push(`lsblk: ${(r.stderr || "failed").trim()}`);
  } else {
    try {
      disks = parseLsblkDisks(r.stdout);
      for (const d of disks) for (const s of d.signatures) if (s.uuid && s.fstype !== "linux_raid_member") fsUuids.add(normUuid(s.uuid));
    } catch (e: any) {
      ok = false;
      errors.push(`lsblk: ${e?.message || e}`);
    }
  }
  return { ok, errors, mdUuids, mdByPath, fsUuids, mounts, disks };
}

// ───────────────────────── detection ─────────────────────────

export interface RaidRow {
  id: number;
  name: string | null;
  uuid: string | null;
  path: string | null;
  mount_point: string | null;
  level: number | null;
  devices: string | null;
  members: string | null;
  [k: string]: unknown;
}
export interface DiskRow {
  id: number;
  uuid: string | null;
  mount_point: string | null;
  is_deleted?: number | null;
  [k: string]: unknown;
}

function sourceUuid(src: string, live: LiveState): string | null {
  if (!src) return null;
  const byUuid = src.match(/^\/dev\/disk\/by-uuid\/(.+)$/);
  if (byUuid) return normUuid(byUuid[1]);
  if (live.mdByPath.has(src)) return live.mdByPath.get(src) ?? null;
  const name = src.replace(/^\/dev\//, "");
  for (const d of live.disks) for (const s of d.signatures) if (s.dev === name) return s.uuid ? normUuid(s.uuid) : null;
  return null;
}

/** Is `mp` mounted by a device that belongs to `uuid`? "unknown" when mounted but the source cannot be mapped. */
function mountedBy(mp: string | null, uuid: string, live: LiveState): "self" | "other" | "unknown" | "no" {
  if (!mp) return "no";
  const src = live.mounts.get(mp);
  if (src === undefined) return "no";
  const su = sourceUuid(src, live);
  if (su == null) return "unknown";
  return su === uuid ? "self" : "other";
}

interface MemberJson {
  s?: string;
  m?: string;
  u?: string;
  [k: string]: unknown;
}

function memberStatuses(row: RaidRow, uuid: string, live: LiveState): MemberStatus[] {
  let parsed: MemberJson[] = [];
  try {
    const j = JSON.parse(String(row.members || "[]"));
    if (Array.isArray(j)) parsed = j;
  } catch {
    /* ignore */
  }
  const classify = (d: LiveDisk | undefined): Pick<MemberStatus, "present" | "claim" | "claimedBy" | "device"> => {
    if (!d) return { present: false, claim: "absent", device: null };
    let other: string | null = null;
    for (const s of d.signatures) {
      if (s.fstype === "linux_raid_member" && s.uuid) {
        if (normUuid(s.uuid) === uuid) return { present: true, claim: "this", device: d.name };
        other = `raid ${normUuid(s.uuid).slice(0, 8)}`;
      } else if (s.fstype) other = other || `${s.fstype}${s.uuid ? ` ${normUuid(s.uuid).slice(0, 8)}` : ""}`;
    }
    return other ? { present: true, claim: "other", claimedBy: other, device: d.name } : { present: true, claim: "unknown", device: d.name };
  };
  if (parsed.length) {
    return parsed.map((m) => {
      const serial = m.s ? String(m.s).trim() : null;
      const d = serial ? live.disks.find((x) => x.serial === serial) : undefined;
      return { serial, model: m.m ? String(m.m) : null, ...classify(d) };
    });
  }
  // Older rows without members JSON: fall back to the device paths (less reliable: names can move).
  return String(row.devices || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((dev) => {
      const d = live.disks.find((x) => `/dev/${x.name}` === dev);
      return { serial: d?.serial ?? null, model: null, ...classify(d) };
    });
}

/**
 * Rows of `raids` that share the same md UUID. Seen on ZimaOS 1.8.x (Discord, Dec 2026): after a reboot the same array
 * came back as /dev/md1 and ZimaOS added a second row with the SAME uuid; the old row (/dev/md0) stays, shows
 * "Disks missed" and cannot be removed from the UI ("Precheck failed"). The owner is the only row whose md device
 * carries that UUID right now; every other row with that UUID is a stale duplicate. No unique owner → nothing is removable.
 */
function sameUuidOwners(rows: RaidRow[], live: LiveState): Map<string, { owner: RaidRow | null; size: number }> {
  const groups = new Map<string, RaidRow[]>();
  for (const r of rows) {
    const u = normUuid(r.uuid);
    if (u) groups.set(u, [...(groups.get(u) || []), r]);
  }
  const out = new Map<string, { owner: RaidRow | null; size: number }>();
  for (const [u, g] of groups) {
    if (g.length < 2) continue;
    const holders = g.filter((r) => r.path && live.mdByPath.get(r.path) === u);
    const paths = new Set(holders.map((r) => r.path));
    // two rows with the same uuid AND the same path cannot be told apart safely
    out.set(u, { owner: holders.length === 1 && paths.size === 1 ? holders[0] : null, size: g.length });
  }
  return out;
}

function analyzeSameUuidDuplicate(row: RaidRow, owner: RaidRow, live: LiveState): VolumeEntry {
  const uuid = normUuid(row.uuid);
  const reasons: string[] = ["duplicate_uuid"];
  const blockers: string[] = [];
  const pathUuid = row.path ? live.mdByPath.get(row.path) : undefined;
  if (!row.path) blockers.push("no_path");
  else if (row.path === owner.path) blockers.push("duplicate_uuid_ambiguous");
  else if (pathUuid === undefined) reasons.push("md_missing");
  else if (pathUuid === null) blockers.push("md_inactive");
  else if (pathUuid !== uuid) reasons.push("path_reused");
  // the mount point is usually shared with the owner: only its OWN device mounted there blocks
  const src = row.mount_point ? live.mounts.get(row.mount_point) : undefined;
  if (src !== undefined) {
    if (row.path && src === row.path) blockers.push("mounted");
    else if (owner.path && src === owner.path) reasons.push("mount_point_shared");
    else {
      const su = sourceUuid(src, live);
      if (su == null) blockers.push("mount_unverified");
      else if (su === uuid) reasons.push("mount_point_shared");
      else reasons.push("mount_point_reused");
    }
  }
  const members = memberStatuses(row, uuid, live);
  // disks carrying this uuid belong to the owner row: expected, not a blocker
  if (members.some((m) => m.claim === "unknown")) blockers.push("member_disk_unclassified");
  if (!live.ok) blockers.push("live_scan_failed");
  return {
    key: `raid:${row.id}`,
    kind: "raid" as const,
    table: "raids" as const,
    id: Number(row.id),
    name: String(row.name || ""),
    uuid: String(row.uuid || ""),
    path: row.path || null,
    mountPoint: row.mount_point || null,
    level: row.level == null ? null : Number(row.level),
    members,
    status: "ghost",
    reasons,
    removable: blockers.length === 0,
    blockers,
    duplicates: [`raid:${owner.id}`],
    owner: `raid:${owner.id}`,
  };
}

export function analyzeRaids(rows: RaidRow[], live: LiveState): VolumeEntry[] {
  const owners = sameUuidOwners(rows, live);
  return rows.map((row) => {
    const uuid = normUuid(row.uuid);
    const grp = uuid ? owners.get(uuid) : undefined;
    if (grp?.owner && grp.owner !== row) return analyzeSameUuidDuplicate(row, grp.owner, live);
    const reasons: string[] = [];
    const blockers: string[] = [];
    const uuidLive = Boolean(uuid) && (live.mdUuids.has(uuid) || live.fsUuids.has(uuid));
    const pathUuid = row.path ? live.mdByPath.get(row.path) : undefined;
    const members = memberStatuses(row, uuid, live);
    const mount = mountedBy(row.mount_point, uuid, live);

    if (!uuid) blockers.push("no_uuid");
    if (uuidLive) blockers.push("uuid_present");
    if (!uuidLive && uuid) reasons.push("uuid_missing");
    if (row.path && pathUuid === undefined) reasons.push("md_missing");
    if (row.path && pathUuid && pathUuid !== uuid) reasons.push("path_reused");
    if (row.path && pathUuid === null) blockers.push("md_inactive"); // device exists but array state unknown
    if (mount === "self") blockers.push("mounted");
    if (mount === "unknown") blockers.push("mount_unverified");
    if (mount === "other") reasons.push("mount_point_reused");
    if (members.some((m) => m.claim === "this")) blockers.push("member_disk_present");
    if (members.some((m) => m.claim === "unknown")) blockers.push("member_disk_unclassified");
    if (members.length && members.every((m) => m.claim === "absent")) reasons.push("members_absent");
    if (members.some((m) => m.claim === "other")) reasons.push("members_reused");
    if (!live.ok) blockers.push("live_scan_failed");
    if (grp && !grp.owner) blockers.push("duplicate_uuid_ambiguous");

    const status: VolumeEntry["status"] = !uuidLive && mount !== "self" && !members.some((m) => m.claim === "this") && uuid ? "ghost" : "live";
    return {
      key: `raid:${row.id}`,
      kind: "raid" as const,
      table: "raids" as const,
      id: Number(row.id),
      name: String(row.name || ""),
      uuid: String(row.uuid || ""),
      path: row.path || null,
      mountPoint: row.mount_point || null,
      level: row.level == null ? null : Number(row.level),
      members,
      status,
      reasons,
      removable: status === "ghost" && blockers.length === 0,
      blockers,
      duplicates: [],
    };
  });
}

export function analyzeDisks(rows: DiskRow[], live: LiveState): VolumeEntry[] {
  return rows
    .filter((r) => !Number(r.is_deleted || 0))
    .map((row) => {
      const uuid = normUuid(row.uuid);
      const reasons: string[] = [];
      const blockers: string[] = [];
      const present = Boolean(uuid) && (live.fsUuids.has(uuid) || live.disks.some((d) => d.signatures.some((s) => normUuid(s.uuid) === uuid)));
      const mount = mountedBy(row.mount_point, uuid, live);
      if (!uuid) blockers.push("no_uuid");
      if (present) blockers.push("uuid_present");
      else if (uuid) reasons.push("uuid_missing");
      if (mount === "self") blockers.push("mounted");
      if (mount === "unknown") blockers.push("mount_unverified");
      if (mount === "other") reasons.push("mount_point_reused");
      if (!live.ok) blockers.push("live_scan_failed");
      const status: VolumeEntry["status"] = !present && mount !== "self" && uuid ? "ghost" : "live";
      return {
        key: `disk:${row.id}`,
        kind: "disk" as const,
        table: "o_disk" as const,
        id: Number(row.id),
        name: path.basename(String(row.mount_point || "")) || String(row.uuid || ""),
        uuid: String(row.uuid || ""),
        path: null,
        mountPoint: row.mount_point || null,
        level: null,
        members: [],
        status,
        reasons,
        removable: status === "ghost" && blockers.length === 0,
        blockers,
        duplicates: [],
      };
    });
}

/** Flags entries sharing a name (case-insensitive) — the symptom users see after recreating an array. */
export function markDuplicates(entries: VolumeEntry[]): VolumeEntry[] {
  const byName = new Map<string, VolumeEntry[]>();
  for (const e of entries) {
    const k = e.name.trim().toLowerCase();
    if (!k) continue;
    byName.set(k, [...(byName.get(k) || []), e]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const e of group) {
      e.duplicates = [...new Set([...e.duplicates, ...group.filter((x) => x !== e).map((x) => x.key)])];
      if (e.status === "ghost" && !e.reasons.includes("duplicate_name")) e.reasons.unshift("duplicate_name");
    }
  }
  return entries;
}

// ───────────────────────── sqlite access ─────────────────────────

type Db = {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: any[]): any[]; get(...p: any[]): any; run(...p: any[]): { changes: number | bigint } };
  close(): void;
};

async function openDb(file: string, readOnly: boolean): Promise<Db> {
  let mod: any;
  try {
    mod = await import("node:sqlite");
  } catch {
    throw new Error("this Node.js runtime has no built-in sqlite (needs Node 22.13+)");
  }
  const db = new mod.DatabaseSync(file, { readOnly });
  db.exec("PRAGMA busy_timeout = 5000");
  return db as Db;
}

function tableColumns(db: Db, table: string): string[] {
  return db.prepare(`PRAGMA table_info("${table}")`).all().map((c: any) => String(c.name));
}

const RAID_COLS = ["id", "name", "uuid", "path", "mount_point", "members"];
const DISK_COLS = ["id", "uuid", "mount_point"];

function hasCols(cols: string[], need: string[]) {
  return need.every((c) => cols.includes(c));
}

async function zimaosVersion(deps: StaleDeps): Promise<string | null> {
  try {
    const t = await (deps.readText ?? readText)("/etc/os-release");
    return t.match(/^VERSION_ID="?([^"\n]+)"?/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

// ───────────────────────── public API ─────────────────────────

export async function scanStaleVolumes(deps: StaleDeps = {}): Promise<StaleReport> {
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const db = await resolveDbPath(deps);
  const base: StaleReport = { available: false, db, zimaosVersion: await zimaosVersion(deps), schema: { raids: false, oDisk: false }, liveErrors: [], entries: [], ghosts: [], at };
  if (!fs.existsSync(db)) return { ...base, reason: `ZimaOS storage database not found (${db}). Ghost-volume repair needs the ZimaTools module running on ZimaOS 1.8+.` };
  let conn: Db;
  try {
    conn = await openDb(db, true);
  } catch (e: any) {
    return { ...base, reason: e?.message || String(e) };
  }
  let raids: RaidRow[] = [];
  let disks: DiskRow[] = [];
  try {
    const rc = tableColumns(conn, "raids");
    const dc = tableColumns(conn, "o_disk");
    base.schema = { raids: hasCols(rc, RAID_COLS), oDisk: hasCols(dc, DISK_COLS) };
    if (base.schema.raids) raids = conn.prepare(`SELECT * FROM raids ORDER BY id`).all();
    if (base.schema.oDisk) disks = conn.prepare(`SELECT * FROM o_disk ORDER BY id`).all();
  } finally {
    conn.close();
  }
  if (!base.schema.raids && !base.schema.oDisk) return { ...base, reason: "Unknown ZimaOS storage database schema: nothing is analysed or changed." };
  const live = await (deps.live ?? (() => readLiveState(deps)))();
  const entries = markDuplicates([...analyzeRaids(raids, live), ...analyzeDisks(disks, live)]);
  return { ...base, available: true, liveErrors: live.errors, entries, ghosts: entries.filter((e) => e.status === "ghost") };
}

export function backupRoot(deps: StaleDeps = {}) {
  return deps.backupDir ?? path.join(dataDir(), "storage-backups");
}

export interface RemovalManifest {
  id: string;
  at: string;
  db: string;
  dbCopy: string;
  zimaosVersion: string | null;
  entry: VolumeEntry;
  table: "raids" | "o_disk";
  action: "delete" | "soft_delete";
  row: Record<string, unknown>;
  restoredAt?: string;
}

export interface RemovalPreview {
  dryRun: boolean;
  entry: VolumeEntry;
  row: Record<string, unknown>;
  actions: string[];
  guarantees: string[];
  after: string[];
}

export class StaleRefused extends Error {}

const LS_UNIT = "zimaos-local-storage.service";

/** zimaos-local-storage keeps RAID state in memory and saves it back (GORM Save = update, or insert when the row is
 *  gone), so the row is changed while the service is stopped, then the service is started again. */
async function defaultService(action: "stop" | "start" | "is-active", exec: Exec = hostExec): Promise<boolean> {
  const r = await exec("systemctl", action === "is-active" ? ["is-active", "--quiet", LS_UNIT] : [action, LS_UNIT], { timeoutMs: 60_000 });
  return r.code === 0;
}

/** Stops zimaos-local-storage (if it runs), runs `fn`, then starts it again — even if `fn` throws. */
async function withStorageServiceStopped<T>(deps: StaleDeps, fn: () => T | Promise<T>): Promise<{ result: T; serviceRestarted: boolean; serviceWasActive: boolean }> {
  const svc = deps.service ?? ((a) => defaultService(a, deps.exec));
  const wasActive = await svc("is-active");
  if (wasActive && !(await svc("stop"))) throw new StaleRefused(`could not stop ${LS_UNIT}: nothing was changed`);
  let result: T;
  try {
    result = await fn();
  } finally {
    if (wasActive) await svc("start");
  }
  let restarted = !wasActive;
  if (wasActive) {
    for (let i = 0; i < 20 && !restarted; i++) {
      restarted = await svc("is-active");
      if (!restarted) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  return { result: result!, serviceRestarted: restarted, serviceWasActive: wasActive };
}

function stamp(d: Date) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "-");
}

function maskRow(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]));
}

/**
 * Preview (default) or remove ONE ghost entry. `uuid` must repeat the entry's UUID so a stale UI or a re-numbered
 * row can never hit another volume. Real removal needs confirm=true AND a fresh scan that still says removable.
 */
export async function removeStaleVolume(
  input: { key: string; uuid: string; confirm?: boolean; dryRun?: boolean },
  deps: StaleDeps = {},
): Promise<
  | RemovalPreview
  | { ok: true; backupId: string; dbCopy: string; removed: VolumeEntry; after: string[]; serviceRestarted: boolean; cameBack: boolean; warning?: string }
> {
  const report = await scanStaleVolumes(deps);
  if (!report.available) throw new StaleRefused(report.reason || "ghost-volume scan unavailable");
  const entry = report.entries.find((e) => e.key === input.key);
  if (!entry) throw new StaleRefused(`unknown entry ${input.key}`);
  if (normUuid(entry.uuid) !== normUuid(input.uuid) || !normUuid(input.uuid)) throw new StaleRefused("uuid does not match this entry: refresh the list and try again");
  if (entry.status !== "ghost") throw new StaleRefused(`${entry.name} is a live volume: nothing to remove`);
  if (!entry.removable) throw new StaleRefused(`refused: ${entry.blockers.join(", ")}`);

  const db = report.db!;
  let conn = await openDb(db, true);
  let row: Record<string, unknown>;
  let action: RemovalManifest["action"];
  try {
    row = maskRow(conn.prepare(`SELECT * FROM "${entry.table}" WHERE id = ?`).get(entry.id) || {});
    action = entry.table === "o_disk" && tableColumns(conn, "o_disk").includes("is_deleted") ? "soft_delete" : "delete";
  } finally {
    conn.close();
  }
  if (!row || normUuid(String(row.uuid || "")) !== normUuid(entry.uuid)) throw new StaleRefused("row changed since the scan: refresh and try again");

  const q = (v: unknown) => `'${String(v ?? "").replace(/'/g, "''")}'`;
  const byPath = entry.table === "raids";
  const sql =
    action === "delete"
      ? `DELETE FROM "${entry.table}" WHERE id = ${entry.id} AND uuid = ${q(row.uuid)}${byPath ? ` AND path IS ${row.path == null ? "NULL" : q(row.path)}` : ""}`
      : `UPDATE "o_disk" SET is_deleted = 1 WHERE id = ${entry.id} AND uuid = ${q(row.uuid)}`;
  const after = [
    "Reload the ZimaOS Storage page (Ctrl+F5). ZimaTools restarts the ZimaOS storage service itself, so a NAS reboot should not be needed.",
    "Nothing else changes: no RAID, disk, mount or file is touched.",
  ];
  const preview: RemovalPreview = {
    dryRun: true,
    entry,
    row,
    actions: [
      `Copy ${db} to ${path.join(backupRoot(deps), "<id>", "local-storage.db")} (consistent sqlite copy) and save this row in manifest.json`,
      `Stop ${LS_UNIT} for a few seconds`,
      sql,
      `Start ${LS_UNIT} again and check that the row did not come back`,
    ],
    guarantees: [
      "Only this one database row is changed; it is checked again just before the change.",
      "Refused if the volume is mounted, its UUID is present, or one of its disks still carries this array.",
      "Restore puts the exact row back from the backup.",
    ],
    after,
  };
  if (input.confirm !== true || input.dryRun === true) return preview;

  const now = (deps.now ?? (() => new Date()))();
  const id = `${stamp(now)}-${entry.kind}${entry.id}`;
  const dir = path.join(backupRoot(deps), id);
  ensurePrivateDir(dir);
  const dbCopy = path.join(dir, "local-storage.db");
  conn = await openDb(db, false);
  try {
    conn.exec(`VACUUM INTO '${dbCopy.replace(/'/g, "''")}'`);
    try {
      fs.chmodSync(dbCopy, 0o600);
    } catch {
      /* ignore */
    }
    const manifest: RemovalManifest = { id, at: now.toISOString(), db, dbCopy, zimaosVersion: report.zimaosVersion, entry, table: entry.table, action, row };
    writePrivateFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  } finally {
    conn.close();
  }

  const svc = await withStorageServiceStopped(deps, async () => {
    const c = await openDb(db, false);
    try {
      c.exec("BEGIN IMMEDIATE");
      try {
        // re-read under the lock: the service may have rewritten the row before it stopped
        const cur = c.prepare(`SELECT * FROM "${entry.table}" WHERE id = ?`).get(entry.id) as Record<string, unknown> | undefined;
        if (!cur || normUuid(String(cur.uuid || "")) !== normUuid(String(row.uuid)) || (byPath && String(cur.path ?? "") !== String(row.path ?? "")))
          throw new StaleRefused("row changed while ZimaOS was saving its state: nothing removed, refresh and try again");
        const res =
          action === "delete"
            ? byPath
              ? c.prepare(`DELETE FROM "raids" WHERE id = ? AND uuid = ? AND path IS ?`).run(entry.id, String(row.uuid), (row.path ?? null) as any)
              : c.prepare(`DELETE FROM "${entry.table}" WHERE id = ? AND uuid = ?`).run(entry.id, String(row.uuid))
            : c.prepare(`UPDATE "o_disk" SET is_deleted = 1 WHERE id = ? AND uuid = ?`).run(entry.id, String(row.uuid));
        if (Number(res.changes) !== 1) throw new StaleRefused(`expected to change 1 row, would change ${res.changes}: rolled back`);
        c.exec("COMMIT");
      } catch (e) {
        c.exec("ROLLBACK");
        throw e;
      }
    } finally {
      c.close();
    }
  });

  // Did ZimaOS put it back on start (it re-imports arrays from mdadm / .zimaos_storage.json at startup)?
  if (svc.serviceWasActive) await new Promise((r) => setTimeout(r, deps.settleMs ?? 8000));
  const check = await openDb(db, true);
  let cameBack = false;
  try {
    const rows = check.prepare(`SELECT * FROM "${entry.table}" WHERE uuid = ?`).all(String(row.uuid)) as Record<string, unknown>[];
    cameBack = rows.some((r) =>
      entry.table === "o_disk"
        ? !Number(r.is_deleted || 0)
        : Number(r.id) === entry.id || (String(r.path ?? "") === String(row.path ?? "") && String(r.path ?? "") !== ""),
    );
  } finally {
    check.close();
  }
  const warning = !svc.serviceRestarted
    ? `${LS_UNIT} did not come back after the change: restart the NAS.`
    : cameBack
      ? "ZimaOS added this entry back when its storage service started. Nothing else was changed; send the ZimaTools diagnostics so this case can be handled."
      : undefined;
  return { ok: true, backupId: id, dbCopy, removed: entry, after, serviceRestarted: svc.serviceRestarted, cameBack, warning };
}

export function listStaleBackups(deps: StaleDeps = {}): Array<Pick<RemovalManifest, "id" | "at" | "table" | "action" | "restoredAt"> & { name: string; uuid: string; key: string }> {
  const root = backupRoot(deps);
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort().reverse()) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(root, n, "manifest.json"), "utf8")) as RemovalManifest;
      out.push({ id: m.id, at: m.at, table: m.table, action: m.action, restoredAt: m.restoredAt, name: m.entry.name, uuid: m.entry.uuid, key: m.entry.key });
    } catch {
      /* not a manifest */
    }
  }
  return out;
}

/** Puts the saved row back (dry-run unless confirm=true). Refuses if another row now uses that id. */
export async function restoreStaleVolume(input: { backupId: string; confirm?: boolean }, deps: StaleDeps = {}) {
  if (!/^[0-9A-Za-z-]+$/.test(input.backupId)) throw new StaleRefused("invalid backup id");
  const file = path.join(backupRoot(deps), input.backupId, "manifest.json");
  let m: RemovalManifest;
  try {
    m = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new StaleRefused(`unknown backup ${input.backupId}`);
  }
  const db = await resolveDbPath(deps);
  if (path.resolve(db) !== path.resolve(m.db)) throw new StaleRefused(`backup was made for ${m.db}, current database is ${db}`);
  const cols = Object.keys(m.row);
  if (input.confirm === true) {
    const { result } = await withStorageServiceStopped(deps, () => restoreRow(m, file, db, cols, true, deps));
    return result;
  }
  return restoreRow(m, file, db, cols, false, deps);
}

async function restoreRow(m: RemovalManifest, file: string, db: string, cols: string[], confirm: boolean, deps: StaleDeps) {
  const input = { confirm };
  const conn = await openDb(db, input.confirm !== true);
  try {
    const current = conn.prepare(`SELECT * FROM "${m.table}" WHERE id = ?`).get(m.entry.id) as Record<string, unknown> | undefined;
    let action: string;
    if (m.action === "delete") {
      if (current && normUuid(String(current.uuid)) !== normUuid(String(m.row.uuid))) throw new StaleRefused(`id ${m.entry.id} is now used by another volume: restore refused (full copy kept at ${m.dbCopy})`);
      action = current ? "already present: nothing to do" : `INSERT row id ${m.entry.id} back into ${m.table}`;
    } else {
      if (!current) throw new StaleRefused(`row ${m.entry.id} no longer exists (full copy kept at ${m.dbCopy})`);
      action = Number(current.is_deleted || 0) ? `UPDATE o_disk SET is_deleted = ${Number(m.row.is_deleted || 0)} WHERE id = ${m.entry.id}` : "already active: nothing to do";
    }
    if (input.confirm !== true) return { dryRun: true, backupId: m.id, entry: m.entry, row: m.row, action, dbCopy: m.dbCopy };
    if (m.action === "delete" && !current) {
      const ph = cols.map(() => "?").join(", ");
      conn.prepare(`INSERT INTO "${m.table}" (${cols.map((c) => `"${c.replace(/"/g, "")}"`).join(", ")}) VALUES (${ph})`).run(...cols.map((c) => m.row[c] as any));
    } else if (m.action === "soft_delete" && Number(current?.is_deleted || 0)) {
      conn.prepare(`UPDATE "o_disk" SET is_deleted = ? WHERE id = ? AND uuid = ?`).run(Number(m.row.is_deleted || 0), m.entry.id, String(m.row.uuid));
    }
    const restoredAt = (deps.now ?? (() => new Date()))().toISOString();
    writePrivateFile(file, JSON.stringify({ ...m, restoredAt }, null, 2));
    return { ok: true, backupId: m.id, entry: m.entry, action, restoredAt };
  } finally {
    conn.close();
  }
}

/** Plain-language labels (EN) for reasons / blockers; the UI translates them. */
export const REASON_TEXT: Record<string, string> = {
  duplicate_name: "Another volume has the same name",
  uuid_missing: "Its RAID/filesystem UUID no longer exists on this NAS",
  md_missing: "Its md device no longer exists",
  path_reused: "Its md device now belongs to another (new) array",
  mount_point_reused: "Its folder is now used by another volume",
  members_absent: "None of its disks is connected",
  members_reused: "Its disks now belong to another array",
  no_uuid: "No UUID recorded: cannot be checked safely",
  uuid_present: "Its UUID is present: this volume is real",
  md_inactive: "Its md device exists but its state cannot be read",
  mounted: "It is mounted",
  mount_unverified: "Its folder is mounted and the device cannot be verified",
  member_disk_present: "A connected disk still belongs to this array",
  member_disk_unclassified: "A connected disk of this array cannot be identified",
  live_scan_failed: "The live disk scan failed",
  duplicate_uuid: "Another entry has the same RAID UUID and owns the running array",
  mount_point_shared: "Its folder is mounted by the real array (the other entry)",
  duplicate_uuid_ambiguous: "Several entries share this RAID UUID and the real one cannot be told apart",
  no_path: "No md device recorded: cannot be checked safely",
};

/** Builds a LiveState from a plain snapshot (fixtures, mock server). */
export function liveStateFromSnapshot(s: {
  mdByPath: Record<string, string | null>;
  byUuid: string[];
  mountinfo: string;
  lsblk: unknown;
  ok?: boolean;
  errors?: string[];
}): LiveState {
  const mdByPath = new Map<string, string | null>(Object.entries(s.mdByPath).map(([k, v]) => [k, v ? normUuid(v) : null]));
  const disks = parseLsblkDisks(JSON.stringify(s.lsblk));
  const fsUuids = new Set(s.byUuid.map(normUuid));
  for (const d of disks) for (const g of d.signatures) if (g.uuid && g.fstype !== "linux_raid_member") fsUuids.add(normUuid(g.uuid));
  return {
    ok: s.ok ?? true,
    errors: s.errors ?? [],
    mdUuids: new Set([...mdByPath.values()].filter((v): v is string => Boolean(v))),
    mdByPath,
    fsUuids,
    mounts: parseMountinfo(s.mountinfo),
    disks,
  };
}
