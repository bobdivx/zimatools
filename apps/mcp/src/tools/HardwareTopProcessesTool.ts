import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { topProcesses } from "../lib/nas/hardware.js";

class HardwareTopProcessesTool extends MCPTool<{ sort_by?: "cpu" | "memory"; limit?: number }> {
  name = "hardware.top_processes";
  title = "Top processes";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Busiest host processes measured over 1 s from /proc: pid, name, user, CPU % (100 % = one core), resident memory and the Docker container the process belongs to. Command lines are never returned (they can hold secrets). Nothing is killed or reniced.";
  schema = {
    sort_by: { type: z.enum(["cpu", "memory"]).optional(), description: "cpu (default) or memory." },
    limit: { type: z.number().optional(), description: "Number of processes (default 15, max 100)." },
  };
  async execute(input: { sort_by?: "cpu" | "memory"; limit?: number }) {
    return JSON.stringify(await topProcesses({ sortBy: input.sort_by, limit: input.limit }), null, 2);
  }
}
export default HardwareTopProcessesTool;
