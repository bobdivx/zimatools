import { MCPTool } from "mcp-framework";
import { z } from "zod";
import { DockerSSH } from "../lib/dockerSSH.js";
import { listAppsGrouped } from "../lib/zimaApps.js";

interface ListDockerContainersInput {
  message?: string;
}

class ListDockerContainersTool extends MCPTool<ListDockerContainersInput> {
  name = "list_docker_containers_zimaos";
  title = "List Docker containers";
  annotations = { readOnlyHint: true, openWorldHint: false };
  description = "List all Docker containers deployed on your ZimaOS. Returns information about running and stopped containers including their IDs, names, status, and images.";

  schema = {
    message: {
      type: z.string().optional(),
      description: "Optionnel, ignoré (compatibilité).",
    },
  };

  async execute(input: ListDockerContainersInput) {
    try {
      const containers = await DockerSSH.listContainers();
      if (!containers || containers.length === 0) {
        return "No Docker containers found on ZimaOS";
      }
      
      // Regroupement (best effort, additif) : une ligne « Group » en plus par conteneur.
      const groupOf: Record<string, string> = {};
      try {
        const grouped = await listAppsGrouped();
        for (const a of grouped.apps) if (a.group) groupOf[a.name] = `${a.group.name}${a.group.section === "services" ? "" : ` / ${a.group.section}`}`;
      } catch {
        /* sans groupes */
      }

      return containers.map((container: any) => {
        return `Container ID: ${container.id || 'N/A'}\n` +
               `Name: ${container.name || 'N/A'}\n` +
               `Image: ${container.image || 'N/A'}\n` +
               `Status: ${container.status || 'N/A'}\n` +
               `State: ${container.state || 'N/A'}\n` +
               `Created: ${container.created || 'N/A'}\n` +
               `Ports: ${container.ports || 'N/A'}\n` +
               (groupOf[container.name] ? `Group: ${groupOf[container.name]}\n` : '') +
               `---`;
      }).join('\n');
    } catch (error: any) {
      return `Failed to list Docker containers: ${error.message || error}`;
    }
  }
}

export default ListDockerContainersTool;
