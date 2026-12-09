import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { DEFAULT_TIMEOUT_SEC, ExecRefused, MAX_TIMEOUT_SEC, runCommand } from "../lib/systemExec.js";

interface SystemExecInput {
  command: string;
  confirm: boolean;
  root?: boolean;
  timeoutSec?: number;
  cwd?: string;
  background?: boolean;
}

class SystemExecTool extends MCPTool<SystemExecInput> {
  name = "system.exec";
  title = "Run a command on the NAS";
  annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
  description =
    "DESTRUCTIVE: runs a shell command (bash -c) on the ZimaOS host. DISABLED by default: only the NAS admin can enable it from the ZimaTools dashboard (MCP page > Commands); it cannot be enabled through MCP. " +
    "Requires confirm=true, which you may only set after the user explicitly agreed to this exact command. " +
    "Runs as an unprivileged user unless root=true. Timeout " + DEFAULT_TIMEOUT_SEC + " s by default (max " + MAX_TIMEOUT_SEC + " s); output is capped (64 KiB per stream) and obvious secrets are masked. " +
    "For anything longer than ~60 s use background=true and poll system.exec_status with the returned job id. " +
    "Every call (including refusals) is written to an audit log the admin can read. A deny list refuses known-dangerous commands (stopping/modifying the ollama and popcornn-server containers, chmod on /tmp...); it is a guard rail, not a sandbox.";

  schema = {
    command: { type: z.string(), description: "Shell command, run with bash -c (pipes and && allowed)." },
    confirm: { type: z.boolean(), description: "Must be true; only after the user agreed to this exact command." },
    root: { type: z.boolean().optional(), description: "Run as root (default false: unprivileged user nobody)." },
    timeoutSec: { type: z.number().optional(), description: "Timeout in seconds (default " + DEFAULT_TIMEOUT_SEC + ", max " + MAX_TIMEOUT_SEC + ")." },
    cwd: { type: z.string().optional(), description: "Absolute working directory (default /root for root, /tmp otherwise)." },
    background: { type: z.boolean().optional(), description: "Return at once with a job id; read the result with system.exec_status." },
  };

  async execute(input: SystemExecInput) {
    try {
      const job = await runCommand({ ...input, who: "mcp" });
      return JSON.stringify(job, null, 2);
    } catch (e: any) {
      if (e instanceof ExecRefused) return JSON.stringify({ refused: true, reason: e.code, message: e.message }, null, 2);
      return JSON.stringify({ refused: true, reason: "error", message: e?.message || String(e) }, null, 2);
    }
  }
}

export default SystemExecTool;
