// Compact JSON shapes returned by the MCP tools and the REST API.
import { diskHealthStatus, raidMemberRisks, type DiskReport } from "./disks.js";
import { buildStorageNotices } from "./notices.js";

export function diskRow(d: DiskReport["disks"][number]) {
  const s = d.smart;
  return {
    device: d.path,
    model: d.model ?? s?.model ?? null,
    kind: d.kind,
    transport: d.transport,
    sizeBytes: d.sizeBytes,
    raid: d.raid,
    mountpoints: d.mountpoints,
    power: d.power,
    status: diskHealthStatus(s),
    smart: s
      ? {
          available: s.available,
          skipped: s.skipped,
          reason: s.reason,
          passed: s.passed,
          temperatureC: s.temperatureC,
          powerOnHours: s.powerOnHours,
          serial: s.serial,
          firmware: s.firmware,
          reallocated: s.ata?.reallocated ?? null,
          pending: s.ata?.pending ?? null,
          offlineUncorrectable: s.ata?.offlineUncorrectable ?? null,
          udmaCrcErrors: s.ata?.udmaCrcErrors ?? null,
          nvmeWearPercent: s.nvme?.percentageUsed ?? null,
          nvmeSparePercent: s.nvme?.availableSpare ?? null,
          mediaErrors: s.nvme?.mediaErrors ?? null,
          failingNow: s.ata?.failingNow ?? [],
          failingAttributes: s.ata?.failingAttributes ?? [],
          exitFlags: s.exitFlags,
          deviceType: s.deviceType,
        }
      : null,
  };
}

export function diskReportSummary(r: DiskReport) {
  const crit = r.alerts.filter((a) => a.severity === "critical").length;
  const warn = r.alerts.filter((a) => a.severity === "warning").length;
  return {
    at: r.at,
    status: crit ? "critical" : warn ? "warning" : "ok",
    counts: { disks: r.disks.length, arrays: r.arrays.length, mounts: r.mounts.length, critical: crit, warning: warn },
    tools: r.tools,
    alerts: r.alerts,
    disks: r.disks.map(diskRow),
    arrays: r.arrays.map((a) => ({
      name: a.name,
      level: a.level,
      active: a.active,
      state: a.detail?.state ?? (a.degraded ? "degraded" : "clean"),
      degraded: a.degraded,
      members: a.members,
      expected: a.expected,
      working: a.working,
      slots: a.slots,
      missing: a.missing,
      failed: a.failed,
      progress: a.progress,
      sizeBytes: a.blocks != null ? a.blocks * 1024 : null,
      atRisk: raidMemberRisks(a, r.disks.map((d) => ({ disk: d, smart: d.smart }))),
    })),
    mounts: r.mounts,
    notices: buildStorageNotices({ disks: r.disks, arrays: r.arrays, mounts: r.mounts }),
    errors: r.errors,
  };
}
