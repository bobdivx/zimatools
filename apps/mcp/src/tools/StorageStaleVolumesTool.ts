import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { listStaleBackups, REASON_TEXT, scanStaleVolumes } from "../lib/staleVolumes.js";

class StorageStaleVolumesTool extends MCPTool<{ include_live?: boolean }> {
  name = "storage.stale_volumes";
  title = "Find ghost volumes";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Finds ghost volumes of ZimaOS 1.8+: entries of the ZimaOS storage database (local-storage.db, tables raids and o_disk) whose RAID/filesystem UUID, md device or disks no longer exist, typically the duplicate left behind after a RAID was recreated, or a second row with the same md UUID after the array came back under another /dev/mdX. " +
    "Each entry lists why it is a ghost, whether it can be removed safely and, if not, what blocks it (mounted, UUID present, a disk still carries the array…). Also lists previous removals that can be restored. Changes nothing.";
  schema = { include_live: { type: z.boolean().optional(), description: "Also return live volumes (default false)." } };
  async execute(input: { include_live?: boolean }) {
    const r = await scanStaleVolumes();
    const explain = (codes: string[]) => codes.map((c) => REASON_TEXT[c] || c);
    const shape = (e: (typeof r.entries)[number]) => ({ ...e, reasonsText: explain(e.reasons), blockersText: explain(e.blockers) });
    return JSON.stringify(
      {
        available: r.available,
        reason: r.reason,
        db: r.db,
        zimaosVersion: r.zimaosVersion,
        ghosts: r.ghosts.map(shape),
        live: input.include_live ? r.entries.filter((e) => e.status === "live").map(shape) : undefined,
        liveErrors: r.liveErrors,
        backups: listStaleBackups(),
        next: r.ghosts.some((g) => g.removable) ? "storage.stale_volume_remove with key + uuid previews the change; confirm=true applies it after a backup." : undefined,
      },
      null,
      2,
    );
  }
}
export default StorageStaleVolumesTool;
