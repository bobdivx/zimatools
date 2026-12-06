import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path, { join } from "node:path";
import { updateConfig, type GithubRelease } from "../src/lib/selfUpdate.js";
import { createSelfUpdateService } from "../src/lib/selfUpdateHttp.js";

const STATIC = "static-token-self-update-ok";
process.env.ZIMATOOLS_ADMIN_PASSWORD = "phrase-admin-self-update";
process.env.ZIMATOOLS_MCP_TOKEN = STATIC;
delete process.env.ZIMAOS_SSH_HOST;
delete process.env.ZIMAOS_API_BASE;
process.env.ZIMATOOLS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zima-su-api-"));

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const RAW = Buffer.from("faux-zimatools-raw-0.7.0");
const OLD = Buffer.from("ancien-zimatools-raw-0.6.1");
const DL = "https://github.com/bobdivx/zimatools/releases/download/module-v0.7.0/";

const rel = (tag: string): GithubRelease => ({
  tag_name: tag,
  html_url: `https://github.com/bobdivx/zimatools/releases/tag/${tag}`,
  assets: [{ name: "zimatools.raw" }, { name: "SHA256SUMS" }, { name: "zimatools.raw.sha256" }],
});

function fakeFetcher(opts: { published?: string | null; sums?: string } = {}) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    if (url.startsWith("https://api.github.com/repos/bobdivx/zimatools/releases")) {
      return new Response(JSON.stringify([rel("module-v0.7.0"), rel("module-v0.6.1")]));
    }
    if (url === `${DL}zimatools.raw.sha256`) {
      if (opts.published === null) return new Response("not found", { status: 404 });
      return new Response(opts.published ?? `${sha(RAW)}  zimatools.raw\n`);
    }
    if (url === `${DL}SHA256SUMS`) return new Response(opts.sums ?? `${sha(RAW)}  zimatools.raw\n`);
    if (url === `${DL}zimatools.raw`) return new Response(RAW);
    return new Response("not found", { status: 404 });
  };
  return { f, calls };
}

async function sandbox(version = "0.6.1") {
  const d = await mkdtemp(join(tmpdir(), "zt-su-http-"));
  const root = join(d, "lib");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "VERSION.json"), JSON.stringify({ name: "zimatools", version }));
  await writeFile(join(d, "installed.raw"), OLD);
  await writeFile(join(d, "updater.sh"), "#!/bin/sh\nexit 0\n");
  const cfg = updateConfig({
    ZIMATOOLS_DATA_DIR: join(d, "data"),
    ZIMATOOLS_ROOT: root,
    ZIMATOOLS_SYSEXT_PATH: join(d, "installed.raw"),
    ZIMATOOLS_UPDATER_SCRIPT: join(d, "updater.sh"),
    ZIMATOOLS_RUNTIME: "zimaos-module",
    ZIMATOOLS_PORT: "8484",
  } as NodeJS.ProcessEnv);
  return cfg;
}

function fakeRunner() {
  const calls: { cmd: string; args: string[] }[] = [];
  return { calls, run: async (cmd: string, args: string[]) => (calls.push({ cmd, args }), { stdout: "", stderr: "" }) };
}

test("self-update http : check signale la nouvelle version et garde le résultat en cache", async () => {
  const cfg = await sandbox();
  const net = fakeFetcher();
  let t = 1_800_000_000_000;
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: net.f, now: () => t });
  const a = await svc.check();
  assert.equal(a.updateAvailable, true);
  assert.equal(a.latest?.version, "0.7.0");
  assert.equal(a.installed.version, "0.6.1");
  const api = () => net.calls.filter((u) => u.startsWith("https://api.github.com")).length;
  await svc.check();
  assert.equal(api(), 1, "2e lecture servie par le cache");
  await svc.check(true);
  assert.equal(api(), 2, "refresh=1 relit GitHub");
  t += 11 * 60 * 1000;
  await svc.check();
  assert.equal(api(), 3, "cache expiré après 10 min");
});

test("self-update http : apply refuse sans confirm=true, sans rien télécharger", async () => {
  const cfg = await sandbox();
  const net = fakeFetcher();
  const run = fakeRunner();
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: net.f, runner: run.run });
  for (const confirm of [undefined, false, "true", 1]) {
    const out = await svc.apply({ version: "0.7.0", confirm });
    assert.equal(out.status, 400);
    assert.match(String((out.body as any).error), /confirm=true/);
  }
  assert.equal(net.calls.length, 0);
  assert.equal(run.calls.length, 0);
});

