// Disk & RAID health for ZimaOS — read-only by design.
// Nothing here writes to a disk: smartctl is always run with `-n standby` (and never at all when
// `hdparm -C` reports standby), hdparm is only used with `-C` (CHECK POWER MODE, does not spin up).
import { readFile } from "node:fs/promises";
import { hostExec, mapLimit, which, type Exec } from "./exec.js";

// ───────────────────────── types ─────────────────────────

export type PowerState = "active/idle" | "standby" | "sleeping" | "unknown";
export type Severity = "info" | "warning" | "critical";

export interface BlockDisk {
  name: string;
  path: string;
  sizeBytes: number;
  model: string | null;
  transport: string | null;
  rotational: boolean;
  kind: "hdd" | "ssd" | "nvme" | "usb" | "other";
  mountpoints: string[];
  fstypes: string[];
}

export interface SmartAttribute {
  id: number;
  name: string;
  value: number | null;
  worst: number | null;
  threshold: number | null;
  raw: number | null;
  rawString: string | null;
  whenFailed: string | null;
  prefailure: boolean;
}

export interface SmartSummary {
  device: string;
  available: boolean;
  /** why SMART data is missing or partial */
  reason?: string;
  skipped?: "standby";
  /** device type passed to smartctl -d when auto-detection failed (USB bridges) */
  deviceType?: string;
  model: string | null;
  family: string | null;
  serial: string | null;
  firmware: string | null;
  protocol: string | null;
  capacityBytes: number | null;
  rotationRpm: number | null;
  passed: boolean | null;
  temperatureC: number | null;
  powerOnHours: number | null;
  powerCycles: number | null;
  ata?: {
    reallocated: number | null;
    pending: number | null;
    offlineUncorrectable: number | null;
    reportedUncorrect: number | null;
    udmaCrcErrors: number | null;
    failingNow: string[];
    failingAttributes: Array<{ id: number; name: string; value: number | null; threshold: number | null; raw: number | null }>;
    failedInPast: string[];
    errorLogCount: number | null;
  };
  nvme?: {
    criticalWarning: number | null;
    percentageUsed: number | null;
    availableSpare: number | null;
    availableSpareThreshold: number | null;
    mediaErrors: number | null;
    unsafeShutdowns: number | null;
    errorLogEntries: number | null;
  };
  exitStatus: number | null;
  exitFlags: string[];
  messages: string[];
  attributes?: SmartAttribute[];
}

export interface RaidMember {
  device: string;
  role: number | null;
  faulty: boolean;
  spare: boolean;
}

export interface RaidProgress {
  action: "recovery" | "resync" | "check" | "reshape" | "repair";
  percent: number | null;
  finishMinutes: number | null;
  speedKBps: number | null;
  /** DELAYED / PENDING */
  pending?: string;
}

export interface RaidArray {
  name: string;
  active: boolean;
  readOnly: boolean;
  level: string | null;
  members: RaidMember[];
  blocks: number | null;
  /** [n/m] : n expected devices, m working ; null for raid0/linear */
  expected: number | null;
  working: number | null;
  /** [UU_] */
  slots: string | null;
  degraded: boolean;
  missing: number;
  failed: string[];
  progress: RaidProgress | null;
  /** enriched from `mdadm --detail` when available */
  detail?: MdadmDetail;
}

export interface MdadmDetail {
  state: string | null;
  level: string | null;
  raidDevices: number | null;
  activeDevices: number | null;
  workingDevices: number | null;
  failedDevices: number | null;
  spareDevices: number | null;
  rebuildStatus: string | null;
  members: Array<{ number: number | null; raidDevice: number | null; state: string; device: string | null }>;
}

export interface MountUsage {
  source: string;
  fstype: string;
  mountpoint: string;
  sizeBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
  remote: boolean;
}

export interface Alert {
  severity: Severity;
  kind: "smart" | "temperature" | "sectors" | "wear" | "raid" | "space" | "tooling";
  target: string;
  message: string;
  value?: number | string;
  threshold?: number;
}

// ───────────────────────── parsers ─────────────────────────

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

const IGNORED_DISK = /^(loop|nbd|zram|ram|sr|fd|md|dm-|mmcblk\d+boot)/;

function asBool(v: unknown): boolean {
  return v === true || v === 1 || v === "1" || v === "true";
}

