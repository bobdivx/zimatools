import http from "node:http";

const SOCK = process.env.DOCKER_SOCK || "/var/run/docker.sock";

export type DockerSockOptions = {
  timeoutMs?: number;
  body?: string | Buffer | null;
  headers?: Record<string, string>;
};

export function dockerSockRequest(
  method: string,
  apiPath: string,
  timeoutMsOrOpts: number | DockerSockOptions = 8000,
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const opts: DockerSockOptions =
    typeof timeoutMsOrOpts === "number" ? { timeoutMs: timeoutMsOrOpts } : timeoutMsOrOpts;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const body = opts.body ?? null;
  const extraHeaders = opts.headers || {};

  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {
      Host: "localhost",
      Accept: "application/json",
      ...extraHeaders,
    };
    if (body != null) {
      const len = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body);
      headers["Content-Length"] = len;
      if (!headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
      }
    }

    const req = http.request(
      {
        socketPath: SOCK,
        path: apiPath,
        method,
        timeout: timeoutMs,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: res.headers,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("docker.sock timeout"));
    });
    req.on("error", reject);
    if (body != null) req.write(body);
    req.end();
  });
}

export async function dockerSockJson<T>(
  method: string,
  apiPath: string,
  opts?: DockerSockOptions,
): Promise<T> {
  const { status, body } = await dockerSockRequest(method, apiPath, opts);
  if (status >= 400) {
    throw new Error(`Docker API ${status} ${apiPath}: ${body.slice(0, 240)}`);
  }
  if (!body || !body.trim()) return undefined as T;
  return JSON.parse(body) as T;
}

export async function dockerSockAvailable(): Promise<boolean> {
  try {
    const { status, body } = await dockerSockRequest("GET", "/_ping", 2000);
    return status === 200 && body.trim().toUpperCase() === "OK";
  } catch {
    return false;
  }
}

/** Split `repo:tag` or `repo@digest` for Docker Engine pull API. */
export function parseImageRef(image: string): { fromImage: string; tag?: string } {
  const raw = image.trim();
  if (!raw) throw new Error("empty image ref");
  if (raw.includes("@")) {
    const [name, digest] = raw.split("@");
    return { fromImage: name, tag: digest };
  }
  const lastSlash = raw.lastIndexOf("/");
  const lastColon = raw.lastIndexOf(":");
  if (lastColon > lastSlash) {
    return { fromImage: raw.slice(0, lastColon), tag: raw.slice(lastColon + 1) };
  }
  return { fromImage: raw, tag: "latest" };
}

export async function dockerPullImage(image: string, timeoutMs = 300_000): Promise<void> {
  const { fromImage, tag } = parseImageRef(image);
  const qs = new URLSearchParams({ fromImage });
  if (tag) qs.set("tag", tag);
  const { status, body } = await dockerSockRequest("POST", `/images/create?${qs}`, {
    timeoutMs,
  });
  if (status >= 400) {
    throw new Error(`docker pull failed (${status}): ${body.slice(0, 240)}`);
  }
  // Streaming JSON lines may contain {"error":"..."}
  for (const line of body.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const msg = JSON.parse(t) as { error?: string };
      if (msg.error) throw new Error(msg.error);
    } catch (e: unknown) {
      if (e instanceof SyntaxError) continue;
      throw e;
    }
  }
}

/**
 * Mode Docker : "sock" (module ZimaOS natif, défaut quand docker.sock répond),
 * "ssh" (ancien chemin, ZIMAOS_SSH_PASSWORD), "auto" (sock puis SSH si configuré).
 * ZIMATOOLS_DOCKER_MODE=ssh garde le fallback SSH derrière un flag explicite.
 */
export type DockerMode = "sock" | "ssh" | "auto";

export function dockerMode(): DockerMode {
  const raw = (process.env.ZIMATOOLS_DOCKER_MODE || "auto").trim().toLowerCase();
  if (raw === "sock" || raw === "ssh") return raw;
  return "auto";
}

