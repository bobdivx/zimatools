import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { listAppsGrouped } from "../lib/zimaApps.js";
import { loadOverrides } from "../lib/appGroupOverrides.js";

interface Input {
  query?: string;
  members?: boolean;
}

class AppsGroupsTool extends MCPTool<Input> {
  name = "apps.groups";
  title = "App groups";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description =
    "Read-only. Groups the containers into apps: explicit DevForge/Coolify labels first (df-<id> containers are DevForge-deployed apps, named from their Traefik host), then docker compose project / ZimaOS app id, then a common name prefix (≥ 2 containers), otherwise a single app. " +
    "Returns each group (name, source, main container, running/total, status ok|partial|stopped) and its members (section, label, state). Manual overrides (rename, merge, split, hide) come from the app-groups.json file or PUT /api/apps/groups/overrides.";
  schema = {
    query: { type: z.string().optional(), description: "Filter on group or container name." },
    members: { type: z.boolean().optional(), description: "Include members (default true)." },
  };
  async execute(input: Input) {
    const listed = await listAppsGrouped();
    const q = (input.query || "").trim().toLowerCase();
    const withMembers = input.members !== false;
    const groups = listed.groups
      .filter((g) => !q || g.name.toLowerCase().includes(q) || g.id.toLowerCase().includes(q) || g.members.some((m) => m.name.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)))
      .map((g) => (withMembers ? g : { ...g, members: undefined }));
    return JSON.stringify(
      { ok: listed.ok, source: listed.source, error: listed.error, count: groups.length, containers: listed.apps.length, groups, hiddenApps: listed.hiddenApps, overrides: loadOverrides() },
      null,
      2,
    );
  }
}
export default AppsGroupsTool;
