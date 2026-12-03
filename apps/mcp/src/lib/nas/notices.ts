import type { Alert, BlockDisk, DiskHealthStatus, RaidArray, SmartSummary, MountUsage } from "./disks.js";
import { diskHealthStatus } from "./disks.js";

export type NoticeSeverity = "critical" | "warning";

export interface NoticePhrase {
  key: string;
  vars?: Record<string, string | number>;
}

/** A plain-language storage warning for the home page (and MCP / REST). */
export interface StorageNotice {
  id: string;
  severity: NoticeSeverity;
  disk: string | null;
  model: string | null;
  volume: string | null;
  mount: string | null;
  usedBytes: number | null;
  problems: NoticePhrase[];
  risk: NoticePhrase;
  action: NoticePhrase;
  /** English sentences, already interpolated — handy for MCP and tests. */
  problemText: string;
  riskText: string;
  actionText: string;
}

export function formatSize(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 1;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function renderPhrase(p: NoticePhrase): string {
  let out = p.key;
  if (p.vars) for (const [k, v] of Object.entries(p.vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
}

function shortName(device: string): string {
  return device.replace(/^\/dev\//, "");
}

/** Prefer a human mount (/media/X) over hidden ZimaOS bind mounts. */
export function displayMount(mounts: MountUsage[], sources: string[]): MountUsage | null {
  const src = new Set(sources.map(shortName));
  const hits = mounts.filter((m) => src.has(shortName(m.source)) || sources.some((s) => m.source === s || m.source.startsWith(s + "p")));
  if (!hits.length) return null;
  const score = (m: MountUsage) => {
    const p = m.mountpoint;
    if (p.includes("/.media/") || p.includes("casaos_data")) return 0;
    if (p.startsWith("/media/")) return 3;
    if (p.startsWith("/DATA") && !p.includes("/.")) return 2;
    return 1;
  };
  return hits.slice().sort((a, b) => score(b) - score(a) || a.mountpoint.localeCompare(b.mountpoint))[0];
}

const KNOWN_UNRELIABLE = /ST[0-9]+DM00[1-3]|ST[0-9]+DM000/;

function attrProblem(a: { id: number; name: string; raw: number | null }): NoticePhrase {
  const n = a.raw ?? "—";
  const name = a.name.replace(/_/g, " ");
  if (a.id === 184 || /end-to-end/i.test(a.name)) {
    return { key: "Attribute 184 is below its threshold: {n} internal data transfer errors.", vars: { n, name } };
  }
  if (a.id === 5 || /reallocated/i.test(a.name)) {
    return { key: "This disk has {n} reallocated sectors.", vars: { n } };
  }
  if (a.id === 197 || /pending/i.test(a.name)) {
    return { key: "This disk has {n} pending (unstable) sectors that could not be read.", vars: { n } };
  }
  if (a.id === 198 || /uncorrectable/i.test(a.name)) {
    return { key: "This disk has {n} uncorrectable sectors.", vars: { n } };
  }
  if (a.id === 187 || /reported_uncorrect/i.test(a.name)) {
    return { key: "This disk has reported {n} uncorrectable read errors.", vars: { n } };
  }
  return { key: "Attribute {id} ({name}) is at or below its threshold.", vars: { id: a.id, name } };
}

export interface NoticeDisk {
  name: string;
  path?: string;
  model: string | null;
  raid: string | null;
  mountpoints: string[];
  status?: DiskHealthStatus;
  smart: SmartSummary | null;
}

export function buildStorageNotices(input: {
  disks: NoticeDisk[] | Array<BlockDisk & { raid?: string | null; smart?: SmartSummary | null; status?: DiskHealthStatus }>;
  arrays: Array<Pick<RaidArray, "name" | "level" | "degraded" | "missing" | "failed" | "members" | "active">>;
  mounts: MountUsage[];
}): StorageNotice[] {
  const disks: NoticeDisk[] = input.disks.map((d) => ({
    name: "name" in d && d.name ? d.name : shortName((d as NoticeDisk).path || ""),
    path: (d as NoticeDisk).path,
    model: d.model ?? d.smart?.model ?? null,
    raid: d.raid ?? null,
    mountpoints: d.mountpoints ?? [],
    status: d.status ?? diskHealthStatus(d.smart ?? null),
    smart: d.smart ?? null,
  }));
  const notices: StorageNotice[] = [];
  const volumesWithDiskNotice = new Set<string>();

  const volumeOf = (disk: NoticeDisk) => {
    const arr = input.arrays.find((a) => a.name === disk.raid || a.members.some((m) => m.device === disk.name));
    const sources = arr ? [`/dev/${arr.name}`, `/dev/${arr.name}`] : [`/dev/${disk.name}`, disk.path].filter(Boolean) as string[];
    const mount = displayMount(input.mounts, sources);
    return { arr, mount };
  };

  const riskFor = (disk: NoticeDisk, arr: ReturnType<typeof volumeOf>["arr"], mount: MountUsage | null, _failing: boolean): NoticePhrase => {
    const vol = arr?.name ?? disk.raid;
    const path = mount?.mountpoint ?? (disk.mountpoints.filter((p) => !p.includes("/.media/") && !p.includes("casaos_data"))[0] ?? null);
    const used = formatSize(mount?.usedBytes);
    const vars: Record<string, string | number> = {
      volume: vol || "this volume",
      mount: path || "this volume",
      used: used || "",
    };
    const level = (arr?.level || "").toLowerCase();
    if (level === "raid0" || level === "linear") {
      return used
        ? { key: "RAID 0, no redundancy: if this disk fails, everything on {mount} ({used} used) is lost.", vars }
        : { key: "RAID 0, no redundancy: if this disk fails, everything on {mount} is lost.", vars };
    }
    if (arr && (arr.degraded || !arr.active)) {
      const kind = (arr.level || "RAID").toUpperCase();
      return { key: "{kind} array {volume} is degraded: there is no remaining fault tolerance. Another failure would lose {mount}.", vars: { ...vars, kind } };
    }
    if (level === "raid1" || level === "raid10") {
      return { key: "This disk is mirrored in {volume} ({mount}). Data remains available on the other member, but you should replace it.", vars };
    }
    if (level.startsWith("raid")) {
      return { key: "This disk is in {kind} {volume} ({mount}). The array can still survive one failure, but you should replace the disk soon.", vars: { ...vars, kind: level.toUpperCase() } };
    }
    if (path) {
      return { key: "If this disk fails, data on {mount} is lost — there is no redundancy.", vars };
    }
    return { key: "If this disk fails, the data it holds is lost.", vars };
  };

  const actionFor = (disk: NoticeDisk, arr: ReturnType<typeof volumeOf>["arr"], mount: MountUsage | null, kind: "failing" | "crc" | "sectors"): NoticePhrase => {
    const path = mount?.mountpoint;
    const vars: Record<string, string | number> = { disk: disk.name, mount: path || "the volume" };
    const level = (arr?.level || "").toLowerCase();
    const noRedundancy = level === "raid0" || level === "linear" || !arr;
    if (kind === "crc" && disk.status !== "failing") {
      return { key: "Check the SATA cable and backplane of {disk}. If the error count keeps growing, replace the disk.", vars };
    }
    if (noRedundancy && path) {
      return { key: "Back up {mount} now, then replace {disk}. Consider rebuilding the volume as RAID 5 or a mirror.", vars };
    }
    if (path) {
      return { key: "Back up {mount} to be safe, then replace {disk} and let the array rebuild.", vars };
    }
    return { key: "Replace {disk} as soon as you can, after making a backup.", vars };
  };

  for (const disk of disks) {
    const smart = disk.smart;
    const status = disk.status ?? diskHealthStatus(smart);
    const ata = smart?.ata;
    const crc = ata?.udmaCrcErrors ?? 0;
    const failingAttrs = ata?.failingAttributes ?? [];
    const sectors = (ata?.reallocated ?? 0) > 0 || (ata?.pending ?? 0) > 0 || (ata?.offlineUncorrectable ?? 0) > 0;
    const interesting = status === "failing" || status === "warning" || crc > 0;
    if (!interesting) continue;

    const parts: NoticePhrase[] = [];
    if (smart?.passed === false) parts.push({ key: "SMART overall health is FAILING." });
    for (const a of failingAttrs) parts.push(attrProblem(a));
    if (!failingAttrs.length && status === "failing") parts.push({ key: "SMART reports this disk as failing." });
    if ((ata?.reallocated ?? 0) > 0 && !failingAttrs.some((a) => a.id === 5)) {
      parts.push({ key: "This disk has {n} reallocated sectors.", vars: { n: ata!.reallocated! } });
    }
    if ((ata?.pending ?? 0) > 0 && !failingAttrs.some((a) => a.id === 197)) {
      parts.push({ key: "This disk has {n} pending (unstable) sectors that could not be read.", vars: { n: ata!.pending! } });
    }
    if ((ata?.offlineUncorrectable ?? 0) > 0 && !failingAttrs.some((a) => a.id === 198)) {
      parts.push({ key: "This disk has {n} uncorrectable sectors.", vars: { n: ata!.offlineUncorrectable! } });
    }
    if (crc > 0) {
      parts.push({ key: "It also has {n} UDMA CRC errors (often a cable, a backplane, or a dying disk).", vars: { n: crc } });
      // If CRC is the only issue, drop "also"
      if (parts.length === 1) {
        parts[0] = { key: "This disk has {n} UDMA CRC errors (often a cable, a backplane, or a dying disk).", vars: { n: crc } };
      }
    }
    if (smart?.nvme?.mediaErrors) parts.push({ key: "This NVMe disk has {n} media/data integrity errors.", vars: { n: smart.nvme.mediaErrors } });
    if (disk.model && KNOWN_UNRELIABLE.test(disk.model)) {
      parts.push({ key: "This Seagate Barracuda model is known to fail." });
    }
    if (!parts.length) continue;

    const { arr, mount } = volumeOf(disk);
    const kind = status === "failing" ? "failing" : sectors ? "sectors" : "crc";
    const noRedundancy = /^(raid0|linear)$/i.test(arr?.level || "") || !arr;
    const severity: NoticeSeverity = status === "failing" || (noRedundancy && status === "warning") || Boolean(arr?.degraded) ? "critical" : "warning";
    const risk = riskFor(disk, arr, mount, status === "failing");
    const action = actionFor(disk, arr, mount, kind);
    if (arr) volumesWithDiskNotice.add(arr.name);
    notices.push({
      id: `disk-${disk.name}`,
      severity,
      disk: disk.name,
      model: disk.model,
      volume: arr?.name ?? disk.raid,
      mount: mount?.mountpoint ?? null,
      usedBytes: mount?.usedBytes ?? null,
      problems: parts,
      risk,
      action,
      problemText: parts.map(renderPhrase).join(" "),
      riskText: renderPhrase(risk),
      actionText: renderPhrase(action),
    });
  }

  for (const arr of input.arrays) {
    if (volumesWithDiskNotice.has(arr.name)) continue;
    const mount = displayMount(input.mounts, [`/dev/${arr.name}`]);
    const level = (arr.level || "").toLowerCase();
    const noRedundancy = level === "raid0" || level === "linear";
    const members = arr.members.map((m) => m.device).join(", ");
    const used = formatSize(mount?.usedBytes);
    const vars: Record<string, string | number> = {
      volume: arr.name,
      kind: (arr.level || "RAID").toUpperCase(),
      mount: mount?.mountpoint || arr.name,
      used: used || "",
      members,
    };
    if (!arr.active || arr.degraded || arr.missing > 0 || arr.failed.length) {
      const risk: NoticePhrase = {
        key: "{kind} array {volume} is degraded: there is no remaining fault tolerance. Another failure would lose {mount}.",
        vars,
      };
      const action: NoticePhrase = {
        key: "Back up {mount} first, then replace the missing or failed member as soon as possible.",
        vars,
      };
      const problem: NoticePhrase = arr.failed.length
        ? { key: "Failed member(s): {members}.", vars: { ...vars, members: arr.failed.join(", ") } }
        : arr.missing > 0
          ? { key: "{n} member(s) of {volume} are missing.", vars: { ...vars, n: arr.missing } }
          : { key: "{volume} is not fully healthy.", vars };
      notices.push({
        id: `raid-${arr.name}`,
        severity: "critical",
        disk: null,
        model: null,
        volume: arr.name,
        mount: mount?.mountpoint ?? null,
        usedBytes: mount?.usedBytes ?? null,
        problems: [problem],
        risk,
        action,
        problemText: renderPhrase(problem),
        riskText: renderPhrase(risk),
        actionText: renderPhrase(action),
      });
      continue;
    }
    if (noRedundancy && mount && mount.usedBytes > 0) {
      const problem: NoticePhrase = {
        key: "{volume} is a RAID 0 volume ({mount}, {used} used) with no redundancy.",
        vars,
      };
      const risk: NoticePhrase = {
        key: "If any of {members} fails, everything on {mount} is lost.",
        vars,
      };
      const action: NoticePhrase = {
        key: "Keep a backup of {mount}, and consider migrating this volume to RAID 5 or a mirror.",
        vars,
      };
      notices.push({
        id: `raid0-${arr.name}`,
        severity: "warning",
        disk: null,
        model: null,
        volume: arr.name,
        mount: mount.mountpoint,
        usedBytes: mount.usedBytes,
        problems: [problem],
        risk,
        action,
        problemText: renderPhrase(problem),
        riskText: renderPhrase(risk),
        actionText: renderPhrase(action),
      });
    }
  }

  const rank = { critical: 0, warning: 1 };
  return notices.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/** Worst severity among notices, or ok. */
export function noticesStatus(notices: StorageNotice[], alerts: Alert[] = []): "ok" | "warning" | "critical" {
  if (notices.some((n) => n.severity === "critical") || alerts.some((a) => a.severity === "critical")) return "critical";
  if (notices.some((n) => n.severity === "warning") || alerts.some((a) => a.severity === "warning")) return "warning";
  return "ok";
}
