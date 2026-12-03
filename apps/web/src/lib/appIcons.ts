// Icônes et rangement des apps : label CasaOS/ZimaOS d'abord, puis logo connu d'après l'image
// (dashboard-icons via jsDelivr), puis avatar à initiales (géré par AppIcon).
export interface IconApp {
  name: string;
  title?: string;
  image: string;
  icon?: string | null;
  running?: boolean;
}

const CDN = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/";

/** [motif sur « image nom », nom de l'icône dashboard-icons]. Seules des icônes qui existent. */
const KNOWN: Array<[RegExp, string]> = [
  [/pocket-?id/, "pocket-id"],
  [/oauth2-proxy/, "oauth2-proxy"],
  [/cloudflared|cloudflare/, "cloudflare"],
  [/home-?assistant/, "home-assistant"],
  [/mosquitto/, "mosquitto"],
  [/ollama/, "ollama"],
  [/qbittorrent/, "qbittorrent"],
  [/rustdesk/, "rustdesk"],
  [/traefik/, "traefik"],
  [/postgres/, "postgres"],
  [/mariadb/, "mariadb"],
  [/mysql/, "mysql"],
  [/mongo/, "mongodb"],
  [/redis|valkey/, "redis"],
  [/coolify/, "coolify"],
  [/github-runner|actions-runner/, "github"],
  [/nvpair|nvidia/, "nvidia"],
  [/jellyfin/, "jellyfin"],
  [/plex/, "plex"],
  [/immich/, "immich"],
  [/nextcloud/, "nextcloud"],
  [/vaultwarden/, "vaultwarden"],
  [/uptime-kuma/, "uptime-kuma"],
  [/pi-?hole/, "pi-hole"],
  [/adguard/, "adguard-home"],
  [/portainer/, "portainer"],
  [/grafana/, "grafana"],
  [/prometheus/, "prometheus"],
  [/nginx/, "nginx"],
  [/syncthing/, "syncthing"],
  [/sonarr/, "sonarr"],
  [/radarr/, "radarr"],
  [/prowlarr/, "prowlarr"],
  [/jackett/, "jackett"],
  [/open-?webui/, "open-webui"],
  [/n8n/, "n8n"],
  [/gitea/, "gitea"],
  [/ghost/, "ghost"],
  [/wireguard/, "wireguard"],
  [/tailscale/, "tailscale"],
  [/^docker:|\/docker:|\bdocker:\d/, "docker"],
];

/** Sources d'icône à essayer dans l'ordre ; l'avatar à initiales prend le relais après la dernière. */
export function iconSources(app: IconApp): string[] {
  const out: string[] = [];
  if (app.icon && /^(https?:|data:|\/)/i.test(app.icon)) out.push(app.icon);
  const hay = `${app.image || ""} ${app.name || ""}`.toLowerCase();
  const hit = KNOWN.find(([re]) => re.test(hay));
  if (hit) out.push(`${CDN}${hit[1]}.png`);
  return out;
}

export type CategoryId = "apps" | "deploiements" | "runners" | "systeme";

export const CATEGORIES: Array<{ id: CategoryId; label: string }> = [
  { id: "apps", label: "Applications" },
  { id: "deploiements", label: "DevForge & Coolify" },
  { id: "runners", label: "Runners CI" },
  { id: "systeme", label: "Système & build" },
];

export function categoryOf(app: IconApp): CategoryId {
  const n = (app.name || "").toLowerCase();
  const img = (app.image || "").toLowerCase();
  if (n.startsWith("github-runner")) return "runners";
  if (n.startsWith("buildx_buildkit") || n.startsWith("coolify-")) return "systeme";
  // df-<hex> = déploiements DevForge ; <24 caractères>-<horodatage> = déploiements Coolify (non vérifié)
  if (/^df-[0-9a-f]{6,}/.test(n) || n.startsWith("devforge") || /^[a-z0-9]{24}(-\d+)?$/.test(n)) return "deploiements";
  if (img.includes("devforge")) return "deploiements";
  return "apps";
}

export function displayName(app: IconApp): string {
  return (app.title || app.name || "").trim();
}

/** En cours d'abord, puis ordre alphabétique « naturel » (insensible à la casse, chiffres compris). */
export function compareApps(a: IconApp, b: IconApp): number {
  return (
    Number(Boolean(b.running)) - Number(Boolean(a.running)) ||
    displayName(a).localeCompare(displayName(b), "fr", { numeric: true, sensitivity: "base" })
  );
}
