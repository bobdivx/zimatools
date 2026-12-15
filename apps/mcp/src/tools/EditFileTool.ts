import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { editFileSafe, fsError } from "../lib/fsTools.js";

interface EditFileInput {
  path: string;
  content?: string;
  old_text?: string;
  new_text?: string;
  replace_all?: boolean;
}

class EditFileTool extends MCPTool<EditFileInput> {
  name = "edit_file_zimaos";
  title = "Edit file";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
  description =
    "DESTRUCTIVE: edits an EXISTING text file on the NAS disk: either replace one exact occurrence of old_text with new_text " +
    "(fails if missing or ambiguous, unless replace_all), or replace the whole file with content. " +
    "DISABLED by default: only the NAS admin can enable file writing from the ZimaTools dashboard (MCP page > Files); it cannot be enabled through MCP. " +
    "Every edit is audited. Confined to the allowed roots (default /media and /DATA; list_allowed_directories_zimaos) after resolving symbolic links; ZimaTools' own data is never reachable.";

  schema = {
    path: { type: z.string(), description: "Absolute path of an existing file" },
    content: { type: z.string().optional(), description: "Full replacement content (when old_text is not given)." },
    old_text: { type: z.string().optional(), description: "Exact text to replace." },
    new_text: { type: z.string().optional(), description: "Replacement text for old_text (default empty)." },
    replace_all: { type: z.boolean().optional(), description: "Replace every occurrence of old_text (default false)." },
  };

  async execute(input: EditFileInput) {
    try {
      const r = editFileSafe(input.path, { content: input.content, oldText: input.old_text, newText: input.new_text, replaceAll: input.replace_all });
      return JSON.stringify({ ok: true, ...r }, null, 2);
    } catch (e) {
      return fsError(e);
    }
  }
}

export default EditFileTool;
