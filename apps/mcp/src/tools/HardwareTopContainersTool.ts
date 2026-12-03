import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { topContainers } from "../lib/nas/hardware.js";

class HardwareTopContainersTool extends MCPTool<{ sort_by?: "cpu" | "memory"; limit?: number }> {
  name = "hardware.top_containers";
  title = "Resource-hungry containers";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Running containers ranked by CPU or memory (Docker stats API, same numbers as `docker stats`): CPU %, memory used / limit, PIDs, network and block I/O totals. Takes a few seconds on hosts with many containers.";
  schema = {
    sort_by: { type: z.enum(["cpu", "memory"]).optional(), description: "cpu (default) or memory." },
    limit: { type: z.number().optional(), description: "Number of containers (default 15)." },
  };
  async execute(input: { sort_by?: "cpu" | "memory"; limit?: number }) {
    return JSON.stringify(await topContainers({ sortBy: input.sort_by, limit: input.limit }), null, 2);
  }
}
export default HardwareTopContainersTool;