test("self-update http : apply lit zimatools.raw.sha256 et le passe à applyUpdate (même job que update_apply)", async () => {
  const cfg = await sandbox();
  const net = fakeFetcher();
  const run = fakeRunner();
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: net.f, runner: run.run, now: () => 1_800_000_000_000 });
  const out = await svc.apply({ version: "0.7.0", confirm: true });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  const body = out.body as any;
  assert.equal(body.ok, true);
  assert.equal(body.scheduled, true);
  assert.equal(body.from, "0.6.1");
  assert.equal(body.to, "0.7.0");
  assert.equal(body.publishedSha256, sha(RAW));
  assert.equal(body.sha256, sha(RAW));
  assert.ok(net.calls.includes(`${DL}zimatools.raw.sha256`));
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].cmd, "systemd-run");
});

test("self-update http : empreinte publiée différente de SHA256SUMS => refus, aucun job", async () => {
  const cfg = await sandbox();
  const run = fakeRunner();
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: fakeFetcher({ published: `${sha("autre")}  zimatools.raw\n` }).f, runner: run.run });
  const out = await svc.apply({ version: "0.7.0", confirm: true });
  assert.equal(out.status, 400);
  assert.equal((out.body as any).refused, true);
  assert.match(String((out.body as any).error), /SHA256SUMS/);
  assert.equal(run.calls.length, 0);
});

test("self-update http : image différente des deux empreintes => refus (SHA-256 vérifié)", async () => {
  const cfg = await sandbox();
  const run = fakeRunner();
  const bad = `${sha("pas-la-bonne-image")}  zimatools.raw\n`;
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: fakeFetcher({ published: bad, sums: bad }).f, runner: run.run });
  const out = await svc.apply({ version: "0.7.0", confirm: true });
  assert.equal(out.status, 400);
  assert.match(String((out.body as any).error), /SHA-256/);
  assert.equal(run.calls.length, 0);
});

test("self-update http : release sans zimatools.raw.sha256 => SHA256SUMS seul fait foi", async () => {
  const cfg = await sandbox();
  const run = fakeRunner();
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: fakeFetcher({ published: null }).f, runner: run.run });
  const out = await svc.apply({ version: "0.7.0", confirm: true });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal((out.body as any).publishedSha256, null);
  assert.equal(run.calls.length, 1);
});

test("self-update http : version déjà installée ou invalide => refus", async () => {
  const cfg = await sandbox("0.7.0");
  const run = fakeRunner();
  const svc = createSelfUpdateService({ config: () => cfg, fetcher: fakeFetcher().f, runner: run.run });
  assert.equal((await svc.apply({ version: "0.7.0", confirm: true })).status, 400);
  assert.equal((await svc.apply({ version: "../../etc", confirm: true })).status, 400);
  assert.equal((await svc.apply({ confirm: true })).status, 400);
  assert.equal(run.calls.length, 0);
});

test("routes /api/self-update/* : 401 sans jeton, branchées sur le service avec jeton", async () => {
  const { createHttpApp } = await import("../src/httpApi.js");
  const cfg = await sandbox();
  const run = fakeRunner();
  const app = createHttpApp({ selfUpdate: createSelfUpdateService({ config: () => cfg, fetcher: fakeFetcher().f, runner: run.run }) });
  assert.equal((await app.request("/api/self-update/check")).status, 401);
  assert.equal((await app.request("/api/self-update/apply", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })).status, 401);
  const auth = { authorization: `Bearer ${STATIC}`, "content-type": "application/json" };
  const check = await app.request("/api/self-update/check", { headers: auth });
  assert.equal(check.status, 200);
  const c = (await check.json()) as any;
  assert.equal(c.updateAvailable, true);
  assert.equal(c.latest.version, "0.7.0");
  const noConfirm = await app.request("/api/self-update/apply", { method: "POST", headers: auth, body: JSON.stringify({ version: "0.7.0" }) });
  assert.equal(noConfirm.status, 400);
  assert.equal(run.calls.length, 0);
  const ok = await app.request("/api/self-update/apply", { method: "POST", headers: auth, body: JSON.stringify({ version: "0.7.0", confirm: true }) });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as any).scheduled, true);
  assert.equal(run.calls.length, 1);
});
