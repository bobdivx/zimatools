import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { checkUpdates, recentJobs } from "../lib/appUpdates.js";

class AppsUpdateCheckTool extends MCPTool<{ names?: string[] }> {
  name = "apps.update_check";
  title = "Check app image updates";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
  description =
    "Read-only. For each container, compares the digest of its image tag in the registry (HEAD on the manifest, nothing is pulled) with the local image digest, and reports update_available / up_to_date / untracked (bare id or locally built) / pinned (by digest) / error. " +
    "Also flags protected containers (protection list: ollama, popcornn-server, zimatools*, devforge* by default) and returns the recent update jobs. Public registries only (Docker Hub, ghcr.io, quay.io, …); private images report an access error.";
  schema = {
    names: { type: z.array(z.string()).optional(), description: "Only these container names (default: all)." },
  };
  async execute(input: { names?: string[] }) {
    const r = await checkUpdates({ names: input.names });
    const counts = r.results.reduce<Record<string, number>>((acc, x) => ((acc[x.state] = (acc[x.state] || 0) + 1), acc), {});
    return JSON.stringify({ checkedAt: r.checkedAt, counts, protection: r.protection, results: r.results, recentJobs: recentJobs(5) }, null, 2);
  }
}
export default AppsUpdateCheckTool;
