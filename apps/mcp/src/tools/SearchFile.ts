import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { fsError, searchFiles } from "../lib/fsTools.js";

interface SearchFileInput {
  content_or_filename: string;
  dir_path?: string;
  search_content?: boolean;
  max_results?: number;
}

class SearchFileTool extends MCPTool<SearchFileInput> {
  name = "search_file_zimaos";
  title = "Search files";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "Read-only. Recursively searches the NAS disk for files and directories whose name contains the term (case-insensitive). " +
    "search_content=true also looks inside text files up to 1 MiB (slower). Starts from dir_path, or from every allowed root. " +
    "Bounded: 100 results by default (max 1000), depth 16, 15 s; symbolic links are not followed. Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    content_or_filename: { type: z.string(), description: "Term to look for in names (and in content when search_content=true)." },
    dir_path: { type: z.string().optional(), description: "Absolute directory to start from (default: all allowed roots)." },
    search_content: { type: z.boolean().optional(), description: "Also search inside small text files (default false)." },
    max_results: { type: z.number().optional(), description: "Max results (default 100, max 1000)." },
  };

  async execute(input: SearchFileInput) {
    try {
      const r = searchFiles(input.content_or_filename, { dir: input.dir_path, content: input.search_content, maxResults: input.max_results });
      if (!r.hits.length) return `No matches for "${r.query}" in ${r.dirs.join(", ")}${r.truncated ? " (search stopped: " + r.stoppedBy + ")" : ""}`;
      const lines = r.hits.map((h) => `${h.type === "directory" ? "[DIR]" : "[FILE]"} ${h.path}${h.match === "content" ? "  (content)" : ""}`);
      if (r.truncated) lines.push(`[zimatools] search stopped (${r.stoppedBy}) after ${r.hits.length} result(s); narrow dir_path or the term.`);
      return lines.join("\n");
    } catch (e) {
      return fsError(e);
    }
  }
}

export default SearchFileTool;
