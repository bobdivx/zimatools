// Faux ZimaOS pour le smoke test hors NAS :
//  - Docker Engine minimal sur un socket Unix (/_ping, /containers/json, inspect, logs, start)
//  - API utilisateur CasaOS minimale (GET /v1/users/current) sur un port TCP
//  - gateway management (POST /v1/gateway/routes) sur le même port
import http from "node:http";
import fs from "node:fs";

const [sockPath, apiPort, goodToken] = process.argv.slice(2);
const routes = [];

const containers = [
  { Id: "a1b2c3d4e5f6a1b2c3d4", Names: ["/ollama"], Image: "ollama/ollama:latest", State: "running",
    Status: "Up 2 hours", Created: 1764700000, Ports: [{ IP: "0.0.0.0", PrivatePort: 11434, PublicPort: 11434, Type: "tcp" }],
    Labels: { "com.docker.compose.project": "ollama" } },
  { Id: "f6e5d4c3b2a1f6e5d4c3", Names: ["/popcornn-server"], Image: "bobdivx/popcorn-backend:nvidia-dev", State: "exited",
    Status: "Exited (0) 1 hour ago", Created: 1764600000, Ports: [], Labels: {} },
];

function frame(kind, text) {
  const body = Buffer.from(text);
  const h = Buffer.alloc(8);
  h[0] = kind;
  h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
}

try { fs.unlinkSync(sockPath); } catch {}
http.createServer((req, res) => {
  const u = new URL(req.url, "http://docker");
  const p = u.pathname.replace(/^\/v[0-9.]+/, "");
  if (p === "/_ping") return res.end("OK");
  if (p === "/containers/json") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(containers)); }
  const m = /^\/containers\/([^/]+)(\/[a-z]+)?$/.exec(p);
  if (m) {
    const c = containers.find((x) => x.Id.startsWith(m[1]) || x.Names[0] === "/" + m[1]);
    if (!c) { res.statusCode = 404; return res.end(JSON.stringify({ message: "No such container" })); }
    if (m[2] === "/json") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ Id: c.Id, Name: c.Names[0], Config: { Image: c.Image, Labels: c.Labels },
        State: { Status: c.State, Running: c.State === "running" }, HostConfig: { DeviceRequests: [] }, NetworkSettings: { Ports: {} } }));
    }
    if (m[2] === "/logs") return res.end(Buffer.concat([frame(1, "hello stdout\n"), frame(2, "warn stderr\n")]));
    if (m[2] === "/start" || m[2] === "/stop" || m[2] === "/restart") { c.State = m[2] === "/stop" ? "exited" : "running"; res.statusCode = 204; return res.end(); }
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ message: "not implemented: " + p }));
}).listen(sockPath, () => console.log("[fake] docker.sock", sockPath));

http.createServer((req, res) => {
  if (req.url === "/v1/users/current") {
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization === goodToken) return res.end(JSON.stringify({ success: 200, message: "ok", data: { id: 1, username: "admin" } }));
    res.statusCode = 401;
    return res.end(JSON.stringify({ success: 401, message: "unauthorized" }));
  }
  if (req.url === "/v1/gateway/routes" && req.method === "POST") {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { routes.push(JSON.parse(b)); res.end("{}"); });
    return;
  }
  if (req.url === "/_routes") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(routes)); }
  res.statusCode = 404; res.end();
}).listen(Number(apiPort), "127.0.0.1", () => console.log("[fake] zimaos api", apiPort));
