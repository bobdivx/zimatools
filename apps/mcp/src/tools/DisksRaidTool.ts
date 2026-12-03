import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { evaluateAlerts, readRaid, thresholdsFromEnv } from "../lib/nas/disks.js";

class DisksRaidTool extends MCPTool<{ dummy?: string }> {
  name = "disks.raid";
  title = "RAID arrays status";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Linux md RAID arrays from /proc/mdstat, enriched with `mdadm --detail` when available: level, members and their role, failed (F) / spare (S) members, missing members, degraded state, and resync / recovery / check / reshape progress with ETA and speed. Changes nothing (no assemble, no add/remove).";
  schema = { dummy: { type: z.string().optional(), description: "ignored" } };
  async execute() {
    const r = await readRaid();
    const alerts = evaluateAlerts({ disks: [], arrays: r.arrays, mounts: [] }, thresholdsFromEnv());
    return JSON.stringify({ mdadm: r.mdadm, error: r.error, arrays: r.arrays, alerts }, null, 2);
  }
}
export default DisksRaidTool;
