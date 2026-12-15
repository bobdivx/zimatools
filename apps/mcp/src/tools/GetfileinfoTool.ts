import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { fileInfo, fsError } from "../lib/fsTools.js";

interface GetFileInfoInput {
  path: string;
}

class GetFileInfoTool extends MCPTool<GetFileInfoInput> {
  name = "get_file_info_zimaos";
  title = "Get file info";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "Read-only. Metadata of a file or directory on the NAS disk: type, size in bytes, permissions, owner uid/gid, modification time, " +
    "number of entries for a directory, symlink target. Reads the disk directly (no ZimaOS token needed). Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    path: { type: z.string(), description: "Absolute path, e.g. /media/Documents" },
  };

  async execute(input: GetFileInfoInput) {
    try {
      return JSON.stringify(fileInfo(input.path), null, 2);
    } catch (e) {
      return fsError(e);
    }
  }
}

export default GetFileInfoTool;
