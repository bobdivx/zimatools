// Turning a `docker inspect` result back into a create request, and back into a readable
// compose file. Shared by the image watchdog, app updates and config backups.

export interface DockerInspect {
  Id: string;
  Name?: string;
  Image: string;
  Created?: string;
  Config: Record<string, any> & {
    Image?: string;
    Env?: string[];
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
    Labels?: Record<string, string> | null;
    ExposedPorts?: Record<string, unknown> | null;
    Volumes?: Record<string, unknown> | null;
    Healthcheck?: { Test?: string[] } | null;
  };
  HostConfig: Record<string, any>;
  NetworkSettings?: { Networks?: Record<string, Record<string, any>> };
  Mounts?: Array<{ Type: string; Name?: string; Source?: string; Destination: string; RW?: boolean; Mode?: string }>;
  State?: { Running?: boolean; Status?: string; RestartCount?: number; Health?: { Status?: string } };
  RestartCount?: number;
}

export interface ImageConfig {
  Env?: string[] | null;
  Cmd?: string[] | null;
  Entrypoint?: string[] | null;
  WorkingDir?: string;
  User?: string;
  Labels?: Record<string, string> | null;
  ExposedPorts?: Record<string, unknown> | null;
  Volumes?: Record<string, unknown> | null;
  Healthcheck?: unknown;
}

export function stripName(name: string): string {
  return String(name || "").replace(/^\//, "");
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Removes from a container config the values it simply inherited from its (old) image, so that a
 * recreated container picks up the NEW image's defaults (env such as *_VERSION, CMD, entrypoint,
 * labels…) instead of freezing the old ones. Values the user set explicitly are kept.
 */
export function stripImageDefaults(config: DockerInspect["Config"], image: ImageConfig | null | undefined): DockerInspect["Config"] {
  if (!image) return { ...config };
  const out: DockerInspect["Config"] = { ...config };
  const imgEnv = new Set(image.Env || []);
  if (Array.isArray(config.Env)) out.Env = config.Env.filter((e) => !imgEnv.has(e));
  if (same(config.Cmd, image.Cmd)) delete out.Cmd;
  if (same(config.Entrypoint, image.Entrypoint)) delete out.Entrypoint;
  if (config.WorkingDir === image.WorkingDir) delete out.WorkingDir;
  if (config.User === image.User) delete out.User;
  if (same(config.Healthcheck, image.Healthcheck)) delete out.Healthcheck;
  if (config.Labels && image.Labels) {
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(config.Labels)) if (image.Labels[k] !== v) labels[k] = v;
    out.Labels = labels;
  }
  if (config.ExposedPorts && image.ExposedPorts) {
    const ports: Record<string, unknown> = {};
    for (const k of Object.keys(config.ExposedPorts)) if (!(k in image.ExposedPorts)) ports[k] = {};
    out.ExposedPorts = ports;
  }
  if (config.Volumes && image.Volumes) {
    const vols: Record<string, unknown> = {};
    for (const k of Object.keys(config.Volumes)) if (!(k in image.Volumes)) vols[k] = {};
    out.Volumes = vols;
  }
  return out;
}

/**
 * `POST /containers/create` body. Only the primary network is attached at creation (older Docker
 * Engines reject several endpoints); `extraNetworks` must be connected afterwards.
 */
