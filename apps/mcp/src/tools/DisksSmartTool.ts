import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { listDisks, powerState, readSmart, resolveDisk } from "../lib/nas/disks.js";

class DisksSmartTool extends MCPTool<{ device: string }> {
  name = "disks.smart";
  title = "SMART details of a disk";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Full SMART report of ONE disk (smartctl -a): identity, health verdict, decoded smartctl exit flags, ATA attribute table (value/worst/threshold/raw, failed now or in the past) or NVMe health log (wear, spare, media errors). " +
    "If the drive is in standby it is NOT woken up: the last cached report is returned with skipped=standby. USB enclosures that hide SMART are retried with -d sat. No self-test is started.";
  schema = {
    device: { type: z.string(), description: "Disk name from disks.health, e.g. sda, nvme0n1 or /dev/sdb." },
  };
  async execute(input: { device: string }) {
    const { disks, error } = await listDisks();
    const disk = resolveDisk(disks, input.device);
    if (!disk) return JSON.stringify({ error: error || `unknown disk ${input.device}`, disks: disks.map((d) => d.name) });
    const p = await powerState(disk);
    const smart = await readSmart(disk, { power: p.state, withAttributes: true });
    return JSON.stringify({ device: disk.path, kind: disk.kind, model: disk.model, power: p.state, smart }, null, 2);
  }
}
export default DisksSmartTool;
