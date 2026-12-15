import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { MAX_WRITE_BYTES, fsError, writeFileSafe } from "../lib/fsTools.js";

interface WriteFileInput {
  path: string;
  content: string;
  create_dirs?: boolean;
}

class WriteFileTool extends MCPTool<WriteFileInput> {
  name = "write_file_zimaos";
  title = "Write file";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
  description =
    "DESTRUCTIVE: creates or OVERWRITES a text file on the NAS disk (atomic replace, permissions kept). " +
    "DISABLED by default: only the NAS admin can enable file writing from the ZimaTools dashboard (MCP page > Files); it cannot be enabled through MCP. " +
    "Max " + MAX_WRITE_BYTES / 1024 / 1024 + " MiB; every write is audited. Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    path: { type: z.string(), description: "Absolute file path" },
    content: { type: z.string(), description: "Full content to write (UTF-8)" },
    create_dirs: { type: z.boolean().optional(), description: "Create missing parent directories (default false)." },
  };

  async execute(input: WriteFileInput) {
    try {
      return JSON.stringify({ ok: true, ...writeFileSafe(input.path, input.content, { createDirs: input.create_dirs }) }, null, 2);
    } catch (e) {
      return fsError(e);
    }
  }
}

export default WriteFileTool;