export function buildCreateRequest(
  inspect: DockerInspect,
  imageRef: string,
  opts: { imageDefaults?: ImageConfig | null } = {},
): { body: Record<string, any>; extraNetworks: Array<{ name: string; endpoint: Record<string, any> }> } {
  const config = stripImageDefaults(inspect.Config, opts.imageDefaults);
  config.Image = imageRef;
  // Hostname/Domainname default to the old container id: let Docker pick a new one unless customised
  if (config.Hostname && inspect.Id.startsWith(config.Hostname)) delete config.Hostname;

  const hostConfig = { ...inspect.HostConfig };
  delete hostConfig.Links;

  const networks = Object.entries(inspect.NetworkSettings?.Networks || {});
  const endpoint = (cfg: Record<string, any>) => ({
    IPAMConfig: cfg.IPAMConfig ?? undefined,
    Links: cfg.Links ?? undefined,
    Aliases: (cfg.Aliases || []).filter((a: string) => !inspect.Id.startsWith(a)),
    MacAddress: cfg.MacAddress || undefined,
  });
  const mode = String(hostConfig.NetworkMode || "");
  const shareNs = mode === "host" || mode === "none" || mode.startsWith("container:");
  const primaryName = shareNs ? null : networks.find(([n]) => n === mode)?.[0] ?? networks[0]?.[0] ?? null;
  const endpoints: Record<string, any> = {};
  if (primaryName) endpoints[primaryName] = endpoint(Object.fromEntries(networks)[primaryName] || {});
  const extraNetworks = shareNs
    ? []
    : networks.filter(([n]) => n !== primaryName).map(([name, cfg]) => ({ name, endpoint: endpoint(cfg) }));
  return {
    body: { ...config, HostConfig: hostConfig, NetworkingConfig: { EndpointsConfig: endpoints } },
    extraNetworks,
  };
}

/** Legacy shape used by the image watchdog (all endpoints at once). */
export function buildCreateBody(inspect: DockerInspect, imageRef: string) {
  const { body, extraNetworks } = buildCreateRequest(inspect, imageRef);
  for (const n of extraNetworks) body.NetworkingConfig.EndpointsConfig[n.name] = n.endpoint;
  return body;
}

// ───────────────────────── compose reconstruction ─────────────────────────

const COMPOSE_LABEL = /^com\.docker\.compose\./;

/** Readable compose service rebuilt from `docker inspect` (for migration / documentation). */
export function inspectToComposeService(i: DockerInspect, opts: { redactEnv?: (key: string, value: string) => string } = {}) {
  const hc = i.HostConfig || {};
  const svc: Record<string, any> = { image: i.Config?.Image || i.Image, container_name: stripName(i.Name || "") };
  const restart = hc.RestartPolicy?.Name;
  if (restart && restart !== "no") svc.restart = restart === "on-failure" && hc.RestartPolicy?.MaximumRetryCount ? `on-failure:${hc.RestartPolicy.MaximumRetryCount}` : restart;
  if (i.Config?.Entrypoint?.length) svc.entrypoint = i.Config.Entrypoint;
  if (i.Config?.Cmd?.length) svc.command = i.Config.Cmd;
  if (i.Config?.User) svc.user = i.Config.User;
  if (i.Config?.WorkingDir) svc.working_dir = i.Config.WorkingDir;
  if (i.Config?.Env?.length) {
    svc.environment = i.Config.Env.map((e) => {
      const k = e.split("=")[0];
      const v = e.slice(k.length + 1);
      return opts.redactEnv ? `${k}=${opts.redactEnv(k, v)}` : e;
    });
  }
  const ports: string[] = [];
  for (const [cport, binds] of Object.entries<any>(hc.PortBindings || {})) {
    for (const b of binds || []) {
      const ip = b.HostIp && b.HostIp !== "0.0.0.0" && b.HostIp !== "::" ? `${b.HostIp}:` : "";
      const proto = cport.endsWith("/tcp") ? cport.slice(0, -4) : cport;
      ports.push(`${ip}${b.HostPort ? `${b.HostPort}:` : ""}${proto}`);
    }
  }
  if (ports.length) svc.ports = [...new Set(ports)];
  const volumes = (i.Mounts || [])
    .filter((m) => m.Type === "bind" || m.Type === "volume")
    .map((m) => `${m.Type === "volume" ? m.Name : m.Source}:${m.Destination}${m.RW === false ? ":ro" : ""}`);
  if (volumes.length) svc.volumes = volumes;
  const tmpfs = Object.keys(hc.Tmpfs || {});
  if (tmpfs.length) svc.tmpfs = tmpfs;
  const mode = String(hc.NetworkMode || "");
  const nets = Object.keys(i.NetworkSettings?.Networks || {});
  if (mode === "host" || mode === "none" || mode.startsWith("container:")) svc.network_mode = mode;
  else if (nets.length && !(nets.length === 1 && nets[0] === "bridge")) svc.networks = nets;
  if (hc.Privileged) svc.privileged = true;
  if (hc.CapAdd?.length) svc.cap_add = hc.CapAdd;
  if (hc.CapDrop?.length) svc.cap_drop = hc.CapDrop;
  if (hc.Devices?.length) svc.devices = hc.Devices.map((d: any) => `${d.PathOnHost}:${d.PathInContainer}${d.CgroupPermissions && d.CgroupPermissions !== "rwm" ? `:${d.CgroupPermissions}` : ""}`);
  if (hc.Runtime && hc.Runtime !== "runc") svc.runtime = hc.Runtime;
  if (hc.ExtraHosts?.length) svc.extra_hosts = hc.ExtraHosts;
  if (hc.ShmSize && hc.ShmSize !== 67108864) svc.shm_size = hc.ShmSize;
  if (hc.DeviceRequests?.length) {
    svc.deploy = {
      resources: {
        reservations: {
          devices: hc.DeviceRequests.map((r: any) => ({
            driver: r.Driver || "nvidia",
            count: r.Count === -1 ? "all" : r.Count,
            ...(r.DeviceIDs?.length ? { device_ids: r.DeviceIDs } : {}),
            capabilities: (r.Capabilities || [["gpu"]]).flat(),
          })),
        },
      },
    };
  }
  const labels = Object.entries(i.Config?.Labels || {}).filter(([k]) => !COMPOSE_LABEL.test(k));
  if (labels.length) svc.labels = Object.fromEntries(labels);
  return svc;
}

