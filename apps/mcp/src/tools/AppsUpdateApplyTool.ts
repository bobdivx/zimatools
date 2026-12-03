import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { getJob, startAppUpdate, UpdateRefused, waitForJob } from "../lib/appUpdates.js";

interface Input {
  name?: string;
  confirm?: boolean;
  job_id?: string;
  timeout_sec?: number;
  wait_sec?: number;
}

class AppsUpdateApplyTool extends MCPTool<Input> {
  name = "apps.update_apply";
  title = "Update an app (with automatic rollback)";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
  description =
    "DESTRUCTIVE: updates ONE container to the newest image of its tag. Requires `confirm=true` and refuses containers on the protection list (ollama, popcornn-server, zimatools*, devforge* by default). " +
    "Steps: save the full container config and tag the old image (zimatools-rollback/<name>:<ts>), pull, recreate the container with the same config (volumes untouched), then verify — Docker healthcheck must become healthy, or without healthcheck the container must keep running without restarting. " +
    "On failure the new container is removed and the previous container and image are restored automatically. Runs as a background job; pass `job_id` (without name) to read the status of a job. Run apps.update_check first and only call this after the user agreed.";
  schema = {
    name: { type: z.string().optional(), description: "Container name to update." },
    confirm: { type: z.boolean().optional(), description: "Must be true: the container is stopped and recreated." },
    job_id: { type: z.string().optional(), description: "Read the status of an existing job instead of starting one." },
    timeout_sec: { type: z.number().optional(), description: "Max seconds for the new container to become healthy (default 120)." },
    wait_sec: { type: z.number().optional(), description: "Seconds to wait for the job before returning (default 45, max 55)." },
  };
  async execute(input: Input) {
    if (input.job_id && !input.name) {
      return JSON.stringify(getJob(input.job_id) ?? { error: "unknown job" }, null, 2);
    }
    try {
      const job = await startAppUpdate({ name: String(input.name || ""), confirm: input.confirm === true, timeoutSec: input.timeout_sec });
      const waited = await waitForJob(job.id, Math.max(0, Math.min(input.wait_sec ?? 45, 55)) * 1000);
      return JSON.stringify(waited ?? job, null, 2);
    } catch (e: any) {
      if (e instanceof UpdateRefused) return JSON.stringify({ refused: true, reason: e.message });
      return JSON.stringify({ error: e?.message || String(e) });
    }
  }
}
export default AppsUpdateApplyTool;
