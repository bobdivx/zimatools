import { isLoopbackHost } from "../oauth/policy.js";
import { loadRealTools, type RealTool } from "./toolRegistry.js";

export type McpToolCategoryId = "fichiers" | "docker" | "gpu";

export interface McpToolInfo {
  name: string;
  className: string;
  summary: string;
  enabled: boolean;
}

export interface McpToolCategory {
  id: McpToolCategoryId;
  title: string;
  description: string;
  tools: McpToolInfo[];
}

export const MCP_VERSION = "0.1.0";

/**
 * Métadonnées de présentation (titres, résumés lisibles). Elles ne décident PAS de la liste des
 * outils : celle-ci vient des outils réellement chargés par le serveur MCP (`mcpCategories()`).
 */
export const MCP_CATEGORIES: McpToolCategory[] = [
  {
    id: "fichiers",
    title: "Fichiers",
    description: "Lecture et modification du stockage ZimaOS via l'API fichiers.",
    tools: [
      {
        name: "list_directory_zimaos",
        className: "ListDirectory",
        summary: "Liste fichiers et dossiers d'un chemin ZimaOS, avec prefixe [FILE] / [DIR].",
        enabled: true,
      },
      {
        name: "read_file_from_zimaos",
        className: "ReadFile",
        summary: "Lit le contenu complet d'un fichier sur le NAS.",
        enabled: true,
      },
      {
        name: "write_file_zimaos",
        className: "WriteFile",
        summary: "Ecrit ou cree un fichier sur ZimaOS.",
        enabled: true,
      },
      {
        name: "edit_file_zimaos",
        className: "EditFile",
        summary: "Modifie un fichier existant (remplacement cible).",
        enabled: true,
      },
      {
        name: "search_file_zimaos",
        className: "SearchFile",
        summary: "Recherche un fichier par nom dans l'arborescence ZimaOS.",
        enabled: true,
      },
      {
        name: "get_file_info_zimaos",
        className: "Getfileinfo",
        summary: "Metadonnees d'un fichier : taille, type, dates.",
        enabled: true,
      },
      {
        name: "create_directory_zimaos",
        className: "Createdirectory",
        summary: "Cree un dossier sur ZimaOS.",
        enabled: true,
      },
      {
        name: "list_allowed_directories_zimaos",
        className: "ListAllowedDirectories",
        summary: "Chemins ZimaOS accessibles par les outils fichiers.",
        enabled: true,
      },
    ],
  },
  {
    id: "docker",
    title: "Docker",
    description: "Inventaire et cycle de vie des conteneurs ZimaOS (via docker.sock ou SSH).",
    tools: [
      {
        name: "list_docker_containers_zimaos",
        className: "ListDockerContainers",
        summary: "Liste tous les conteneurs (id, nom, image, etat, ports).",
        enabled: true,
      },
      {
        name: "start_docker_container_zimaos",
        className: "StartDockerContainer",
        summary: "Demarre un conteneur identifie par nom ou id.",
        enabled: true,
      },
      {
        name: "stop_docker_container_zimaos",
        className: "StopDockerContainer",
        summary: "Arrete un conteneur. A n'utiliser que hors ollama / popcornn-server.",
        enabled: true,
      },
      {
        name: "restart_docker_container_zimaos",
        className: "RestartDockerContainer",
        summary: "Redemarre un conteneur sans le retirer.",
        enabled: true,
      },
      {
        name: "get_docker_container_logs_zimaos",
        className: "GetDockerContainerLogs",
        summary: "Dernieres lignes de logs d'un conteneur.",
        enabled: true,
      },
      {
        name: "get_docker_container_info_zimaos",
        className: "GetDockerContainerInfo",
        summary: "Inspect detaille d'un conteneur (image, reseaux, mounts).",
        enabled: true,
      },
    ],
  },
  {
    id: "gpu",
    title: "GPU",
    description: "Arbitre VRAM: exclusif (popcorn) ou reservations partagees, wait/SSE, preemption par priorite.",
    tools: [
      {
        name: "gpu.status",
        className: "GpuStatus",
        summary: "nvidia-smi (ou stub), leases/reservations, VRAM libre, file et priorites.",
        enabled: true,
      },
      {
        name: "gpu.acquire",
        className: "GpuAcquire",
        summary: "Demande un lease (exclusif ou vramMiB partage). wait=true bloque jusqu'au grant. Une priorite plus haute preempte.",
        enabled: true,
      },
      {
        name: "gpu.release",
        className: "GpuRelease",
        summary: "Relache un lease/reservation et promeut la file si assez de VRAM.",
        enabled: true,
      },
      {
        name: "gpu.queue_list",
        className: "GpuQueueList",
        summary: "Leases/reservations et file d'attente, sans requeter nvidia-smi.",
        enabled: true,
      },
      {
        name: "gpu.set_priority",
        className: "GpuSetPriority",
        summary: "Fixe la priorite d'un client (defaut popcorn 100, ollama 50, agents 25).",
        enabled: true,
      },
    ],
  },
];

