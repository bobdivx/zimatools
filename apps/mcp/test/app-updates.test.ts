import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeDocker } from "./helpers/fakeDocker.js";

const fake = new FakeDocker();
process.env.DOCKER_SOCK = fake.socket;
process.env.ZIMATOOLS_DATA_DIR = mkdtempSync(join(tmpdir(), "zt-data-"));
delete process.env.ZIMATOOLS_UPDATE_PROTECT;

const U = await import("../src/lib/appUpdates.js");
const P = await import("../src/lib/appProtection.js");

const OLD = "sha256:" + "1".repeat(64);
const NEW = "sha256:" + "2".repeat(64);
const BAD = "sha256:" + "3".repeat(64);

function container(name: string, image: string, imageId: string, extra: any = {}) {
  const id = fake.id();
  fake.containers.set(id, {
    Id: id,
    Name: `/${name}`,
    Image: imageId,
    Config: { Image: image, Hostname: id.slice(0, 12), Env: ["PATH=/usr/bin", "APP_VERSION=1", "TZ=Europe/Paris"], Cmd: ["run"], Healthcheck: { Test: ["CMD", "true"] }, Labels: { a: "b" }, ...extra },
    HostConfig: { NetworkMode: "bridge", RestartPolicy: { Name: "unless-stopped" }, Binds: ["/DATA/AppData/x:/config"] },
    NetworkSettings: { Networks: { bridge: { Aliases: null }, extra: { Aliases: ["svc"] } } },
    Mounts: [{ Type: "bind", Source: "/DATA/AppData/x", Destination: "/config", RW: true }],
    State: { Status: "running", Running: true, Health: { Status: "healthy" } },
    RestartCount: 0,
  });
  return id;
}

before(async () => {
  await fake.start();
  fake.addImage({ Id: OLD, RepoTags: ["ghcr.io/acme/app:1"], RepoDigests: ["ghcr.io/acme/app@sha256:" + "a".repeat(64)], Config: { Env: ["PATH=/usr/bin", "APP_VERSION=1"], Cmd: ["run"], Healthcheck: { Test: ["CMD", "true"] } } });
});
after(() => fake.stop());

test("parseImageReference: Docker Hub normalisation, registries with ports, digests, bare ids", () => {
  assert.deepEqual(U.parseImageReference("nginx"), { registry: "docker.io", apiHost: "registry-1.docker.io", repository: "library/nginx", tag: "latest", digest: null });
  assert.equal(U.parseImageReference("docker.io/coollabsio/sentinel:0.0.21")!.repository, "coollabsio/sentinel");
  assert.deepEqual(U.parseImageReference("localhost:5000/team/app:2.1"), { registry: "localhost:5000", apiHost: "localhost:5000", repository: "team/app", tag: "2.1", digest: null });
  const pinned = U.parseImageReference("ghcr.io/pocket-id/pocket-id:v2.7@sha256:" + "b".repeat(64))!;
  assert.equal(pinned.tag, "v2.7");
  assert.equal(pinned.digest, "sha256:" + "b".repeat(64));
  assert.equal(U.parseImageReference("6d6ff2b88322"), null);
  assert.equal(U.parseImageReference("sha256:" + "c".repeat(64)), null);
});

