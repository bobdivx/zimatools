import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { checkForUpdate } from "../lib/selfUpdate.js";

interface UpdateCheckInput {
  include_prerelease?: boolean;
}

class ZimatoolsUpdateCheckTool extends MCPTool<UpdateCheckInput> {
  name = "zimatools.update_check";
  title = "Check for ZimaTools update";
  annotations = { readOnlyHint: true, openWorldHint: true };
  description =
    "Read-only. Returns the installed ZimaTools module version, the latest published `module-v*` GitHub release, whether an update is available, and the result of the last self-update job (success / rolled_back / failed). Changes nothing.";

  schema = {
    include_prerelease: {
      type: z.boolean().optional(),
      description: "Also consider pre-releases (default false).",
    },
  };

  async execute(input: UpdateCheckInput) {
    return JSON.stringify(await checkForUpdate(undefined, { includePrerelease: input.include_prerelease }), null, 2);
  }
}

export default ZimatoolsUpdateCheckTool;
