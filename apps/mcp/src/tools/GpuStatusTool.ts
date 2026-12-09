import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { gpuArbiter } from "../lib/gpuArbiter.js";

interface GpuStatusInput {
  dummy?: string;
}

class GpuStatusTool extends MCPTool<GpuStatusInput> {
  name = "gpu.status";
  title = "GPU status";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "ZimaTools GPU status: nvidia-smi (or stub), VRAM leases / reservations, free VRAM for the queue, wait queue, priorities (exclusive Popcorn > shared) and detected GPU users without a lease such as ZimaOS Movies (detected[]).";

  schema = {
    dummy: {
      type: z.string().optional(),
      description: "ignore",
    },
  };

  async execute() {
    return JSON.stringify(await gpuArbiter.status(), null, 2);
  }
}

export default GpuStatusTool;