/** `lsblk -J -b -o NAME,TYPE,SIZE,MODEL,TRAN,ROTA,MOUNTPOINT,FSTYPE` → physical disks only. */
export function parseLsblk(json: string | object): BlockDisk[] {
  const data = typeof json === "string" ? JSON.parse(json) : json;
  const out: BlockDisk[] = [];
  const collect = (node: any, acc: { mounts: string[]; fs: string[] }) => {
    for (const mp of [node.mountpoint, ...(Array.isArray(node.mountpoints) ? node.mountpoints : [])]) {
      if (mp && !acc.mounts.includes(mp)) acc.mounts.push(mp);
    }
    if (node.fstype && !acc.fs.includes(node.fstype)) acc.fs.push(node.fstype);
    for (const ch of node.children || []) collect(ch, acc);
  };
  for (const dev of data?.blockdevices || []) {
    if (dev.type !== "disk") continue;
    const name = String(dev.name || "");
    const size = num(dev.size) ?? 0;
    if (!name || IGNORED_DISK.test(name) || size <= 0) continue;
    const acc = { mounts: [] as string[], fs: [] as string[] };
    collect(dev, acc);
    const tran = dev.tran ? String(dev.tran) : null;
    const rotational = asBool(dev.rota);
    const kind: BlockDisk["kind"] =
      tran === "usb" ? "usb" : tran === "nvme" || name.startsWith("nvme") ? "nvme" : rotational ? "hdd" : tran ? "ssd" : "other";
    out.push({
      name,
      path: `/dev/${name}`,
      sizeBytes: size,
      model: dev.model ? String(dev.model).trim() : null,
      transport: tran,
      rotational,
      kind,
      mountpoints: acc.mounts,
      fstypes: acc.fs,
    });
  }
  return out;
}

/** `hdparm -C /dev/sdX` (CHECK POWER MODE — does not wake the drive). */
export function parseHdparmC(text: string): PowerState {
  const m = /drive state is:\s*(.+)/i.exec(text || "");
  if (!m) return "unknown";
  const s = m[1].trim().toLowerCase();
  if (s.startsWith("standby")) return "standby";
  if (s.startsWith("sleeping")) return "sleeping";
  if (s.includes("active") || s.includes("idle")) return "active/idle";
  return "unknown";
}

const EXIT_FLAGS = [
  "command line did not parse",
  "device open failed or device in low-power mode",
  "SMART command failed or checksum error",
  "SMART status: DISK FAILING",
  "prefail attribute at or below threshold",
  "attribute was at or below threshold in the past",
  "device error log contains errors",
  "self-test log contains errors",
];

export function decodeSmartExit(code: number | null): string[] {
  if (code == null || code <= 0) return [];
  return EXIT_FLAGS.filter((_, bit) => (code & (1 << bit)) !== 0);
}

export function maskSerial(serial: unknown): string | null {
  if (typeof serial !== "string" || !serial.trim()) return null;
  const s = serial.trim();
  if (s === "REDACTED") return s;
  return s.length <= 4 ? "…" + s : "…" + s.slice(-4);
}

function ataRaw(table: any[], ids: number[]): number | null {
  for (const id of ids) {
    const a = table.find((x) => x?.id === id);
    if (!a) continue;
    // raw.value packs extra bytes for some attributes; the first number of raw.string is the count
    const str = a.raw?.string != null ? String(a.raw.string) : "";
    const m = /^\s*(\d+)/.exec(str);
    if (m) return Number(m[1]);
    return num(a.raw?.value);
  }
  return null;
}

const USB_BRIDGE_MSG = /(Unknown USB bridge|specify device type with the -d option|Unable to detect device type)/i;

/** Normalized value at or below its threshold (thresh 0 = "no threshold"), or WHEN_FAILED=now. */
export function attributeAtOrBelowThreshold(a: { when_failed?: unknown; value?: unknown; thresh?: unknown }): boolean {
  if (a?.when_failed === "now") return true;
  const value = num(a?.value);
  const thresh = num(a?.thresh);
  return value != null && thresh != null && thresh > 0 && value <= thresh;
}

