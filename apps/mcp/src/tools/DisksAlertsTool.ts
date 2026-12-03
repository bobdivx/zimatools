import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { diskReport } from "../lib/nas/reportCache.js";

class DisksAlertsTool extends MCPTool<{ min_severity?: "info" | "warning" | "critical" }> {
  name = "disks.alerts";
  title = "Storage alerts";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Only the storage problems: SMART failing, reallocated / pending / uncorrectable sectors, disk temperature, NVMe wear and spare, degraded or rebuilding RAID, nearly full filesystems. Each alert has severity, target, message and the threshold that triggered it (thresholds are configurable with ZIMATOOLS_ALERT_* variables). Empty list = healthy.";
  schema = {
    min_severity: { type: z.enum(["info", "warning", "critical"]).optional(), description: "Lowest severity to return (default warning)." },
  };
  async execute(input: { min_severity?: "info" | "warning" | "critical" }) {
    const r = await diskReport();
    const rank = { info: 0, warning: 1, critical: 2 } as const;
    const min = rank[input.min_severity ?? "warning"];
    return JSON.stringify({ at: r.at, thresholds: r.thresholds, alerts: r.alerts.filter((a) => rank[a.severity] >= min) }, null, 2);
  }
}
export default DisksAlertsTool;