/** Vrai si l'appel doit passer par docker.sock (sans essayer SSH). */
export async function useSock(): Promise<boolean> {
  const mode = dockerMode();
  if (mode === "ssh") return false;
  if (mode === "sock") return true;
  return dockerSockAvailable();
}

type SockContainer = {
  Id: string;
  Names?: string[];
  Image?: string;
  Status?: string;
  State?: string;
  Created?: number;
  Ports?: Array<{ IP?: string; PrivatePort?: number; PublicPort?: number; Type?: string }>;
};

function formatPorts(ports: SockContainer["Ports"]): string {
  if (!ports || !ports.length) return "";
  const seen = new Set<string>();
  for (const p of ports) {
    const s = p.PublicPort
      ? `${p.IP && p.IP !== "0.0.0.0" ? p.IP : "0.0.0.0"}:${p.PublicPort}->${p.PrivatePort}/${p.Type}`
      : `${p.PrivatePort}/${p.Type}`;
    seen.add(s);
  }
  return [...seen].join(", ");
}

/** Même forme que la sortie `docker ps -a` parsée côté SSH. */
export async function sockListContainers(): Promise<any[]> {
  const list = await dockerSockJson<SockContainer[]>("GET", "/containers/json?all=true");
  return (list || []).map((c) => ({
    id: c.Id.substring(0, 12),
    name: (c.Names?.[0] || "N/A").replace(/^\//, ""),
    image: c.Image || "N/A",
    status: c.Status || "N/A",
    state: c.State || "N/A",
    created: c.Created ? new Date(c.Created * 1000).toISOString() : "N/A",
    ports: formatPorts(c.Ports) || "N/A",
  }));
}

export async function sockInspectContainer(containerId: string): Promise<any> {
  const { status, body } = await dockerSockRequest(
    "GET",
    `/containers/${encodeURIComponent(containerId)}/json`,
  );
  if (status === 404) throw new Error(`Container ${containerId} not found`);
  if (status >= 400) throw new Error(`Docker API ${status}: ${body.slice(0, 240)}`);
  return JSON.parse(body);
}

/**
 * Démultiplexe le flux de logs Docker (en-tête 8 octets par trame) quand le
 * conteneur n'a pas de TTY. Si le flux n'est pas multiplexé, renvoie tel quel.
 */
export function demuxDockerLogs(buf: Buffer): string {
  const out: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const kind = buf[i];
    if (kind > 2 || buf[i + 1] !== 0 || buf[i + 2] !== 0 || buf[i + 3] !== 0) {
      return buf.toString("utf8");
    }
    const len = buf.readUInt32BE(i + 4);
    out.push(buf.subarray(i + 8, i + 8 + len));
    i += 8 + len;
  }
  if (i < buf.length && out.length === 0) return buf.toString("utf8");
  return Buffer.concat(out).toString("utf8");
}

export async function sockContainerLogs(containerId: string, tail?: number): Promise<string> {
  const qs = new URLSearchParams({ stdout: "1", stderr: "1", tail: tail ? String(tail) : "all" });
  const raw = await new Promise<{ status: number; buf: Buffer }>((resolve, reject) => {
    const req = http.request(
      {
        socketPath: SOCK,
        path: `/containers/${encodeURIComponent(containerId)}/logs?${qs}`,
        method: "GET",
        timeout: 30_000,
        headers: { Host: "localhost" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => resolve({ status: res.statusCode || 0, buf: Buffer.concat(chunks) }));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("docker.sock timeout"));
    });
    req.on("error", reject);
    req.end();
  });
  if (raw.status === 404) throw new Error(`Container ${containerId} not found`);
  if (raw.status >= 400) throw new Error(`Docker API ${raw.status}: ${raw.buf.toString("utf8").slice(0, 240)}`);
  return demuxDockerLogs(raw.buf);
}