/** `smartctl -a -j` → summary. Accepts the raw stdout (JSON) of smartctl 7.x. */
export function parseSmartctlJson(device: string, text: string, opts: { withAttributes?: boolean } = {}): SmartSummary {
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    return emptySmart(device, "smartctl output is not JSON (smartctl < 7.0?)");
  }
  const exitStatus = num(j?.smartctl?.exit_status);
  const messages: string[] = (j?.smartctl?.messages || []).map((m: any) => String(m?.string ?? "")).filter(Boolean);
  const base = emptySmart(device);
  base.exitStatus = exitStatus;
  base.exitFlags = decodeSmartExit(exitStatus);
  base.messages = messages;

  if (messages.some((m) => /Device is in (STANDBY|SLEEP)/i.test(m))) {
    return { ...base, skipped: "standby", reason: "drive is in standby; not woken up" };
  }
  const hasIdentity = Boolean(j?.model_name || j?.device?.protocol || j?.smart_status);
  if (!hasIdentity) {
    const usb = messages.some((m) => USB_BRIDGE_MSG.test(m));
    return { ...base, reason: usb ? "device type not detected (USB bridge or virtual device)" : messages[0] || "no SMART data" };
  }

  const table: any[] = j?.ata_smart_attributes?.table || [];
  const s: SmartSummary = {
    ...base,
    available: true,
    model: j.model_name ? String(j.model_name) : null,
    family: j.model_family ? String(j.model_family) : null,
    serial: maskSerial(j.serial_number),
    firmware: j.firmware_version ? String(j.firmware_version) : null,
    protocol: j.device?.protocol ? String(j.device.protocol) : null,
    capacityBytes: num(j.user_capacity?.bytes),
    rotationRpm: num(j.rotation_rate) || null,
    passed: typeof j.smart_status?.passed === "boolean" ? j.smart_status.passed : null,
    temperatureC: num(j.temperature?.current),
    powerOnHours: num(j.power_on_time?.hours),
    powerCycles: num(j.power_cycle_count),
    deviceType: j.device?.type ? String(j.device.type) : undefined,
  };
  if (table.length || j.device?.protocol === "ATA") {
    s.ata = {
      reallocated: ataRaw(table, [5]),
      pending: ataRaw(table, [197]),
      offlineUncorrectable: ataRaw(table, [198]),
      reportedUncorrect: ataRaw(table, [187]),
      udmaCrcErrors: ataRaw(table, [199]),
      failingNow: table.filter(attributeAtOrBelowThreshold).map((a) => String(a.name)),
      failingAttributes: table.filter(attributeAtOrBelowThreshold).map((a) => ({
        id: Number(a.id),
        name: String(a.name),
        value: num(a.value),
        threshold: num(a.thresh),
        raw: ataRaw([a], [Number(a.id)]),
      })),
      failedInPast: table.filter((a) => a?.when_failed === "past").map((a) => String(a.name)),
      errorLogCount: num(j.ata_smart_error_log?.summary?.count ?? j.ata_smart_error_log?.extended?.count),
    };
    if (s.temperatureC == null) s.temperatureC = ataRaw(table, [194, 190]);
  }
  const n = j.nvme_smart_health_information_log;
  if (n) {
    s.nvme = {
      criticalWarning: num(n.critical_warning),
      percentageUsed: num(n.percentage_used),
      availableSpare: num(n.available_spare),
      availableSpareThreshold: num(n.available_spare_threshold),
      mediaErrors: num(n.media_errors),
      unsafeShutdowns: num(n.unsafe_shutdowns),
      errorLogEntries: num(n.num_err_log_entries),
    };
    if (s.temperatureC == null) s.temperatureC = num(n.temperature);
    if (s.powerOnHours == null) s.powerOnHours = num(n.power_on_hours);
  }
  if (opts.withAttributes && table.length) {
    s.attributes = table.map((a) => ({
      id: Number(a.id),
      name: String(a.name),
      value: num(a.value),
      worst: num(a.worst),
      threshold: num(a.thresh),
      raw: num(a.raw?.value),
      rawString: a.raw?.string != null ? String(a.raw.string) : null,
      whenFailed: a.when_failed ? String(a.when_failed) : null,
      prefailure: Boolean(a.flags?.prefailure),
    }));
  }
  return s;
}

function emptySmart(device: string, reason?: string): SmartSummary {
  return {
    device,
    available: false,
    reason,
    model: null,
    family: null,
    serial: null,
    firmware: null,
    protocol: null,
    capacityBytes: null,
    rotationRpm: null,
    passed: null,
    temperatureC: null,
    powerOnHours: null,
    powerCycles: null,
    exitStatus: null,
    exitFlags: [],
    messages: [],
  };
}