export function mcpUrlForHost(hostname: string, port: number, endpoint: string): string | null {
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const publicBase = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  if (publicBase) return `${publicBase}${path}`;
  if (isLoopbackHost(hostname)) return null;
  // Port 80/443 → pas de :port dans l'URL publique
  if (port === 80) return `http://${hostname}${path}`;
  if (port === 443) return `https://${hostname}${path}`;
  return `http://${hostname}:${port}${path}`;
}

function usableOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (isLoopbackHost(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** URL MCP publique : PUBLIC_BASE_URL, sinon l'hôte vu par le proxy (jamais 127.0.0.1). */
export function mcpPublicUrl(
  c: { req: { header: (name: string) => string | undefined } },
  endpoint: string,
  fallbackHostname: string,
  fallbackPort: number,
): string | null {
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const publicBase = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  if (publicBase) return `${publicBase}${path}`;

  const fromOrigin = usableOrigin(c.req.header("origin") || "");
  if (fromOrigin) return `${fromOrigin}${path}`;
  const fromReferer = usableOrigin(c.req.header("referer") || "");
  if (fromReferer) return `${fromReferer}${path}`;

  const xfProto = (c.req.header("x-forwarded-proto") || "http").split(",")[0].trim();
  const xfHost = (c.req.header("x-forwarded-host") || "").split(",")[0].trim();
  if (xfHost && !isLoopbackHost(xfHost)) return `${xfProto}://${xfHost}${path}`;

  const host = (c.req.header("host") || "").split(",")[0].trim();
  if (host && !isLoopbackHost(host)) {
    const proto = (c.req.header("x-forwarded-proto") || "http").split(",")[0].trim();
    return `${proto}://${host}${path}`;
  }

  return mcpUrlForHost(fallbackHostname, fallbackPort, endpoint);
}

export async function probeMcpHttp(
  port: number,
  endpoint: string,
): Promise<{ reachable: boolean; status?: number; error?: string; authRequired: boolean }> {
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const url = `http://127.0.0.1:${port}${path}`;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2500),
    });
    // 401 = OAuth exigé, 400 = ancienne réponse sans session : le serveur répond.
    return {
      reachable: res.status > 0 && res.status < 500,
      status: res.status,
      authRequired: res.status === 401,
    };
  } catch (error: any) {
    return { reachable: false, authRequired: false, error: error?.message || String(error) };
  }
}

function categoryOf(name: string): McpToolCategoryId {
  if (name.startsWith("gpu.")) return "gpu";
  if (name.includes("docker")) return "docker";
  return "fichiers";
}

/** Catalogue dérivé de la liste réelle (même chargeur que le serveur MCP) : jamais d'écart avec tools/list. */
export function buildCatalog(real: RealTool[]): McpToolCategory[] {
  const meta = new Map<string, McpToolInfo>();
  for (const cat of MCP_CATEGORIES) for (const tool of cat.tools) meta.set(tool.name, tool);
  const byCat = new Map<McpToolCategoryId, McpToolInfo[]>(MCP_CATEGORIES.map((c) => [c.id, []]));
  const order = (name: string) => {
    let i = 0;
    for (const cat of MCP_CATEGORIES) for (const tool of cat.tools) { if (tool.name === name) return i; i++; }
    return Number.MAX_SAFE_INTEGER;
  };
  for (const tool of [...real].sort((a, b) => order(a.name) - order(b.name) || a.name.localeCompare(b.name))) {
    const known = meta.get(tool.name);
    byCat.get(categoryOf(tool.name))!.push({
      name: tool.name,
      className: known?.className ?? tool.className,
      summary: known?.summary ?? tool.description,
      enabled: true,
    });
  }
  return MCP_CATEGORIES.map((cat) => ({ ...cat, tools: byCat.get(cat.id)! })).filter((cat) => cat.tools.length > 0);
}

let catalogPromise: Promise<McpToolCategory[]> | null = null;

export function mcpCategories(): Promise<McpToolCategory[]> {
  catalogPromise ??= loadRealTools().then(buildCatalog);
  return catalogPromise;
}
