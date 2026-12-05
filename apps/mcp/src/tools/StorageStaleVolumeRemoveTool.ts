import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { removeStaleVolume, restoreStaleVolume } from "../lib/staleVolumes.js";

interface Input {
  key?: string;
  uuid?: string;
  confirm?: boolean;
  restore_backup_id?: string;
}

class StorageStaleVolumeRemoveTool extends MCPTool<Input> {
  name = "storage.stale_volume_remove";
  title = "Remove a ghost volume entry";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
  description =
    "Removes ONE ghost volume entry found by storage.stale_volumes from the ZimaOS storage database. DEFAULT IS A PREVIEW: shows the exact row and SQL. " +
    "With confirm=true it re-checks the live system, refuses if the volume is mounted, its UUID is present or one of its disks still carries the array, copies local-storage.db to the ZimaTools data folder, stops zimaos-local-storage, deletes only that row by id + uuid + md path (single-disk entries use ZimaOS' own is_deleted flag), starts the service again and reports if ZimaOS put the row back. " +
    "Never touches RAID, disks, mounts or files. restore_backup_id puts a removed entry back (preview unless confirm=true).";
  schema = {
    key: { type: z.string().optional(), description: "Entry key from storage.stale_volumes (e.g. raid:1)." },
    uuid: { type: z.string().optional(), description: "The entry's uuid, repeated as a safety check." },
    confirm: { type: z.boolean().optional(), description: "Must be true to change anything (default: preview only)." },
    restore_backup_id: { type: z.string().optional(), description: "Instead of removing: restore this earlier removal." },
  };
  async execute(input: Input) {
    try {
      if (input.restore_backup_id) return JSON.stringify(await restoreStaleVolume({ backupId: input.restore_backup_id, confirm: input.confirm === true }), null, 2);
      if (!input.key || !input.uuid) return JSON.stringify({ error: "key and uuid are required (see storage.stale_volumes)" });
      return JSON.stringify(await removeStaleVolume({ key: input.key, uuid: input.uuid, confirm: input.confirm === true }), null, 2);
    } catch (e: any) {
      return JSON.stringify({ refused: true, error: e?.message || String(e) });
    }
  }
}
export default StorageStaleVolumeRemoveTool;
