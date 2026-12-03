import { readdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

export interface RealTool {
  name: string;
  className: string;
  description: string;
}

/**
 * Liste des outils réellement chargés par le serveur MCP : on applique les règles du chargeur de
 * mcp-framework (fichiers .js/.ts de `tools/`, export par défaut instanciable avec un `name` et une
 * `toolDefinition`). Un fichier sans export (outil commenté) n'est donc jamais compté.
 */
export async function loadRealTools(dir = fileURLToPath(new URL("../tools/", import.meta.url))): Promise<RealTool[]> {
  const files = (await readdir(dir)).filter(
    (f) => /\.(js|ts)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.(test|spec)\.(js|ts)$/.test(f) && !/^BaseTool\./.test(f),
  );
  const found: RealTool[] = [];
  for (const file of files.sort()) {
    try {
      const mod = await import(pathToFileURL(join(dir, file)).href);
      const Cls = mod.default;
      if (typeof Cls !== "function") continue;
      const tool = new Cls();
      if (typeof tool?.name !== "string" || !tool.toolDefinition || typeof tool.toolCall !== "function") continue;
      found.push({ name: tool.name, className: Cls.name, description: String(tool.description ?? "") });
    } catch {
      // même comportement que le serveur : un fichier invalide est ignoré
    }
  }
  return found;
}
