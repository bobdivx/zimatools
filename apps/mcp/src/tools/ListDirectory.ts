import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { fsError, listDirectory } from "../lib/fsTools.js";

interface ListDirectoryInput {
  dir_path: string;
  limit?: number;
  show_hidden?: boolean;
}

const fmtSize = (n: number) => (n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + " GiB" : n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + " MiB" : n >= 1024 ? (n / 1024).toFixed(1) + " KiB" : n + " B");

class ListDirectoryTool extends MCPTool<ListDirectoryInput> {
  name = "list_directory_zimaos";
  title = "List directory";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "Read-only. Lists a directory on the NAS disk, directories first, each line prefixed [DIR], [FILE] or [LINK] with size and date. " +
    "Reads the disk directly (no ZimaOS token needed). Up to 500 entries by default (limit, max 2000). Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    dir_path: { type: z.string(), description: "Absolute directory path, e.g. /media/Documents" },
    limit: { type: z.number().optional(), description: "Max entries (default 500, max 2000)." },
    show_hidden: { type: z.boolean().optional(), description: "Include dot files (default true)." },
  };

  async execute(input: ListDirectoryInput) {
    try {
      const r = listDirectory(input.dir_path, { limit: input.limit, showHidden: input.show_hidden });
      const tag = (t: string) => (t === "directory" ? "[DIR]" : t === "file" ? "[FILE]" : t === "symlink" ? "[LINK]" : "[OTHER]");
      const lines = r.entries.map((e) => `${tag(e.type)} ${e.name}${e.type === "file" ? "  (" + fmtSize(e.size) + ")" : ""}${e.modified ? "  " + e.modified.slice(0, 16).replace("T", " ") : ""}`);
      const head = `${r.path} — ${r.total} entr${r.total === 1 ? "y" : "ies"}${r.truncated ? ` (showing ${r.entries.length})` : ""}`;
      return [head, ...lines].join("\n");
    } catch (e) {
      return fsError(e);
    }
  }
}

export default ListDirectoryTool;
