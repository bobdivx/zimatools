import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { DEFAULT_READ_BYTES, MAX_READ_BYTES, fsError, readFileSafe } from "../lib/fsTools.js";

interface GetfilecontentInput {
  file_path: string;
  max_bytes?: number;
  offset?: number;
}

class ReadFile extends MCPTool<GetfilecontentInput> {
  name = "read_file_from_zimaos";
  title = "Read file";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "Read-only. Reads a text file from the NAS disk (UTF-8). Returns at most " + DEFAULT_READ_BYTES / 1024 + " KiB by default " +
    "(max_bytes up to " + MAX_READ_BYTES / 1024 / 1024 + " MiB, offset to page through larger files); binary files are reported, not dumped. " +
    "Reads the disk directly (no ZimaOS token needed). Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    file_path: { type: z.string(), description: "Absolute file path, e.g. /media/Documents/notes.txt" },
    max_bytes: { type: z.number().optional(), description: "Bytes to read (default " + DEFAULT_READ_BYTES + ", max " + MAX_READ_BYTES + ")." },
    offset: { type: z.number().optional(), description: "Start offset in bytes (default 0)." },
  };

  async execute(input: GetfilecontentInput) {
    try {
      const r = readFileSafe(input.file_path, { maxBytes: input.max_bytes, offset: input.offset });
      if (r.binary) return JSON.stringify({ ok: false, reason: "binary", path: r.path, size: r.size, message: "Binary file: content not returned." }, null, 2);
      if (!r.truncated && r.offset === 0) return r.content ?? "";
      return (r.content ?? "") + `\n\n[zimatools] bytes ${r.offset}–${r.offset + r.bytes} of ${r.size}${r.truncated ? " — truncated, use offset=" + (r.offset + r.bytes) + " to continue" : ""}`;
    } catch (e) {
      return fsError(e);
    }
  }
}

export default ReadFile;
