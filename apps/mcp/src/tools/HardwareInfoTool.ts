import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { hardwareInfo } from "../lib/nas/hardware.js";

class HardwareInfoTool extends MCPTool<{ dummy?: string }> {
  name = "hardware.info";
  title = "Hardware inventory";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. NAS hardware and load: OS and kernel, uptime, CPU model / cores / current usage / load average, RAM total and used plus memory modules (dmidecode), motherboard and BIOS vendor / version / date (sysfs DMI, serial numbers omitted), and GPUs — NVIDIA via nvidia-smi, AMD via amdgpu sysfs (load, VRAM, temperature, power), Intel listed.";
  schema = { dummy: { type: z.string().optional(), description: "ignored" } };
  async execute() {
    return JSON.stringify(await hardwareInfo(), null, 2);
  }
}
export default HardwareInfoTool;