test("decideUpdate: real ZimaCube cases (qbittorrent up to date, runner pulled-not-applied, local build, pinned)", () => {
  const qb = U.parseImageReference("ghcr.io/hotio/qbittorrent:release-5.0.4")!;
  const rd = ["ghcr.io/hotio/qbittorrent@sha256:47c82280276d24aaab26acbb4ceadf7639b43596ba8f2d7f63c52c27e947029b"];
  // remote digest fetched from ghcr.io on 2026-12-03 for that tag
  assert.equal(U.decideUpdate({ ref: qb, containerImageId: "x", repoDigests: rd, remote: "sha256:47c82280276d24aaab26acbb4ceadf7639b43596ba8f2d7f63c52c27e947029b" }).state, "up_to_date");
  assert.equal(U.decideUpdate({ ref: qb, containerImageId: "x", repoDigests: rd, remote: "sha256:" + "9".repeat(64) }).state, "update_available");
  const runner = U.parseImageReference("myoung34/github-runner:latest")!;
  const r = U.decideUpdate({ ref: runner, containerImageId: "old", tagImageId: "new", repoDigests: ["myoung34/github-runner@sha256:" + "d".repeat(64)], remote: null });
  assert.equal(r.state, "update_available");
  assert.equal(r.pulledNotApplied, true);
  assert.equal(U.decideUpdate({ ref: U.parseImageReference("df-745bbe7a-e04:latest"), containerImageId: "x", repoDigests: [], remote: null }).state, "untracked");
  assert.equal(U.decideUpdate({ ref: U.parseImageReference("ghcr.io/pocket-id/pocket-id:v2.7@sha256:" + "b".repeat(64)), containerImageId: "x", repoDigests: [], remote: null }).state, "pinned");
  assert.deepEqual(U.localDigestsFor(U.parseImageReference("postgres:16")!, ["postgres@sha256:" + "e".repeat(64), "other/x@sha256:" + "f".repeat(64)]), ["sha256:" + "e".repeat(64)]);
});

test("remoteDigest: anonymous bearer token flow and HEAD digest", async () => {
  const seen: string[] = [];
  const fetcher = async (url: string, init?: any) => {
    seen.push(`${init?.method || "GET"} ${url} ${init?.headers?.Authorization ? "auth" : ""}`.trim());
    if (url.startsWith("https://auth.example/token")) return new Response(JSON.stringify({ token: "t0k" }), { status: 200 });
    if (!init?.headers?.Authorization) return new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer realm="https://auth.example/token",service="registry.example",scope="repository:acme/app:pull"' } });
    return new Response(null, { status: 200, headers: { "docker-content-digest": "sha256:" + "4".repeat(64) } });
  };
  const d = await U.remoteDigest(U.parseImageReference("registry.example/acme/app:1")!, fetcher as any);
  assert.equal(d, "sha256:" + "4".repeat(64));
  assert.equal(seen[0], "HEAD https://registry.example/v2/acme/app/manifests/1");
  assert.match(seen[1], /^GET https:\/\/auth\.example\/token\?service=registry\.example&scope=repository%3Aacme%2Fapp%3Apull/);
  assert.equal(seen[2], "HEAD https://registry.example/v2/acme/app/manifests/1 auth");
  await assert.rejects(U.remoteDigest(U.parseImageReference("registry.example/acme/app:1")!, (async () => new Response(null, { status: 404 })) as any), /tag not found/);
});

test("protection list: defaults, globs, env additions, saved list", () => {
  for (const n of ["ollama", "popcornn-server", "zimatools-mcp", "devforge", "devforge-pg"]) assert.equal(P.isProtected(n), true, n);
  for (const n of ["qbittorrent", "df-745bbe7a-e04", "homeassistant"]) assert.equal(P.isProtected(n), false, n);
  assert.equal(P.isProtected("homeassistant", { ...process.env, ZIMATOOLS_UPDATE_PROTECT: "home*" }), true);
  const saved = P.saveProtectionList(["ollama", "bad pattern; rm", "jelly*"]);
  assert.deepEqual(saved.saved, ["ollama", "jelly*"]);
  assert.equal(P.isProtected("devforge"), false);
  P.saveProtectionList(P.DEFAULT_PROTECTED);
});

test("update refused without confirm, for protected apps, and for unknown containers", async () => {
  container("ollama", "ollama/ollama:0.32.14", OLD);
  await assert.rejects(U.startAppUpdate({ name: "app", confirm: false }), /confirm=true/);
  await assert.rejects(U.startAppUpdate({ name: "ollama", confirm: true }), /protection list/);
  await assert.rejects(U.startAppUpdate({ name: "nope", confirm: true }), /not found/);
});

