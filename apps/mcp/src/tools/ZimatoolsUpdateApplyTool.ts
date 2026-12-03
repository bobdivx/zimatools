import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { applyUpdate, UpdateError } from "../lib/selfUpdate.js";

interface UpdateApplyInput {
  version: string;
  confirm: boolean;
  sha256?: string;
  force?: boolean;
}

class ZimatoolsUpdateApplyTool extends MCPTool<UpdateApplyInput> {
  name = "zimatools.update_apply";
  title = "Update ZimaTools module";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
  description =
    "DESTRUCTIVE: replaces the ZimaTools ZimaOS module (zimatools.raw) with a published release and RESTARTS the service (MCP unavailable ~30 s). " +
    "Requires an explicit `version` and `confirm=true`. Downloads the release asset, verifies its SHA-256 against the release's SHA256SUMS, backs up the installed image, " +
    "then starts a detached job (zpkg install --force + restart + /health check) that automatically rolls back to the backup if the new version does not come up. " +
    "Run zimatools.update_check first, and only call this after the user has explicitly agreed. Result: call zimatools.update_check afterwards (lastUpdate).";

  schema = {
    version: {
      type: z.string(),
      description: "Target version, e.g. 0.2.1 (or module-v0.2.1). Must be a published release.",
    },
    confirm: {
      type: z.boolean(),
      description: "Must be true. The service restarts during the update.",
    },
    sha256: {
      type: z.string().optional(),
      description: "Optional: expected SHA-256 of zimatools.raw obtained out-of-band; must match the release SHA256SUMS.",
    },
    force: {
      type: z.boolean().optional(),
      description: "Allow reinstalling the same version or going back to an older one (default false).",
    },
  };

  async execute(input: UpdateApplyInput) {
    try {
      return JSON.stringify(await applyUpdate(input), null, 2);
    } catch (e: any) {
      if (e instanceof UpdateError) return `Mise à jour refusée : ${e.message}`;
      return `Mise à jour impossible : ${e?.message || e}`;
    }
  }
}

export default ZimatoolsUpdateApplyTool;
