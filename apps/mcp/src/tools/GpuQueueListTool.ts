import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { gpuArbiter } from "../lib/gpuArbiter.js";

interface GpuQueueListInput {
  dummy?: string;
}

class GpuQueueListTool extends MCPTool<GpuQueueListInput> {
  name = "gpu.queue_list";
  title = "List GPU queue";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description = "List GPU leases / reservations and the wait queue (without querying nvidia-smi).";

  schema = {
    dummy: {
      type: z.string().optional(),
      description: "ignore",
    },
  };

  async execute() {
    return JSON.stringify(gpuArbiter.queueList(), null, 2);
  }
}

export default GpuQueueListTool;