test("update succeeds: backup + rollback tag, pull, recreate with the new image defaults, old container removed", async () => {
  container("app", "ghcr.io/acme/app:1", OLD);
  fake.registry.set("ghcr.io/acme/app:1", { Id: NEW, RepoTags: [], RepoDigests: ["ghcr.io/acme/app@sha256:" + "5".repeat(64)], Config: { Env: ["PATH=/usr/bin", "APP_VERSION=2"], Cmd: ["run2"], Healthcheck: { Test: ["CMD", "true"] } } });
  fake.healthFor.set(NEW, "healthy");
  const job = await U.startAppUpdate({ name: "app", confirm: true });
  const done = await U.waitForJob(job.id, 10_000);
  assert.equal(done?.status, "succeeded", JSON.stringify(done));
  const now = fake.findContainer("app")!;
  assert.equal(now.Image, NEW);
  assert.ok(now.Config.Env.includes("APP_VERSION=2"), "image default env must come from the NEW image");
  assert.ok(now.Config.Env.includes("TZ=Europe/Paris"), "user env kept");
  assert.deepEqual(now.Config.Cmd, ["run2"], "image default CMD must come from the NEW image");
  assert.equal(now.Config.Hostname, undefined, "auto hostname (old container id) not frozen");
  assert.equal([...fake.containers.values()].filter((c) => c.Name.startsWith("/app")).length, 1, "parked container removed");
  assert.ok(fake.calls.includes("POST /networks/extra/connect"), "secondary network re-attached");
  assert.ok(fake.images.get(OLD)!.RepoTags.some((t) => t.startsWith("zimatools-rollback/app:")));
  assert.ok(existsSync(done!.backupPath!));
  assert.equal(JSON.parse(readFileSync(done!.backupPath!, "utf8")).oldImageId, OLD);
});

test("update fails health check → automatic rollback to the old container and image", async () => {
  container("app2", "ghcr.io/acme/app2:1", OLD);
  fake.images.get(OLD)!.RepoTags.push("ghcr.io/acme/app2:1");
  fake.registry.set("ghcr.io/acme/app2:1", { Id: BAD, RepoTags: [], RepoDigests: [], Config: { Env: [], Healthcheck: { Test: ["CMD", "false"] } } });
  fake.healthFor.set(BAD, "unhealthy");
  const job = await U.startAppUpdate({ name: "app2", confirm: true });
  const done = await U.waitForJob(job.id, 10_000);
  assert.equal(done?.status, "rolled_back", JSON.stringify(done));
  const c = fake.findContainer("app2")!;
  assert.equal(c.Image, OLD);
  assert.equal(c.State.Running, true);
  assert.equal([...fake.containers.values()].filter((x) => x.Name.startsWith("/app2")).length, 1, "failed container removed");
  assert.match(done!.error!, /healthcheck: unhealthy/);
  assert.match(done!.logsTail!, /boom/);
  assert.ok(U.recentJobs(10).some((j) => j.id === job.id));
});

test("update with an unchanged image leaves the container alone", async () => {
  const id = container("app3", "ghcr.io/acme/app3:1", OLD);
  fake.images.get(OLD)!.RepoTags.push("ghcr.io/acme/app3:1");
  fake.registry.set("ghcr.io/acme/app3:1", { ...fake.images.get(OLD)! });
  const done = await U.waitForJob((await U.startAppUpdate({ name: "app3", confirm: true })).id, 10_000);
  assert.equal(done?.status, "up_to_date");
  assert.equal(fake.findContainer("app3")!.Id, id);
});

test("verdictFromState", () => {
  assert.equal(U.verdictFromState({ Running: true, Health: { Status: "starting" } }, true, 0, 0), "wait");
  assert.equal(U.verdictFromState({ Running: true, Health: { Status: "healthy" } }, true, 0, 0), "ok");
  assert.equal(U.verdictFromState({ Running: false, Status: "exited" }, true, 0, 0), "fail");
  assert.equal(U.verdictFromState({ Running: true, Status: "running" }, false, 0, 1), "fail");
  assert.equal(U.verdictFromState({ Running: true, Status: "running" }, false, 0, 0), "wait");
});
