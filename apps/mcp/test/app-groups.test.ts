import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { appFromListItem } from "../src/lib/zimaApps.js";
import { groupApps, type AppGroup } from "../src/lib/appGroups.js";
import { loadOverrides, sanitizeOverrides, saveOverrides } from "../src/lib/appGroupOverrides.js";

// Fixture = vrai `GET /containers/json?all=true` du ZimaCube (55 conteneurs), env/commandes exclus,
// valeurs sensibles masquées (voir README de la fixture dans la PR).
const FIXTURE = new URL("./fixtures/docker-containers-zimacube.json", import.meta.url);
const raw = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as any[];
const apps = raw.map(appFromListItem);

function byId(groups: AppGroup[], id: string) {
  const g = groups.find((x) => x.id === id);
  assert.ok(g, `groupe ${id} introuvable (${groups.map((x) => x.id).join(", ")})`);
  return g;
}

describe("regroupement des apps (fixture réelle ZimaCube)", () => {
  const { groups, byContainer } = groupApps(apps);

  it("la fixture contient bien 55 conteneurs, sans secret ni env", () => {
    assert.equal(raw.length, 55);
    const txt = fs.readFileSync(FIXTURE, "utf8");
    assert.ok(!/"Env"|"Cmd"|"Mounts"/.test(txt));
    assert.ok(!/ghp_|github_pat_|password|secret/i.test(txt));
    assert.equal(raw.flatMap((c) => Object.entries(c.Labels)).find(([k]) => /cf_mark/.test(k))?.[1], "***");
  });

  it("chaque conteneur est dans exactement un groupe", () => {
    const names = groups.flatMap((g) => g.members.map((m) => m.name));
    assert.equal(names.length, 55);
    assert.equal(new Set(names).size, 55);
    assert.equal(groups.reduce((n, g) => n + g.total, 0), 55);
  });

  it("DevForge est un seul groupe qui rassemble toutes ses parties", () => {
    const g = byId(groups, "devforge");
    assert.equal(g.name, "DevForge");
    assert.equal(g.main, "devforge");
    for (const n of ["devforge", "devforge-pg", "devforge-traefik", "devforge-cloudflared", "devforge-keeper", "devforge-keeper-legacy", "devforge-sso-proxy", "devforge-sso-pocket-id", "devforge-288"]) {
      assert.equal(byContainer[n]?.id, "devforge", n);
    }
    assert.equal(groups.filter((x) => /^devforge/.test(x.id)).length, 1, "pas de groupe devforge-xxx séparé");
  });

  it("les df-<id> sont des apps déployées de DevForge, nommées d'après leur hôte Traefik", () => {
    const df = raw.map((c) => c.Names[0].replace(/^\//, "")).filter((n) => /^df-[0-9a-f]{8}-[0-9a-f]{3}$/.test(n));
    assert.equal(df.length, 13);
    for (const n of df) {
      assert.equal(byContainer[n].id, "devforge", n);
      assert.equal(byContainer[n].section, "deployed", n);
      assert.ok(/\./.test(byContainer[n].label), `${n} → ${byContainer[n].label}`);
    }
    assert.equal(byContainer["df-745bbe7a-e04"].label, "devforge-esp.jeser.app");
    assert.equal(byContainer["df-527f2f39-a54"].label, "teslasphere.app");
    const g = byId(groups, "devforge");
    assert.equal(g.members.find((m) => m.name === "df-745bbe7a-e04")?.via, "inferred", "rattachement déduit, pas un label");
  });

  it("apps déployées par label, bases, runners : sections DevForge", () => {
    const g = byId(groups, "devforge");
    const count = (s: string) => g.members.filter((m) => m.section === s).length;
    assert.equal(count("deployed"), 13 + 10);
    assert.equal(count("databases"), 1);
    assert.equal(count("runners"), 8);
    assert.equal(byContainer["axatut4nxtv9yvegb9xfodot-190915157037"].label, "aline-farm");
    assert.equal(g.total, 42);
    assert.equal(g.status, "partial");
  });

  it("coolify-sentinel (labels coolify + devforge) reste dans DevForge", () => {
    assert.equal(byContainer["coolify-sentinel"].id, "devforge");
  });

  it("big-bear-mosquitto et big-bear-pocketid restent deux apps distinctes", () => {
    const a = byContainer["big-bear-mosquitto-app-1"];
    const b = byContainer["big-bear-pocketid"];
    assert.notEqual(a.id, b.id);
    assert.equal(byId(groups, a.id).total, 1);
    assert.equal(byId(groups, b.id).total, 1);
    assert.equal(a.name, "Mosquitto");
    assert.equal(b.name, "Pocketid");
    assert.ok(!groups.some((g) => g.id === "big-bear"), "pas de faux groupe « big-bear »");
  });

  it("Ollama seul (projet ollama-nvidia, un seul conteneur)", () => {
    const g = byId(groups, byContainer["ollama"].id);
    assert.equal(g.total, 1);
    assert.equal(g.name, "ollama");
    assert.equal(g.source, "compose");
  });

  it("préfixes communs : rustdesk (2) et buildx (3) ; musicgpt reste seul", () => {
    const r = byId(groups, "rustdesk");
    assert.equal(r.total, 2);
    assert.deepEqual(r.members.map((m) => m.label).sort(), ["hbbr", "hbbs"]);
    const b = byId(groups, "buildx_buildkit_builder");
    assert.equal(b.total, 3);
    assert.ok(b.members.every((m) => m.label.length === 8), "uuid raccourci");
    assert.equal(byId(groups, "musicgpt").total, 1);
    assert.equal(byId(groups, "musicgpt").status, "stopped");
  });

  it("11 groupes pour 55 conteneurs", () => {
    assert.deepEqual(
      groups.map((g) => [g.name, g.total]),
      [
        ["DevForge", 42],
        ["Buildx buildkit builder", 3],
        ["Rustdesk", 2],
        ["cloudflared", 1],
        ["homeassistant", 1],
        ["Mosquitto", 1],
        ["nvpair", 1],
        ["ollama", 1],
        ["Pocketid", 1],
        ["qbittorrent", 1],
        ["musicgpt", 1],
      ],
    );
  });

  it("l'état agrégé suit les conteneurs en marche", () => {
    assert.equal(byId(groups, "rustdesk").status, "ok");
    const g = byId(groups, "devforge");
    assert.equal(g.running, apps.filter((a) => byContainer[a.name].id === "devforge" && a.running).length);
  });
});

describe("Popcornn seul (cas synthétique : popcornn-server n'est pas dans la fixture)", () => {
  const fake = (name: string, extra: Record<string, unknown> = {}) => ({
    Id: name.padEnd(64, "0"),
    Names: [`/${name}`],
    Image: "popcornn:latest",
    State: "running",
    Status: "Up",
    Ports: [{ IP: "0.0.0.0", PrivatePort: 3000, PublicPort: 3000, Type: "tcp" }],
    Labels: {},
    NetworkSettings: { Networks: { bridge: {} } },
    HostConfig: { Runtime: "nvidia" },
    ...extra,
  });
  it("popcornn-server (runtime nvidia) reste une app seule, même à côté des df-* Popcornn", () => {
    const list = [...raw, fake("popcornn-server")].map(appFromListItem);
    const { groups, byContainer } = groupApps(list);
    const g = byId(groups, byContainer["popcornn-server"].id);
    assert.equal(g.total, 1);
    assert.equal(g.source, "single");
    assert.equal(byContainer["df-98072f8a-4a0"].id, "devforge");
    assert.equal(groups.length, 12);
  });
  it("deux conteneurs popcornn-* sans label se regroupent par préfixe", () => {
    const { groups } = groupApps([fake("popcornn-server"), fake("popcornn-web")].map(appFromListItem));
    assert.equal(groups.length, 1);
    assert.equal(groups[0].name, "Popcornn");
  });
});

describe("surcharges manuelles", () => {
  it("renommer, masquer, séparer et fusionner", () => {
    const { groups, byContainer, hidden } = groupApps(apps, {
      groups: { devforge: { name: "Ma forge" } },
      containers: {
        musicgpt: { hidden: true },
        "rustdesk-hbbs": { group: null },
        "qbittorrent": { group: "ollama-nvidia" },
        "devforge-pg": { group: null },
      },
    });
    assert.equal(byId(groups, "devforge").name, "Ma forge");
    assert.equal(byId(groups, "devforge").total, 41);
    assert.deepEqual(hidden, ["musicgpt"]);
    assert.equal(byContainer["rustdesk-hbbs"].id, "rustdesk-hbbs");
    assert.equal(byId(groups, "rustdesk").total, 1);
    assert.equal(byContainer["qbittorrent"].id, "ollama-nvidia");
    assert.equal(byId(groups, "ollama-nvidia").total, 2);
    assert.equal(byContainer["devforge-pg"].id, "devforge-pg");
  });

  it("le fichier est nettoyé et relu", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zima-groups-"));
    const env = { ZIMATOOLS_DATA_DIR: dir } as NodeJS.ProcessEnv;
    assert.deepEqual(loadOverrides(env), { groups: {}, containers: {} });
    const saved = saveOverrides(
      {
        groups: { devforge: { name: "  Forge\n", hidden: false, evil: 1 }, "../x": { name: "no" } },
        containers: { "a b": { group: "x" }, ok: { group: null, extra: 1 }, bad: { group: "../etc" } },
        other: 1,
      },
      env,
    );
    assert.deepEqual(saved, { groups: { devforge: { name: "Forge" } }, containers: { ok: { group: null } } });
    assert.deepEqual(loadOverrides(env), saved);
    assert.deepEqual(sanitizeOverrides("x"), { groups: {}, containers: {} });
  });
});
