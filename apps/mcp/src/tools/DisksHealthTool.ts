import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { diskReport } from "../lib/nas/reportCache.js";
import { diskReportSummary } from "../lib/nas/summaries.js";

class DisksHealthTool extends MCPTool<{ refresh?: boolean }> {
  name = "disks.health";
  title = "Disk & RAID health overview";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. One-call health overview of the NAS storage: every physical disk (model, HDD/SSD/NVMe, size, RAID membership, power state, SMART pass/fail, temperature, power-on hours, reallocated/pending sectors or NVMe wear), md RAID arrays (degraded, rebuilding, missing members), space per mount point, and threshold alerts sorted by severity. " +
    "Never wakes sleeping HDDs: drives in standby are not queried and their last known SMART data is returned. Never writes to any disk.";
  schema = {
    refresh: { type: z.boolean().optional(), description: "Ignore the 30 s report cache (SMART is still cached 5 min per disk)." },
  };
  async execute(input: { refresh?: boolean }) {
    return JSON.stringify(diskReportSummary(await diskReport(input.refresh ? 0 : 30_000)), null, 2);
  }
}
export default DisksHealthTool;
