import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { listBackups } from "../lib/configBackup.js";

class DockerConfigListBackupsTool extends MCPTool<{ dummy?: string }> {
  name = "docker_config.list_backups";
  title = "List Docker config backups";
  annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  description = "Read-only. Lists the Docker configuration snapshots made by docker_config.backup (id, date, ZimaTools version, host, number of containers and compose files), newest first.";
  schema = { dummy: { type: z.string().optional(), description: "ignored" } };
  async execute() {
    return JSON.stringify({ backups: listBackups() }, null, 2);
  }
}
export default DockerConfigListBackupsTool;
