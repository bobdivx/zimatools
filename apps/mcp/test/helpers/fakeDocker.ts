// Minimal in-memory Docker Engine API on a unix socket, for testing update / rollback / backup flows.
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeContainer {
  Id: string;
  Name: string;
  Image: string;
  Config: any;
  HostConfig: any;
  NetworkSettings: any;
  Mounts: any[];
  State: any;
  RestartCount: number;
}

export interface FakeImage {
  Id: string;
  RepoTags: string[];
  RepoDigests: string[];
  Config: any;
}

export class FakeDocker {
  containers = new Map<string, FakeContainer>();
  images = new Map<string, FakeImage>();
  /** what a pull of a tag resolves to */
  registry = new Map<string, FakeImage>();
  /** health of containers created from a given image id */
  healthFor = new Map<string, string>();
  calls: string[] = [];
  server!: http.Server;
  socket = join(mkdtempSync(join(tmpdir(), "zt-docker-")), "docker.sock");
  private n = 0;

  id() {
    return (++this.n).toString(16).padStart(64, "c");
  }

  findContainer(key: string) {
    const k = decodeURIComponent(key).replace(/^\//, "");
    return [...this.containers.values()].find((c) => c.Id === k || c.Id.startsWith(k) || c.Name === `/${k}`);
  }

  findImage(key: string) {
    const k = decodeURIComponent(key);
    return [...this.images.values()].find((i) => i.Id === k || i.RepoTags.includes(k) || i.RepoTags.includes(`${k}:latest`));
  }

  addImage(img: FakeImage) {
    for (const other of this.images.values()) other.RepoTags = other.RepoTags.filter((t) => !img.RepoTags.includes(t));
    this.images.set(img.Id, img);
  }

  start(): Promise<void> {
    this.server = http.createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const url = new URL(req.url!, "http://x");
      const p = url.pathname;
      const m = req.method!;
      this.calls.push(`${m} ${p}`);
      const json = (o: any, s = 200) => {
        res.writeHead(s, { "content-type": "application/json" });
        res.end(o === undefined ? "" : JSON.stringify(o));
      };
      let mm: RegExpExecArray | null;
      if (p === "/_ping") return res.end("OK");
      if (p === "/version") return json({ Version: "27.5.1", ApiVersion: "1.47" });
      if (p === "/containers/json") {
        return json([...this.containers.values()].map((c) => ({ Id: c.Id, Names: [c.Name], Image: c.Config.Image, ImageID: c.Image, State: c.State.Status })));
      }
      if (p === "/containers/create" && m === "POST") {
        const name = url.searchParams.get("name")!;
        if (this.findContainer(name)) return json({ message: "Conflict" }, 409);
        const b = JSON.parse(body);
        const img = this.findImage(b.Image);
        if (!img) return json({ message: "No such image" }, 404);
        const { HostConfig, NetworkingConfig, ...Config } = b;
        const merged = { ...Config, Env: [...(img.Config.Env || []).filter((e: string) => !(Config.Env || []).some((x: string) => x.split("=")[0] === e.split("=")[0])), ...(Config.Env || [])], Healthcheck: Config.Healthcheck ?? img.Config.Healthcheck, Cmd: Config.Cmd ?? img.Config.Cmd };
        const c: FakeContainer = { Id: this.id(), Name: `/${name}`, Image: img.Id, Config: merged, HostConfig, NetworkSettings: { Networks: NetworkingConfig?.EndpointsConfig || {} }, Mounts: [], State: { Status: "created", Running: false }, RestartCount: 0 };
        this.containers.set(c.Id, c);
        return json({ Id: c.Id }, 201);
      }
      if ((mm = /^\/containers\/([^/]+)\/json$/.exec(p))) {
        const c = this.findContainer(mm[1]);
        return c ? json(c) : json({ message: "No such container" }, 404);
      }
      if ((mm = /^\/containers\/([^/]+)\/(start|stop|rename|logs)$/.exec(p))) {
        const c = this.findContainer(mm[1]);
        if (!c) return json({ message: "No such container" }, 404);
        if (mm[2] === "logs") return res.end("boom: config error\n");
        if (mm[2] === "rename") {
          const name = url.searchParams.get("name")!;
          if (this.findContainer(name)) return json({ message: "Conflict" }, 409);
          c.Name = `/${name}`;
          return json(undefined, 204);
        }
        if (mm[2] === "stop") {
          if (!c.State.Running) return json(undefined, 304);
          c.State = { Status: "exited", Running: false };
          return json(undefined, 204);
        }
        const health = this.healthFor.get(c.Image);
        c.State = { Status: "running", Running: true, ...(health ? { Health: { Status: health } } : {}) };
        return json(undefined, 204);
      }
      if ((mm = /^\/containers\/([^/]+)$/.exec(p)) && m === "DELETE") {
        const c = this.findContainer(mm[1]);
        if (!c) return json({ message: "No such container" }, 404);
        this.containers.delete(c.Id);
        return json(undefined, 204);
      }
      if (p === "/images/create" && m === "POST") {
        const ref = `${url.searchParams.get("fromImage")}:${url.searchParams.get("tag")}`;
        const img = this.registry.get(ref);
        if (!img) return res.end(JSON.stringify({ error: "manifest unknown" }) + "\n");
        this.addImage({ ...img, RepoTags: [ref] });
        return res.end(JSON.stringify({ status: "Downloaded newer image" }) + "\n");
      }
      if ((mm = /^\/images\/(.+)\/tag$/.exec(p)) && m === "POST") {
        const img = this.findImage(mm[1]);
        if (!img) return json({ message: "No such image" }, 404);
        img.RepoTags.push(`${url.searchParams.get("repo")}:${url.searchParams.get("tag")}`);
        return json(undefined, 201);
      }
      if ((mm = /^\/images\/(.+)\/json$/.exec(p))) {
        const img = this.findImage(mm[1]);
        return img ? json(img) : json({ message: "No such image" }, 404);
      }
      if ((mm = /^\/images\/(.+)$/.exec(p)) && m === "DELETE") {
        const ref = decodeURIComponent(mm[1]);
        for (const i of this.images.values()) i.RepoTags = i.RepoTags.filter((t) => t !== ref);
        return json([{ Untagged: ref }]);
      }
      if ((mm = /^\/networks\/([^/]+)\/connect$/.exec(p))) return json(undefined, 200);
      json({ message: `fake docker: unhandled ${m} ${p}` }, 500);
    });
    return new Promise((r) => this.server.listen(this.socket, () => r()));
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}
