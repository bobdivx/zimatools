import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { readHwmon } from "../lib/nas/hardware.js";

class HardwareSensorsTool extends MCPTool<{ dummy?: string }> {
  name = "hardware.sensors";
  title = "Temperatures and fans";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. All hwmon sensors: CPU package/cores (coretemp, k10temp), NVMe and SATA drive temperatures (drivetemp), ACPI, GPU, with max/critical limits, and fans (RPM and current PWM duty). Fans are only read — ZimaTools never changes fan speed.";
  schema = { dummy: { type: z.string().optional(), description: "ignored" } };
  async execute() {
    const chips = await readHwmon();
    const hottest = chips.flatMap((c) => c.temps.map((t) => ({ chip: c.name, device: c.device, ...t }))).sort((a, b) => b.celsius - a.celsius)[0] ?? null;
    return JSON.stringify({ hottest, fans: chips.reduce((n, c) => n + c.fans.length, 0), chips }, null, 2);
  }
}
export default HardwareSensorsTool;
