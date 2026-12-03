import { collectDiskReport, type DiskReport } from "./disks.js";

let last: { at: number; report: DiskReport } | null = null;
let inflight: Promise<DiskReport> | null = null;

/** Disk report shared by the UI and the tools; smartctl results are additionally cached per disk. */
export async function diskReport(maxAgeMs = 30_000): Promise<DiskReport> {
  if (last && Date.now() - last.at < maxAgeMs) return last.report;
  inflight ??= collectDiskReport()
    .then((report) => {
      last = { at: Date.now(), report };
      return report;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
