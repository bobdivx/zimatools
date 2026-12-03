import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { listDisks, mapLimitPower } from "../lib/nas/power.js";

class DisksPowerStateTool extends MCPTool<{ dummy?: string }> {
  name = "disks.power_state";
  title = "HDD spin state";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Power state of each disk via `hdparm -C` (CHECK POWER MODE): active/idle, standby (spun down) or sleeping. This query does NOT spin drives up, so it is safe to use to check whether HDD sleep works. NVMe drives report unknown.";
  schema = { dummy: { type: z.string().optional(), description: "ignored" } };
  async execute() {
    const { disks, error } = await listDisks();
    return JSON.stringify({ error, disks: await mapLimitPower(disks) }, null, 2);
  }
}
export default DisksPowerStateTool;
