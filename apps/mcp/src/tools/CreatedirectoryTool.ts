import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { createDirectorySafe, fsError } from "../lib/fsTools.js";

interface CreateDirectoryInput {
  path: string;
}

class CreateDirectoryTool extends MCPTool<CreateDirectoryInput> {
  name = "create_directory_zimaos";
  title = "Create directory";
  annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Creates a directory (and missing parents) on the NAS disk; succeeds if it already exists. " +
    "DISABLED by default like every write: only the NAS admin can enable file writing from the ZimaTools dashboard (MCP page > Files). " +
    "Audited. Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    path: { type: z.string(), description: "Absolute directory path to create" },
  };

  async execute(input: CreateDirectoryInput) {
    try {
      return JSON.stringify({ ok: true, ...createDirectorySafe(input.path) }, null, 2);
    } catch (e) {
      return fsError(e);
    }
  }
}

export default CreateDirectoryTool;
