import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { gpuArbiter } from "../lib/gpuArbiter.js";

interface GpuReleaseInput {
  client?: string;
  leaseId?: string;
}

class GpuReleaseTool extends MCPTool<GpuReleaseInput> {
  name = "gpu.release";
  title = "Release GPU lease";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
  description =
    "Release a GPU lease / reservation (client or leaseId). With no argument, releases every holder. Then promotes the queue if enough VRAM is free.";

  schema = {
    client: {
      type: z.string().optional(),
      description: "Client qui relache (popcorn, ollama, agents, ...)",
    },
    leaseId: {
      type: z.string().optional(),
      description: "UUID du lease a relacher",
    },
  };

  async execute(input: GpuReleaseInput) {
    return JSON.stringify(
      await gpuArbiter.release({ client: input.client, leaseId: input.leaseId }),
      null,
      2,
    );
  }
}

export default GpuReleaseTool;
