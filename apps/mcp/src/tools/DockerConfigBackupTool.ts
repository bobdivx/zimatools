import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { createBackup } from "../lib/configBackup.js";

class DockerConfigBackupTool extends MCPTool<{ names?: string[]; note?: string }> {
  name = "docker_config.backup";
  title = "Back up Docker app configuration";
  annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  description =
    "Creates a timestamped snapshot of the Docker app configuration in the ZimaTools data folder (<data>/config-backups/<id>, root-only): the compose YAML (and .env) of every ZimaOS / CasaOS / compose app, the full `docker inspect` of each container, image references and digests, plus a rebuilt-compose.yml usable to migrate to another machine. " +
    "Only writes inside the ZimaTools data folder; containers are not touched. The snapshot can contain environment secrets — they are stored privately and never printed.";
  schema = {
    names: { type: z.array(z.string()).optional(), description: "Only these containers (default: all)." },
    note: { type: z.string().optional(), description: "Optional label stored with the snapshot." },
  };
  async execute(input: { names?: string[]; note?: string }) {
    const r = await createBackup({ names: input.names, note: input.note });
    return JSON.stringify(
      {
        id: r.id,
        path: r.path,
        createdAt: r.createdAt,
        containers: r.containers.map((c) => ({ name: c.name, image: c.image, composeProject: c.compose?.project ?? null, composeFiles: c.compose?.files.map((f) => f.original) ?? [] })),
        skippedFiles: r.skippedFiles,
      },
      null,
      2,
    );
  }
}
export default DockerConfigBackupTool;
