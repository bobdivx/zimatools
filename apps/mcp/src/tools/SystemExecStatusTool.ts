import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { getJob, loadSettings, recentJobs } from "../lib/systemExec.js";

interface SystemExecStatusInput {
  jobId?: string;
}

class SystemExecStatusTool extends MCPTool<SystemExecStatusInput> {
  name = "system.exec_status";
  title = "Command status";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description =
    "Read-only. With jobId: status, exit code, duration and (capped, masked) output of a system.exec job (status running|ok|failed|timeout|lost). " +
    "Without jobId: whether system.exec is enabled on this NAS and the last jobs.";

  schema = {
    jobId: { type: z.string().optional(), description: "Job id returned by system.exec." },
  };

  async execute(input: SystemExecStatusInput) {
    if (input.jobId) {
      const job = getJob(input.jobId.trim());
      return job ? JSON.stringify(job, null, 2) : JSON.stringify({ error: "unknown job", jobId: input.jobId });
    }
    const s = loadSettings();
    return JSON.stringify(
      {
        enabled: s.enabled,
        lockedByEnv: s.locked,
        howToEnable: s.enabled ? null : "Only the NAS admin can enable it, in the ZimaTools dashboard (MCP page > Commands).",
        jobs: recentJobs(10),
      },
      null,
      2,
    );
  }
}

export default SystemExecStatusTool;
