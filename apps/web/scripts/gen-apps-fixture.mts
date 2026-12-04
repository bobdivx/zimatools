// Régénère scripts/fixtures/apps-zimacube.json (données du mock) depuis la fixture réelle du serveur :
//   npx tsx apps/web/scripts/gen-apps-fixture.mts
// + un popcornn-server SYNTHÉTIQUE (absent des 55 conteneurs relevés) pour montrer une app GPU seule.
import fs from "node:fs";
import { appFromListItem } from "../../mcp/src/lib/zimaApps.ts";
import { groupApps } from "../../mcp/src/lib/appGroups.ts";

const raw = JSON.parse(fs.readFileSync(new URL("../../mcp/test/fixtures/docker-containers-zimacube.json", import.meta.url), "utf8"));
raw.push({
  Id: "f".repeat(64),
  Names: ["/popcornn-server"],
  Image: "ghcr.io/bobdivx/popcornn-server:1.4.2",
  State: "running",
  Status: "Up 3 days",
  Ports: [{ IP: "0.0.0.0", PrivatePort: 8080, PublicPort: 8090, Type: "tcp" }],
  Labels: {},
  NetworkSettings: { Networks: { bridge: {} } },
  HostConfig: { Runtime: "nvidia" },
});
const apps = raw.map(appFromListItem).map((a: any) => ({ ...a, gpuClient: a.name === "popcornn-server" ? "popcorn" : a.gpuClient }));
const g = groupApps(apps);
const out = { apps: apps.map((a: any) => ({ ...a, group: g.byContainer[a.name] })), groups: g.groups, hiddenApps: [] };
fs.writeFileSync(new URL("./fixtures/apps-zimacube.json", import.meta.url), JSON.stringify(out));
console.log(apps.length, "conteneurs →", g.groups.length, "groupes");