export function composeFromInspects(list: DockerInspect[], opts: { redactEnv?: (key: string, value: string) => string } = {}) {
  const services: Record<string, any> = {};
  const networks = new Set<string>();
  const volumes = new Set<string>();
  for (const i of list) {
    const name = stripName(i.Name || i.Id.slice(0, 12));
    services[name] = inspectToComposeService(i, opts);
    for (const n of services[name].networks || []) networks.add(n);
    for (const m of i.Mounts || []) if (m.Type === "volume" && m.Name) volumes.add(m.Name);
  }
  const doc: Record<string, any> = { services };
  if (networks.size) doc.networks = Object.fromEntries([...networks].map((n) => [n, { external: true }]));
  if (volumes.size) doc.volumes = Object.fromEntries([...volumes].map((v) => [v, { external: true }]));
  return doc;
}

/** Minimal YAML writer (scalars are JSON-quoted, which is valid YAML). */
export function toYaml(value: any, indent = 0): string {
  const pad = "  ".repeat(indent);
  const scalar = (v: any) => (typeof v === "string" ? (/^[A-Za-z0-9_./@-]+$/.test(v) && !/^(true|false|null|yes|no|on|off|~|[\d.]+)$/i.test(v) ? v : JSON.stringify(v)) : JSON.stringify(v));
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]\n`;
    return value
      .map((v) => (v && typeof v === "object" ? `${pad}-\n${toYaml(v, indent + 1)}` : `${pad}- ${scalar(v)}\n`))
      .join("");
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return `${pad}{}\n`;
    return entries
      .map(([k, v]) => {
        const key = /^[A-Za-z0-9_.-]+$/.test(k) ? k : JSON.stringify(k);
        if (v && typeof v === "object" && (Array.isArray(v) ? v.length : Object.keys(v).length)) return `${pad}${key}:\n${toYaml(v, indent + 1)}`;
        if (v && typeof v === "object") return `${pad}${key}: ${Array.isArray(v) ? "[]" : "{}"}\n`;
        return `${pad}${key}: ${scalar(v)}\n`;
      })
      .join("");
  }
  return `${pad}${scalar(value)}\n`;
}
