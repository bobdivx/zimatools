import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { loadFsSettings, rootsInfo } from "../lib/fsTools.js";

interface ListAllowedDirectoriesInput {
  message?: string;
}

class ListAllowedDirectoriesTool extends MCPTool<ListAllowedDirectoriesInput> {
  name = "list_allowed_directories_zimaos";
  title = "List allowed directories";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "Read-only. Directories the file tools can access on the NAS (default /media and /DATA, set by the admin with ZIMATOOLS_FS_ROOTS) " +
    "and whether writing is enabled (off by default; only the admin can turn it on from the dashboard).";

  schema = {
    message: { type: z.string().optional(), description: "Optional, ignored (compatibility)." },
  };

  async execute(_input: ListAllowedDirectoriesInput) {
    const s = loadFsSettings();
    return JSON.stringify(
      {
        roots: rootsInfo().map((r) => ({ path: r.path, exists: r.exists })),
        read: true,
        write: s.writeEnabled,
        writeLockedByEnv: s.locked,
      },
      null,
      2,
    );
  }
}

export default ListAllowedDirectoriesTool;
