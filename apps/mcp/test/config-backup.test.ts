import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeDocker } from "./helpers/fakeDocker.js";

const fake = new FakeDocker();
process.env.DOCKER_SOCK = fake.socket;
const DATA = mkdtempSync(join(tmpdir(), "zt-data-"));
process.env.ZIMATOOLS_DATA_DIR = DATA;

const B = await import("../src/lib/configBackup.js");
const S = await import("../src/lib/containerSpec.js");

const IMG = "sha256:" + "7".repeat(64);
const appDir = mkdtempSync(join(tmpdir(), "zt-app-"));
const composeFile = join(appDir, "docker-compose.yml");
const COMPOSE = `services:
  web:
    image: ghcr.io/acme/web:1
    environment:
      - DB_PASSWORD=hunter2
      - TZ=Europe/Paris
    ports:
      - "8080:80"
`;

before(async () => {
  await fake.start();
  writeFileSync(composeFile, COMPOSE);
  writeFileSync(join(appDir, ".env"), "API_TOKEN=s3cr3t\n");
  fake.addImage({ Id: IMG, RepoTags: ["ghcr.io/acme/web:1", "ghcr.io/acme/solo:2"], RepoDigests: ["ghcr.io/acme/web@sha256:" + "8".repeat(64)], Config: { Env: ["PATH=/bin"] } });
  const mk = (name: string, image: string, labels: Record<string, string>) => {
    const id = fake.id();
    fake.containers.set(id, {
      Id: id,
      Name: `/${name}`,
      Image: IMG,
      Config: { Image: image, Env: ["PATH=/bin", "DB_PASSWORD=hunter2", "TZ=Europe/Paris"], Labels: labels, Cmd: null },
      HostConfig: { NetworkMode: "bridge", PortBindings: { "80/tcp": [{ HostIp: "", HostPort: "8080" }] }, RestartPolicy: { Name: "unless-stopped" }, Runtime: "nvidia", DeviceRequests: [{ Driver: "", Count: -1, Capabilities: [["gpu"]] }] },
      NetworkSettings: { Networks: { bridge: {} } },
      Mounts: [{ Type: "bind", Source: "/DATA/AppData/web", Destination: "/data", RW: true }, { Type: "volume", Name: "webcache", Destination: "/cache", RW: false }],
      State: { Status: "running", Running: true },
      RestartCount: 0,
    });
  };
  mk("web", "ghcr.io/acme/web:1", {
    "com.docker.compose.project": "web",
    "com.docker.compose.service": "web",
    "com.docker.compose.project.working_dir": appDir,
    "com.docker.compose.project.config_files": composeFile,
  });
  mk("solo", "ghcr.io/acme/solo:2", { "org.opencontainers.image.title": "solo" });
});
after(() => fake.stop());

let backupId = "";

test("backup: compose file + .env + inspect spec + rebuilt compose, root-only files", async () => {
  const r = await B.createBackup({ note: "before migration" });
  backupId = r.id;
  assert.match(r.id, /^\d{8}-\d{6}Z$/);
  const web = r.containers.find((c) => c.name === "web")!;
  assert.deepEqual(web.compose!.files.map((f) => f.original).sort(), [join(appDir, ".env"), composeFile].sort());
  assert.equal(r.containers.find((c) => c.name === "solo")!.compose, null);
  assert.equal(statSync(r.path).mode & 0o777, 0o700);
  assert.equal(statSync(join(r.path, "manifest.json")).mode & 0o777, 0o600);
  const rebuilt = readFileSync(join(r.path, "rebuilt-compose.yml"), "utf8");
  assert.match(rebuilt, /container_name: web/);
  assert.match(rebuilt, /runtime: nvidia/);
  assert.match(rebuilt, /- "?8080:80"?/);
  assert.match(rebuilt, /webcache:\/cache:ro/);
  assert.equal(B.listBackups()[0].id, r.id);
  assert.equal(B.listBackups()[0].note, "before migration");
});

test("restore dry-run: no change → same; edited compose → redacted diff, nothing written", async () => {
  let r: any = await B.restoreBackup({ backupId });
  assert.equal(r.dryRun, true);
  assert.ok(r.plan.every((p: any) => p.files.every((f: any) => f.status === "same") && p.spec.status === "same"));
  writeFileSync(composeFile, COMPOSE.replace("hunter2", "changed-pw").replace("8080:80", "9090:80"));
  r = await B.restoreBackup({ backupId, names: ["web"] });
  const f = r.plan[0].files.find((x: any) => x.original === composeFile);
  assert.equal(f.status, "differs");
  assert.match(f.diff, /-\s+- "8080:80"/);
  assert.match(f.diff, /\+\s+- "9090:80"/);
  assert.match(f.diff, /DB_PASSWORD=<redacted:[0-9a-f]{8}>/);
  assert.ok(!f.diff.includes("hunter2") && !f.diff.includes("changed-pw"), "secrets never in a diff");
  assert.ok(!JSON.stringify(r).includes("s3cr3t"));
  assert.match(readFileSync(composeFile, "utf8"), /9090/, "dry-run writes nothing");
});