/** /proc/mdstat → arrays. Handles degraded arrays, faulty/spare members and resync/recovery progress. */
export function parseMdstat(text: string): RaidArray[] {
  const lines = (text || "").split("\n");
  const arrays: RaidArray[] = [];
  let cur: RaidArray | null = null;
  for (const line of lines) {
    const head = /^(md\w+)\s*:\s*(active|inactive)\s*(.*)$/.exec(line);
    if (head) {
      let rest = head[3].trim();
      const readOnly = /\((auto-)?read-only\)/.test(rest);
      rest = rest.replace(/\((auto-)?read-only\)\s*/g, "").trim();
      const tokens = rest.split(/\s+/).filter(Boolean);
      let level: string | null = null;
      if (tokens[0] && !/\[\d+\]/.test(tokens[0])) level = tokens.shift()!;
      const members: RaidMember[] = tokens.map((tok) => {
        const m = /^([^\[]+)\[(\d+)\]((?:\([A-Z]\))*)$/.exec(tok);
        if (!m) return { device: tok, role: null, faulty: false, spare: false };
        return { device: m[1], role: Number(m[2]), faulty: m[3].includes("(F)"), spare: m[3].includes("(S)") };
      });
      cur = {
        name: head[1],
        active: head[2] === "active",
        readOnly,
        level,
        members: members.sort((a, b) => (a.role ?? 99) - (b.role ?? 99)),
        blocks: null,
        expected: null,
        working: null,
        slots: null,
        degraded: false,
        missing: 0,
        failed: members.filter((m) => m.faulty).map((m) => m.device),
        progress: null,
      };
      arrays.push(cur);
      continue;
    }
    if (!cur) continue;
    const blocks = /^\s+(\d+)\s+blocks/.exec(line);
    if (blocks) {
      cur.blocks = Number(blocks[1]);
      const counts = /\[(\d+)\/(\d+)\]\s*\[([U_]+)\]/.exec(line);
      if (counts) {
        cur.expected = Number(counts[1]);
        cur.working = Number(counts[2]);
        cur.slots = counts[3];
        cur.missing = Math.max(0, cur.expected - cur.working);
      }
      continue;
    }
    const prog = /(recovery|resync|check|reshape|repair)\s*=\s*([\d.]+)%.*?(?:finish=([\d.]+)min)?\s*(?:speed=(\d+)K\/sec)?\s*$/.exec(line);
    if (prog) {
      cur.progress = {
        action: prog[1] as RaidProgress["action"],
        percent: Number(prog[2]),
        finishMinutes: prog[3] ? Number(prog[3]) : null,
        speedKBps: prog[4] ? Number(prog[4]) : null,
      };
      continue;
    }
    const pend = /(recovery|resync|check|reshape|repair)\s*=\s*(DELAYED|PENDING)/.exec(line);
    if (pend) cur.progress = { action: pend[1] as RaidProgress["action"], percent: null, finishMinutes: null, speedKBps: null, pending: pend[2] };
  }
  for (const a of arrays) {
    a.degraded = a.missing > 0 || (a.slots?.includes("_") ?? false) || a.failed.length > 0;
  }
  return arrays;
}

/** `mdadm --detail /dev/mdX` (read-only query). */
export function parseMdadmDetail(text: string): MdadmDetail {
  const field = (label: string): string | null => {
    const m = new RegExp(`^\\s*${label}\\s*:\\s*(.+)$`, "m").exec(text || "");
    return m ? m[1].trim() : null;
  };
  const members: MdadmDetail["members"] = [];
  const tableStart = (text || "").search(/^\s*Number\s+Major\s+Minor\s+RaidDevice\s+State/m);
  if (tableStart >= 0) {
    for (const line of text.slice(tableStart).split("\n").slice(1)) {
      const t = line.trim();
      if (!t) continue;
      const cols = t.split(/\s+/);
      // "0 8 0 0 active sync /dev/sda" | "- 0 0 1 removed"
      if (cols.length < 5 || !/^(\d+|-)$/.test(cols[0])) continue;
      const dev = cols[cols.length - 1].startsWith("/dev/") ? cols[cols.length - 1] : null;
      const state = cols.slice(4, dev ? -1 : undefined).join(" ");
      members.push({ number: num(cols[0]), raidDevice: num(cols[3]), state, device: dev });
    }
  }
  return {
    state: field("State"),
    level: field("Raid Level"),
    raidDevices: num(field("Raid Devices")),
    activeDevices: num(field("Active Devices")),
    workingDevices: num(field("Working Devices")),
    failedDevices: num(field("Failed Devices")),
    spareDevices: num(field("Spare Devices")),
    rebuildStatus: field("Rebuild Status") ?? field("Resync Status") ?? field("Check Status") ?? field("Reshape Status"),
    members,
  };
}

const PSEUDO_FS = new Set([
  "tmpfs", "devtmpfs", "overlay", "overlayfs", "squashfs", "proc", "sysfs", "cgroup", "cgroup2", "efivarfs",
  "ramfs", "nsfs", "devpts", "mqueue", "autofs", "debugfs", "tracefs", "securityfs", "pstore", "bpf",
  "configfs", "fusectl", "hugetlbfs", "binfmt_misc", "rpc_pipefs", "nfsd", "fuse.lxcfs", "fuse.portal",
]);
const REMOTE_FS = /^(nfs\d?|cifs|smb3?|fuse\.(rclone|sshfs|s3fs|gcsfuse)|9p|davfs)$/;

/** `df -B1 -P -T` → real filesystems (pseudo filesystems and duplicates removed). */
export function parseDf(text: string): MountUsage[] {
  const out: MountUsage[] = [];
  const seen = new Set<string>();
  for (const line of (text || "").split("\n").slice(1)) {
    const m = /^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    const [, source, fstype, size, used, avail, , mountpoint] = m;
    if (PSEUDO_FS.has(fstype) || Number(size) === 0) continue;
    if (mountpoint.startsWith("/run/credentials") || mountpoint.startsWith("/sys") || mountpoint.startsWith("/proc")) continue;
    const key = `${source}|${size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const sizeBytes = Number(size);
    const usedBytes = Number(used);
    const availableBytes = Number(avail);
    // df's own rounding: used / (used + avail)
    const denom = usedBytes + availableBytes;
    out.push({
      source,
      fstype,
      mountpoint,
      sizeBytes,
      usedBytes,
      availableBytes,
      usedPercent: denom > 0 ? Math.round((usedBytes / denom) * 1000) / 10 : 0,
      remote: REMOTE_FS.test(fstype) || source.includes(":/"),
    });
  }
  return out;
}

// ───────────────────────── alerts ─────────────────────────

export interface AlertThresholds {
  hddTempWarn: number;
  hddTempCrit: number;
  ssdTempWarn: number;
  ssdTempCrit: number;
  reallocatedWarn: number;
  reallocatedCrit: number;
  pendingWarn: number;
  pendingCrit: number;
  nvmeWearWarn: number;
  nvmeWearCrit: number;
  spaceWarn: number;
  spaceCrit: number;
}

export const DEFAULT_THRESHOLDS: AlertThresholds = {
  hddTempWarn: 50,
  hddTempCrit: 60,
  ssdTempWarn: 70,
  ssdTempCrit: 80,
  reallocatedWarn: 1,
  reallocatedCrit: 50,
  pendingWarn: 1,
  pendingCrit: 10,
  nvmeWearWarn: 80,
  nvmeWearCrit: 95,
  spaceWarn: 85,
  spaceCrit: 95,
};

const ENV_KEYS: Record<keyof AlertThresholds, string> = {
  hddTempWarn: "ZIMATOOLS_ALERT_HDD_TEMP_WARN",
  hddTempCrit: "ZIMATOOLS_ALERT_HDD_TEMP_CRIT",
  ssdTempWarn: "ZIMATOOLS_ALERT_SSD_TEMP_WARN",
  ssdTempCrit: "ZIMATOOLS_ALERT_SSD_TEMP_CRIT",
  reallocatedWarn: "ZIMATOOLS_ALERT_REALLOCATED_WARN",
  reallocatedCrit: "ZIMATOOLS_ALERT_REALLOCATED_CRIT",
  pendingWarn: "ZIMATOOLS_ALERT_PENDING_WARN",
  pendingCrit: "ZIMATOOLS_ALERT_PENDING_CRIT",
  nvmeWearWarn: "ZIMATOOLS_ALERT_NVME_WEAR_WARN",
  nvmeWearCrit: "ZIMATOOLS_ALERT_NVME_WEAR_CRIT",
  spaceWarn: "ZIMATOOLS_ALERT_SPACE_WARN",
  spaceCrit: "ZIMATOOLS_ALERT_SPACE_CRIT",
};

export function thresholdsFromEnv(env: NodeJS.ProcessEnv = process.env): AlertThresholds {
  const t = { ...DEFAULT_THRESHOLDS };
  for (const [k, envKey] of Object.entries(ENV_KEYS) as Array<[keyof AlertThresholds, string]>) {
    const v = num(env[envKey]);
    if (v != null && v >= 0) t[k] = v;
  }
  return t;
}

export type DiskHealthStatus = "ok" | "warning" | "failing" | "unknown" | "standby";

export function diskHealthStatus(smart: SmartSummary | null | undefined): DiskHealthStatus {
  if (!smart) return "unknown";
  if (smart.skipped === "standby") return "standby";
  if (!smart.available) return "unknown";
  const a = smart.ata;
  const failingAttr = Boolean(a?.failingNow.length);
  const exitFailing =
    smart.exitFlags.includes(EXIT_FLAGS[3]) || // DISK FAILING
    smart.exitFlags.includes(EXIT_FLAGS[4]); // prefail attribute at or below threshold
  const nvmeFailing =
    Boolean(smart.nvme?.criticalWarning) ||
    (smart.nvme?.availableSpare != null &&
      smart.nvme.availableSpareThreshold != null &&
      smart.nvme.availableSpare <= smart.nvme.availableSpareThreshold);
  // Overall SMART "passed" can still be true for an old-age attribute at threshold (e.g. End-to-End_Error).
  if (smart.passed === false || failingAttr || exitFailing || nvmeFailing) return "failing";
  const badSectors =
    (a?.reallocated ?? 0) > 0 || (a?.pending ?? 0) > 0 || (a?.offlineUncorrectable ?? 0) > 0;
  if (badSectors || Boolean(smart.nvme?.mediaErrors)) return "warning";
  return "ok";
}

export interface MemberRisk {
  device: string;
  status: "failing" | "warning";
  reason: string;
}

/** RAID members whose SMART status is failing or has bad sectors. */
export function raidMemberRisks(
  arr: { members: RaidMember[]; level?: string | null },
  disks: Array<{ disk: Pick<BlockDisk, "name" | "path">; smart: SmartSummary | null }>,
): MemberRisk[] {
  const out: MemberRisk[] = [];
  for (const m of arr.members) {
    const row = disks.find((d) => d.disk.name === m.device || d.disk.path === `/dev/${m.device}` || d.disk.path === m.device);
    const st = diskHealthStatus(row?.smart ?? null);
    if (st !== "failing" && st !== "warning") continue;
    const a = row?.smart?.ata;
    let reason = "";
    if (a?.failingNow.length) reason = a.failingNow.join(", ");
    else if (st === "failing" && row?.smart?.passed === false) reason = "SMART overall health FAILING";
    else {
      const bits: string[] = [];
      if ((a?.reallocated ?? 0) > 0) bits.push(`${a!.reallocated} reallocated`);
      if ((a?.pending ?? 0) > 0) bits.push(`${a!.pending} pending`);
      if ((a?.offlineUncorrectable ?? 0) > 0) bits.push(`${a!.offlineUncorrectable} uncorrectable`);
      if (row?.smart?.nvme?.mediaErrors) bits.push(`${row.smart.nvme.mediaErrors} media errors`);
      reason = bits.join(", ") || "bad sectors";
    }
    out.push({ device: m.device, status: st, reason });
  }
  return out;
}

export function evaluateAlerts(
  input: { disks: Array<{ disk: BlockDisk; smart: SmartSummary | null }>; arrays: RaidArray[]; mounts: MountUsage[] },
  t: AlertThresholds = DEFAULT_THRESHOLDS,
): Alert[] {
  const alerts: Alert[] = [];
  const push = (a: Alert) => alerts.push(a);

  for (const { disk, smart } of input.disks) {
    if (!smart || !smart.available) continue;
    const target = disk.name;
    if (smart.passed === false || smart.exitFlags.includes(EXIT_FLAGS[3])) {
      push({ severity: "critical", kind: "smart", target, message: "SMART overall health: FAILING — back up this disk now" });
    }
    if (smart.ata?.failingNow.length) {
      push({ severity: "critical", kind: "smart", target, message: `Attributes at/below threshold now: ${smart.ata.failingNow.join(", ")}` });
    }
    const isFlash = disk.kind === "nvme" || disk.kind === "ssd";
    const tw = isFlash ? t.ssdTempWarn : t.hddTempWarn;
    const tc = isFlash ? t.ssdTempCrit : t.hddTempCrit;
    if (smart.temperatureC != null) {
      if (smart.temperatureC >= tc) push({ severity: "critical", kind: "temperature", target, message: `Temperature ${smart.temperatureC} °C`, value: smart.temperatureC, threshold: tc });
      else if (smart.temperatureC >= tw) push({ severity: "warning", kind: "temperature", target, message: `Temperature ${smart.temperatureC} °C`, value: smart.temperatureC, threshold: tw });
    }
    const a = smart.ata;
    if (a) {
      if (a.reallocated != null && a.reallocated >= t.reallocatedWarn) {
        const crit = a.reallocated >= t.reallocatedCrit;
        push({ severity: crit ? "critical" : "warning", kind: "sectors", target, message: `${a.reallocated} reallocated sectors`, value: a.reallocated, threshold: crit ? t.reallocatedCrit : t.reallocatedWarn });
      }
      if (a.pending != null && a.pending >= t.pendingWarn) {
        const crit = a.pending >= t.pendingCrit;
        push({ severity: crit ? "critical" : "warning", kind: "sectors", target, message: `${a.pending} pending (unstable) sectors`, value: a.pending, threshold: crit ? t.pendingCrit : t.pendingWarn });
      }
      if (a.offlineUncorrectable != null && a.offlineUncorrectable > 0) {
        push({ severity: "warning", kind: "sectors", target, message: `${a.offlineUncorrectable} offline uncorrectable sectors`, value: a.offlineUncorrectable });
      }
      if (a.udmaCrcErrors != null && a.udmaCrcErrors > 0) {
        push({ severity: "info", kind: "smart", target, message: `${a.udmaCrcErrors} UDMA CRC errors (often a cable or backplane issue)`, value: a.udmaCrcErrors });
      }
      if (a.failedInPast.length) {
        push({ severity: "info", kind: "smart", target, message: `Attributes were below threshold in the past: ${a.failedInPast.join(", ")}` });
      }
    }
    const n = smart.nvme;
    if (n) {
      if (n.criticalWarning) push({ severity: "critical", kind: "smart", target, message: `NVMe critical warning flags: 0x${n.criticalWarning.toString(16)}`, value: n.criticalWarning });
      if (n.availableSpare != null && n.availableSpareThreshold != null && n.availableSpare <= n.availableSpareThreshold) {
        push({ severity: "critical", kind: "wear", target, message: `Available spare ${n.availableSpare}% (threshold ${n.availableSpareThreshold}%)`, value: n.availableSpare, threshold: n.availableSpareThreshold });
      }
      if (n.percentageUsed != null && n.percentageUsed >= t.nvmeWearWarn) {
        const crit = n.percentageUsed >= t.nvmeWearCrit;
        push({ severity: crit ? "critical" : "warning", kind: "wear", target, message: `Endurance used ${n.percentageUsed}%`, value: n.percentageUsed, threshold: crit ? t.nvmeWearCrit : t.nvmeWearWarn });
      }
      if (n.mediaErrors) push({ severity: "warning", kind: "smart", target, message: `${n.mediaErrors} media/data integrity errors`, value: n.mediaErrors });
    }
  }

  for (const arr of input.arrays) {
    const target = arr.name;
    if (!arr.active) push({ severity: "critical", kind: "raid", target, message: "RAID array is inactive" });
    if (arr.failed.length) push({ severity: "critical", kind: "raid", target, message: `Failed member(s): ${arr.failed.join(", ")}` });
    if (arr.missing > 0) push({ severity: "critical", kind: "raid", target, message: `Degraded: ${arr.missing} of ${arr.expected} member(s) missing [${arr.slots}]`, value: arr.missing });
    else if (arr.degraded && !arr.failed.length) push({ severity: "critical", kind: "raid", target, message: `Degraded [${arr.slots ?? "?"}]` });
    if (arr.progress) {
      const p = arr.progress;
      const pct = p.percent != null ? ` ${p.percent}%` : p.pending ? ` (${p.pending})` : "";
      const eta = p.finishMinutes != null ? `, ~${Math.round(p.finishMinutes)} min left` : "";
      push({ severity: p.action === "check" ? "info" : "warning", kind: "raid", target, message: `${p.action}${pct}${eta}` });
    }
    const risks = raidMemberRisks(arr, input.disks);
    if (risks.length) {
      const noRedundancy = /^(raid0|linear)$/i.test(arr.level || "");
      const failing = risks.some((r) => r.status === "failing");
      const names = risks.map((r) => (r.reason ? `${r.device} (${r.reason})` : r.device)).join(", ");
      const extra = noRedundancy ? " — this array has no redundancy" : "";
      push({
        severity: failing || noRedundancy ? "critical" : "warning",
        kind: "raid",
        target,
        message: `Member(s) at risk: ${names}${extra}`,
      });
    }
  }

  for (const m of input.mounts) {
    if (m.remote) continue;
    if (m.usedPercent >= t.spaceCrit) push({ severity: "critical", kind: "space", target: m.mountpoint, message: `${m.usedPercent}% used`, value: m.usedPercent, threshold: t.spaceCrit });
    else if (m.usedPercent >= t.spaceWarn) push({ severity: "warning", kind: "space", target: m.mountpoint, message: `${m.usedPercent}% used`, value: m.usedPercent, threshold: t.spaceWarn });
  }

  const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

// ───────────────────────── collectors ─────────────────────────

export interface DiskDeps {
  exec?: Exec;
  readText?: (path: string) => Promise<string>;
  now?: () => number;
}

const readText = (p: string) => readFile(p, "utf8");

export async function listDisks(deps: DiskDeps = {}): Promise<{ disks: BlockDisk[]; error?: string }> {
  const exec = deps.exec ?? hostExec;
  // MOUNTPOINTS (util-linux ≥ 2.37) lists every mount of a partition; older lsblk only has MOUNTPOINT
  let r = await exec("lsblk", ["-J", "-b", "-o", "NAME,TYPE,SIZE,MODEL,TRAN,ROTA,MOUNTPOINTS,FSTYPE", "-e", "7"], { timeoutMs: 8000 });
  if (!r.missing && r.code !== 0) r = await exec("lsblk", ["-J", "-b", "-o", "NAME,TYPE,SIZE,MODEL,TRAN,ROTA,MOUNTPOINT,FSTYPE", "-e", "7"], { timeoutMs: 8000 });
  if (r.missing) return { disks: [], error: "lsblk not found" };
  if (r.code !== 0) return { disks: [], error: (r.stderr || "lsblk failed").trim() };
  try {
    return { disks: parseLsblk(r.stdout) };
  } catch (e: any) {
    return { disks: [], error: `lsblk: ${e?.message || e}` };
  }
}

export async function powerState(disk: BlockDisk, deps: DiskDeps = {}): Promise<{ state: PowerState; source: "hdparm" | "n/a"; error?: string }> {
  if (disk.kind === "nvme") return { state: "unknown", source: "n/a" };
  const exec = deps.exec ?? hostExec;
  const r = await exec("hdparm", ["-C", disk.path], { timeoutMs: 8000 });
  if (r.missing) return { state: "unknown", source: "n/a", error: "hdparm not found" };
  return { state: parseHdparmC(`${r.stdout}\n${r.stderr}`), source: "hdparm" };
}

const smartCache = new Map<string, { at: number; summary: SmartSummary }>();

export function smartCacheTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = num(env.ZIMATOOLS_SMART_CACHE_SEC);
  return (v != null && v >= 0 ? v : 300) * 1000;
}

/**
 * SMART of one disk without waking it: if hdparm says standby we do not call smartctl at all
 * (the last cached result is returned, flagged `skipped: "standby"`); otherwise smartctl runs with
 * `-n standby` as a second guard. USB bridges that smartctl cannot auto-detect are retried with `-d sat`.
 */
export async function readSmart(
  disk: BlockDisk,
  opts: { power?: PowerState; withAttributes?: boolean; maxAgeMs?: number } = {},
  deps: DiskDeps = {},
): Promise<SmartSummary> {
  const exec = deps.exec ?? hostExec;
  const now = deps.now ?? Date.now;
  const maxAge = opts.maxAgeMs ?? smartCacheTtlMs();
  const cached = smartCache.get(disk.name);
  if (opts.power === "standby" || opts.power === "sleeping") {
    const prev = cached?.summary;
    return prev
      ? { ...prev, skipped: "standby", reason: `drive is in ${opts.power}; showing data from ${new Date(cached!.at).toISOString()}` }
      : { ...emptySmart(disk.path, `drive is in ${opts.power}; not woken up`), skipped: "standby" };
  }
  if (cached && !opts.withAttributes && now() - cached.at < maxAge) return cached.summary;

  const run = (extra: string[]) => exec("smartctl", ["-n", "standby", ...extra, "-a", "-j", disk.path], { timeoutMs: 20_000 });
  let r = await run([]);
  if (r.missing) return emptySmart(disk.path, "smartctl not found (install smartmontools)");
  let s = parseSmartctlJson(disk.path, r.stdout, { withAttributes: opts.withAttributes });
  if (!s.available && !s.skipped && (disk.kind === "usb" || s.messages.some((m) => USB_BRIDGE_MSG.test(m)))) {
    r = await run(["-d", "sat"]);
    const retry = parseSmartctlJson(disk.path, r.stdout, { withAttributes: opts.withAttributes });
    if (retry.available || retry.skipped) s = { ...retry, deviceType: "sat" };
    else s.reason = "USB bridge does not pass SMART through (tried -d sat)";
  }
  if (s.available) smartCache.set(disk.name, { at: now(), summary: { ...s, attributes: undefined } });
  if (s.skipped && cached) return { ...cached.summary, skipped: "standby", reason: s.reason };
  return s;
}

export async function readRaid(deps: DiskDeps = {}): Promise<{ arrays: RaidArray[]; error?: string; mdadm: boolean }> {
  const read = deps.readText ?? readText;
  const exec = deps.exec ?? hostExec;
  let text = "";
  try {
    text = await read("/proc/mdstat");
  } catch {
    return { arrays: [], mdadm: false }; // no md RAID support on this host
  }
  const arrays = parseMdstat(text);
  const hasMdadm = deps.exec ? true : Boolean(which("mdadm"));
  if (hasMdadm) {
    await mapLimit(arrays, 4, async (a) => {
      const r = await exec("mdadm", ["--detail", `/dev/${a.name}`], { timeoutMs: 8000 });
      if (r.code === 0 && r.stdout) a.detail = parseMdadmDetail(r.stdout);
    });
  }
  return { arrays, mdadm: hasMdadm };
}

export async function readMounts(deps: DiskDeps = {}): Promise<{ mounts: MountUsage[]; error?: string }> {
  const exec = deps.exec ?? hostExec;
  const r = await exec("df", ["-B1", "-P", "-T"], { timeoutMs: 10_000 });
  if (r.missing) return { mounts: [], error: "df not found" };
  if (r.timedOut) return { mounts: [], error: "df timed out (a network mount is not responding)" };
  // df exits 1 when one mount fails but still prints the others
  return { mounts: parseDf(r.stdout), error: r.code !== 0 && r.stderr ? r.stderr.trim().split("\n")[0] : undefined };
}

export interface DiskReport {
  at: string;
  tools: { smartctl: boolean; hdparm: boolean; mdadm: boolean; lsblk: boolean };
  disks: Array<BlockDisk & { power: PowerState; smart: SmartSummary | null; raid: string | null }>;
  arrays: RaidArray[];
  mounts: MountUsage[];
  alerts: Alert[];
  thresholds: AlertThresholds;
  errors: string[];
}

export async function collectDiskReport(deps: DiskDeps = {}, opts: { smart?: boolean } = {}): Promise<DiskReport> {
  const withSmart = opts.smart !== false;
  const tools = deps.exec
    ? { smartctl: true, hdparm: true, mdadm: true, lsblk: true }
    : { smartctl: Boolean(which("smartctl")), hdparm: Boolean(which("hdparm")), mdadm: Boolean(which("mdadm")), lsblk: Boolean(which("lsblk")) };
  const errors: string[] = [];
  const [{ disks, error: lsErr }, raid, usage] = await Promise.all([listDisks(deps), readRaid(deps), readMounts(deps)]);
  if (lsErr) errors.push(lsErr);
  if (raid.error) errors.push(raid.error);
  if (usage.error) errors.push(usage.error);
  const memberOf = new Map<string, string>();
  for (const a of raid.arrays) for (const m of a.members) memberOf.set(m.device, a.name);
  const rows = await mapLimit(disks, 3, async (disk) => {
    const p = await powerState(disk, deps);
    const smart = withSmart ? await readSmart(disk, { power: p.state }, deps) : null;
    return { ...disk, power: p.state, smart, raid: memberOf.get(disk.name) ?? null };
  });
  const thresholds = thresholdsFromEnv();
  const alerts = evaluateAlerts({ disks: rows.map((r) => ({ disk: r, smart: r.smart })), arrays: raid.arrays, mounts: usage.mounts }, thresholds);
  if (withSmart && !tools.smartctl) alerts.push({ severity: "info", kind: "tooling", target: "smartctl", message: "smartctl not found: SMART health unavailable" });
  return { at: new Date((deps.now ?? Date.now)()).toISOString(), tools, disks: rows, arrays: raid.arrays, mounts: usage.mounts, alerts, thresholds, errors };
}

/** Validates a user-supplied device name against the real disk list (never a free path). */
export function resolveDisk(disks: BlockDisk[], input: string): BlockDisk | null {
  const name = String(input || "").trim().replace(/^\/dev\//, "");
  if (!/^[a-zA-Z0-9]+$/.test(name)) return null;
  return disks.find((d) => d.name === name) ?? null;
}
