import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { evaluateAlerts, readMounts, thresholdsFromEnv } from "../lib/nas/disks.js";

class DisksUsageTool extends MCPTool<{ dummy?: string }> {
  name = "disks.usage";
  title = "Space per mount point";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Size, used and free bytes and percentage for every real filesystem (df), e.g. /DATA, /media/<pool>, RAID volumes and network mounts; pseudo filesystems (tmpfs, overlay, squashfs) are hidden. Includes space alerts (warning 85 %, critical 95 % by default).";
  schema = { dummy: { type: z.string().optional(), description: "ignored" } };
  async execute() {
    const r = await readMounts();
    return JSON.stringify({ error: r.error, mounts: r.mounts, alerts: evaluateAlerts({ disks: [], arrays: [], mounts: r.mounts }, thresholdsFromEnv()) }, null, 2);
  }
}
export default DisksUsageTool;
