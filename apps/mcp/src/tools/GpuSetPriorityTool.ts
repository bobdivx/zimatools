import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { gpuArbiter } from "../lib/gpuArbiter.js";

interface GpuSetPriorityInput {
  client: string;
  priority: number;
}

class GpuSetPriorityTool extends MCPTool<GpuSetPriorityInput> {
  name = "gpu.set_priority";
  title = "Set GPU client priority";
  annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Set a GPU client's priority (default: popcorn=100, movies=75, ollama=50, agents=25). A higher priority preempts the lease.";

  schema = {
    client: {
      type: z.string(),
      description: "Identifiant du client (popcorn, ollama, agents, ...)",
    },
    priority: {
      type: z.number(),
      description: "Priorite entiere (0-1000). Plus haut = plus prioritaire.",
    },
  };

  async execute(input: GpuSetPriorityInput) {
    return JSON.stringify(gpuArbiter.setPriority(input.client, input.priority), null, 2);
  }
}

export default GpuSetPriorityTool;