test("restore needs confirm; then writes the file back and keeps a .bak", async () => {
  await assert.rejects(B.restoreBackup({ backupId, dryRun: false }), /confirm=true/);
  const r: any = await B.restoreBackup({ backupId, names: ["web"], dryRun: false, confirm: true });
  assert.deepEqual(r.errors, []);
  assert.equal(readFileSync(composeFile, "utf8"), COMPOSE);
  assert.ok(readdirSync(appDir).some((f) => /^docker-compose\.yml\.zimatools-.*\.bak$/.test(f)));
});

test("restore recreate_missing: a deleted non-compose container is recreated from the spec", async () => {
  const solo = fake.findContainer("solo")!;
  fake.containers.delete(solo.Id);
  const dry: any = await B.restoreBackup({ backupId, names: ["solo"], recreateMissing: true });
  assert.deepEqual(dry.plan[0].actions, ["create container solo from the saved spec"]);
  assert.equal(fake.findContainer("solo"), undefined);
  const r: any = await B.restoreBackup({ backupId, names: ["solo"], recreateMissing: true, dryRun: false, confirm: true });
  assert.deepEqual(r.done, ["created solo"]);
  const again = fake.findContainer("solo")!;
  assert.equal(again.State.Running, true);
  assert.equal(again.HostConfig.Runtime, "nvidia");
});

test("restore target_dir (migration export): validated, then files copied", async () => {
  await assert.rejects(B.restoreBackup({ backupId, targetDir: "/etc/zt", dryRun: false, confirm: true }), /targetDir must be under/);
  const target = join(DATA, "export");
  const r: any = await B.restoreBackup({ backupId, targetDir: target, dryRun: false, confirm: true });
  assert.deepEqual(r.done, [`exported to ${target}`]);
  assert.ok(existsSync(join(target, "files", composeFile.replace(/^\//, ""))));
  assert.ok(existsSync(join(target, "rebuilt-compose.yml")));
  mkdirSync(join(DATA, "full"));
  writeFileSync(join(DATA, "full", "x"), "x");
  assert.throws(() => B.validateTargetDir(join(DATA, "full")), /empty/);
});

test("redaction of compose environment maps, .env files and secret-looking keys", () => {
  const y = `services:\n  a:\n    environment:\n      POSTGRES_PASSWORD: abc\n      TZ: UTC\n    labels:\n      traefik.enable: "true"\n    x_api_key: zzz\n`;
  const out = B.redactConfigText(y, "docker-compose.yml");
  assert.ok(!out.includes("abc") && !out.includes("zzz"));
  assert.match(out, /TZ: <redacted:/);
  assert.match(out, /traefik.enable: "true"/);
  assert.equal(B.redactConfigText("A=1\nexport B=2\n# c", ".env").split("\n").filter((l) => l.includes("<redacted")).length, 2);
  assert.equal(B.redactValue("x"), B.redactValue("x"));
  assert.notEqual(B.redactValue("x"), B.redactValue("y"));
});

test("unifiedDiff", () => {
  assert.equal(B.unifiedDiff("a\nb", "a\nb"), "");
  assert.equal(B.unifiedDiff("a\nb\nc", "a\nB\nc", "x", "y", 0), "--- x\n+++ y\n@@ … @@\n-b\n+B\n");
});

test("containerSpec: stripImageDefaults keeps user values only; extra networks connected after create", () => {
  const cfg = S.stripImageDefaults({ Env: ["PATH=/bin", "APP_VERSION=1", "TZ=UTC"], Cmd: ["run"], Labels: { a: "1", b: "2" } } as any, { Env: ["PATH=/bin", "APP_VERSION=1"], Cmd: ["run"], Labels: { a: "1" } });
  assert.deepEqual(cfg.Env, ["TZ=UTC"]);
  assert.equal(cfg.Cmd, undefined);
  assert.deepEqual(cfg.Labels, { b: "2" });
  const { body, extraNetworks } = S.buildCreateRequest(
    { Id: "abcdef123456789", Image: "x", Config: { Image: "old", Hostname: "abcdef123456" }, HostConfig: { NetworkMode: "front", Links: ["x"] }, NetworkSettings: { Networks: { front: { Aliases: ["abcdef123456", "web"] }, back: {} } } } as any,
    "repo/app:2",
  );
  assert.equal(body.Image, "repo/app:2");
  assert.equal(body.Hostname, undefined);
  assert.equal(body.HostConfig.Links, undefined);
  assert.deepEqual(Object.keys(body.NetworkingConfig.EndpointsConfig), ["front"]);
  assert.deepEqual(body.NetworkingConfig.EndpointsConfig.front.Aliases, ["web"]);
  assert.deepEqual(extraNetworks.map((n) => n.name), ["back"]);
  const host = S.buildCreateRequest({ Id: "1", Image: "x", Config: {}, HostConfig: { NetworkMode: "host" }, NetworkSettings: { Networks: { host: {} } } } as any, "a");
  assert.deepEqual(host.body.NetworkingConfig.EndpointsConfig, {});
  assert.deepEqual(host.extraNetworks, []);
  assert.equal(S.toYaml({ a: ["x", "8080:80", { b: true }], "c d": null, e: "yes" }), 'a:\n  - x\n  - "8080:80"\n  -\n    b: true\n"c d": null\ne: "yes"\n');
});
