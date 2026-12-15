import { isLoopbackHost } from "../oauth/policy.js";
import { APP_VERSION } from "./version.js";
import { loadRealTools, type RealTool } from "./toolRegistry.js";

export type McpToolCategoryId = "fichiers" | "docker" | "storage" | "hardware" | "gpu" | "system";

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

/** Version réelle (VERSION.json du module, sinon package.json) : voir lib/version.ts. */
export const MCP_VERSION = APP_VERSION;

/**
 * Métadonnées de présentation (titres, résumés lisibles). Elles ne décident PAS de la liste des
 * outils : celle-ci vient des outils réellement chargés par le serveur MCP (`mcpCategories()`).
 */
export const MCP_CATEGORIES: McpToolCategory[] = [
  {
    id: "fichiers",
    title: "Files",
    description: "Read NAS storage directly on disk (allowed roots, default /media and /DATA); writing is off until the admin enables it.",
    tools: [
      {
        name: "list_directory_zimaos",
        className: "ListDirectory",
        summary: "Lists files and folders of a NAS path, prefixed [FILE] / [DIR], with size and date.",
        enabled: true,
      },
      {
        name: "read_file_from_zimaos",
        className: "ReadFile",
        summary: "Reads a text file on the NAS (256 KiB by default, paged with offset).",
        enabled: true,
      },
      {
        name: "write_file_zimaos",
        className: "WriteFile",
        summary: "Writes or creates a file on the NAS (admin must enable writing).",
        enabled: true,
      },
      {
        name: "edit_file_zimaos",
        className: "EditFile",
        summary: "Edits an existing file: exact text replacement or full content (admin must enable writing).",
        enabled: true,
      },
      {
        name: "search_file_zimaos",
        className: "SearchFile",
        summary: "Searches files by name (optionally content) under the allowed roots.",
        enabled: true,
      },
      {
        name: "get_file_info_zimaos",
        className: "Getfileinfo",
        summary: "File metadata: size, type, permissions, owner, dates.",
        enabled: true,
      },
      {
        name: "create_directory_zimaos",
        className: "Createdirectory",
        summary: "Creates a folder on the NAS (admin must enable writing).",
        enabled: true,
      },
      {
        name: "list_allowed_directories_zimaos",
        className: "ListAllowedDirectories",
        summary: "Roots the file tools can access, and whether writing is on.",
        enabled: true,
      },
    ],
  },
  {
    id: "docker",
    title: "Docker",
    description: "Inventory, lifecycle, image updates and configuration backups of ZimaOS containers.",
    tools: [
      {
        name: "list_docker_containers_zimaos",
        className: "ListDockerContainers",
        summary: "Lists all containers (id, name, image, state, ports).",
        enabled: true,
      },
      {
        name: "start_docker_container_zimaos",
        className: "StartDockerContainer",
        summary: "Starts a container identified by name or id.",
        enabled: true,
      },
      {
        name: "stop_docker_container_zimaos",
        className: "StopDockerContainer",
        summary: "Stops a container. Do not use on ollama / popcornn-server.",
        enabled: true,
      },
      {
        name: "restart_docker_container_zimaos",
        className: "RestartDockerContainer",
        summary: "Restarts a container without removing it.",
        enabled: true,
      },
      {
        name: "get_docker_container_logs_zimaos",
        className: "GetDockerContainerLogs",
        summary: "Last log lines of a container.",
        enabled: true,
      },
      {
        name: "get_docker_container_info_zimaos",
        className: "GetDockerContainerInfo",
        summary: "Detailed inspect of a container (image, networks, mounts).",
        enabled: true,
      },
      {
        name: "apps.groups",
        className: "AppsGroups",
        summary: "Containers grouped into apps (DevForge + its deployed df-* apps, compose projects, name prefixes); read-only.",
        enabled: true,
      },
      {
        name: "apps.update_check",
        className: "AppsUpdateCheck",
        summary: "Registry digest vs local digest for every container (nothing pulled); flags protected apps.",
        enabled: true,
      },
      {
        name: "apps.update_apply",
        className: "AppsUpdateApply",
        summary: "Updates one container (confirm=true): backup, pull, recreate, health check, automatic rollback.",
        enabled: true,
      },
      {
        name: "docker_config.backup",
        className: "DockerConfigBackup",
        summary: "Timestamped snapshot of compose files and docker inspect specs in the ZimaTools data folder.",
        enabled: true,
      },
      {
        name: "docker_config.list_backups",
        className: "DockerConfigListBackups",
        summary: "Lists configuration snapshots (read-only).",
        enabled: true,
      },
      {
        name: "docker_config.restore",
        className: "DockerConfigRestore",
        summary: "Dry-run diff by default; restores compose files / missing containers with confirm=true, or exports for migration.",
        enabled: true,
      },
    ],
  },
  {
    id: "storage",
    title: "Disks",
    description: "Disk health (read-only): SMART, RAID, HDD spin state, space and alerts — plus a guarded fix for ghost volumes.",
    tools: [
      {
        name: "disks.health",
        className: "DisksHealth",
        summary: "Disks, RAID arrays, mounts and alerts in one call; never wakes sleeping HDDs.",
        enabled: true,
      },
      {
        name: "disks.smart",
        className: "DisksSmart",
        summary: "Full SMART report of one disk (attributes or NVMe health log).",
        enabled: true,
      },
      {
        name: "disks.raid",
        className: "DisksRaid",
        summary: "md RAID arrays: degraded, missing or failed members, rebuild progress.",
        enabled: true,
      },
      {
        name: "disks.power_state",
        className: "DisksPowerState",
        summary: "hdparm -C spin state of each disk, without waking it.",
        enabled: true,
      },
      {
        name: "disks.usage",
        className: "DisksUsage",
        summary: "Size, used and free space per real filesystem.",
        enabled: true,
      },
      {
        name: "disks.alerts",
        className: "DisksAlerts",
        summary: "Only the storage problems, by severity, with the threshold that triggered them.",
        enabled: true,
      },
      {
        name: "storage.stale_volumes",
        className: "StorageStaleVolumes",
        summary: "Ghost volumes left in ZimaOS after a RAID was recreated (duplicates, missing UUID or disks).",
        enabled: true,
      },
      {
        name: "storage.stale_volume_remove",
        className: "StorageStaleVolumeRemove",
        summary: "Preview, then remove one ghost entry (confirm=true) after a database backup; restorable.",
        enabled: true,
      },
    ],
  },
  {
    id: "hardware",
    title: "Hardware",
    description: "Read-only CPU, board, BIOS, RAM, sensors, fans, GPUs and resource-hungry processes or containers.",
    tools: [
      {
        name: "hardware.info",
        className: "HardwareInfo",
        summary: "CPU, RAM modules, motherboard, BIOS, GPUs (NVIDIA, AMD) and load.",
        enabled: true,
      },
      {
        name: "hardware.sensors",
        className: "HardwareSensors",
        summary: "Temperatures and fans from hwmon (fans are read only).",
        enabled: true,
      },
      {
        name: "hardware.top_processes",
        className: "HardwareTopProcesses",
        summary: "Busiest host processes by CPU or memory, with their container.",
        enabled: true,
      },
      {
        name: "hardware.top_containers",
        className: "HardwareTopContainers",
        summary: "Containers ranked by CPU or memory (docker stats).",
        enabled: true,
      },
    ],
  },
  {
    id: "gpu",
    title: "GPU",
    description: "VRAM arbiter: exclusive (popcorn) or shared reservations, wait/SSE, priority preemption.",
    tools: [
      {
        name: "gpu.status",
        className: "GpuStatus",
        summary: "nvidia-smi (or stub), leases/reservations, free VRAM, queue and priorities.",
        enabled: true,
      },
      {
        name: "gpu.acquire",
        className: "GpuAcquire",
        summary: "Requests a lease (exclusive or shared vramMiB). wait=true blocks until granted. A higher priority preempts.",
        enabled: true,
      },
      {
        name: "gpu.release",
        className: "GpuRelease",
        summary: "Releases a lease/reservation and promotes the queue if enough VRAM is free.",
        enabled: true,
      },
      {
        name: "gpu.queue_list",
        className: "GpuQueueList",
        summary: "Leases/reservations and queue, without querying nvidia-smi.",
        enabled: true,
      },
      {
        name: "gpu.set_priority",
        className: "GpuSetPriority",
        summary: "Sets a client's priority (default popcorn 100, ollama 50, agents 25).",
        enabled: true,
      },
    ],
  },
  {
    id: "system",
    title: "ZimaTools",
    description: "Updates of the ZimaTools module itself, and admin-enabled shell commands on the NAS.",
    tools: [
      {
        name: "zimatools.update_check",
        className: "ZimatoolsUpdateCheck",
        summary: "Installed version, latest module-v* release and last self-update result (read-only).",
        enabled: true,
      },
      {
        name: "zimatools.update_apply",
        className: "ZimatoolsUpdateApply",
        summary: "Downloads, verifies (SHA-256), backs up and installs a release; detached job with automatic rollback.",
        enabled: true,
      },
      {
        name: "system.exec",
        className: "SystemExec",
        summary: "Runs a shell command on the NAS (root optional). Off until the admin enables it; confirm, timeout, deny list, audit log.",
        enabled: true,
      },
      {
        name: "system.exec_status",
        className: "SystemExecStatus",
        summary: "Status and output of a background command, or whether system.exec is enabled (read-only).",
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
  if (name.startsWith("zimatools.") || name.startsWith("system.")) return "system";
  if (name.startsWith("disks.")) return "storage";
  if (name.startsWith("hardware.")) return "hardware";
  if (name.startsWith("apps.") || name.includes("docker")) return "docker";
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
