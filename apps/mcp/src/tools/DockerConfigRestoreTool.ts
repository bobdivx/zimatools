import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { restoreBackup } from "../lib/configBackup.js";

interface Input {
  backup_id: string;
  names?: string[];
  dry_run?: boolean;
  confirm?: boolean;
  target_dir?: string;
  compose_up?: boolean;
  recreate_missing?: boolean;
}

class DockerConfigRestoreTool extends MCPTool<Input> {
  name = "docker_config.restore";
  title = "Restore Docker app configuration";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
  description =
    "Restores a snapshot made by docker_config.backup. DEFAULT IS DRY-RUN: returns, per container, a unified diff between the snapshot and the current compose files / container spec (environment values redacted) and the list of actions a real restore would take. " +
    "A real restore needs dry_run=false AND confirm=true: it writes the saved compose files back to their original paths (each current file is kept as <file>.zimatools-<ts>.bak), optionally runs `docker compose up -d` for those projects (compose_up, protected apps skipped) and optionally creates containers that no longer exist from the saved spec (recreate_missing). Existing non-compose containers are never replaced. " +
    "For a migration, target_dir exports the snapshot files to an empty folder under /DATA, /media or /mnt instead.";
  schema = {
    backup_id: { type: z.string(), description: "Snapshot id from docker_config.list_backups (e.g. 20261203-221500Z)." },
    names: { type: z.array(z.string()).optional(), description: "Only these containers (default: all in the snapshot)." },
    dry_run: { type: z.boolean().optional(), description: "Preview only (default true)." },
    confirm: { type: z.boolean().optional(), description: "Must be true together with dry_run=false." },
    target_dir: { type: z.string().optional(), description: "Export to this empty directory instead of restoring in place." },
    compose_up: { type: z.boolean().optional(), description: "After writing compose files, run docker compose up -d (default false)." },
    recreate_missing: { type: z.boolean().optional(), description: "Create missing non-compose containers from the saved spec (default false)." },
  };
  async execute(input: Input) {
    try {
      const r = await restoreBackup({
        backupId: input.backup_id,
        names: input.names,
        dryRun: input.dry_run,
        confirm: input.confirm,
        targetDir: input.target_dir,
        composeUp: input.compose_up,
        recreateMissing: input.recreate_missing,
      });
      return JSON.stringify(r, null, 2);
    } catch (e: any) {
      return JSON.stringify({ error: e?.message || String(e) });
    }
  }
}
export default DockerConfigRestoreTool;
