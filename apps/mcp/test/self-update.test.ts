import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  applyBlocker,
  applyUpdate,
  assertSha,
  healthVersionTrusted,
  buildSystemdRunArgs,
  checkForUpdate,
  compareVersions,
  isActiveStatus,
  normalizeVersion,
  parseSha256Sums,
  parseVersion,
  readStatus,
  selectExact,
  selectLatest,
  sha256File,
  updateConfig,
  type GithubRelease,
} from "../src/lib/selfUpdate.js";
import { resolveAppVersion } from "../src/lib/version.js";
import { loadRealTools } from "../src/lib/toolRegistry.js";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

// ───────── versions ─────────

test("parseVersion / normalizeVersion : semver strict, tag module-v accepté", () => {
  assert.deepEqual(parseVersion("1.2.3"), { major: 1, minor: 2, patch: 3, pre: [] });
  assert.deepEqual(parseVersion("1.2.3-rc.1")?.pre, ["rc", "1"]);
  for (const bad of ["1.2", "01.2.3", "1.2.3.4", "latest", "", "1.2.3; rm -rf /", "../1.2.3", "v1.2.3"]) assert.equal(parseVersion(bad), null, bad);
  assert.equal(normalizeVersion("module-v0.2.1"), "0.2.1");
  assert.equal(normalizeVersion("v0.2.1"), "0.2.1");
  assert.equal(normalizeVersion("0.2.1"), "0.2.1");
  assert.equal(normalizeVersion("module-v0.2"), null);
  assert.equal(normalizeVersion("$(reboot)"), null);
});

test("compareVersions : numérique (0.10 > 0.9), pré-version < finale, ordre des identifiants", () => {
  assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
  assert.ok(compareVersions("0.2.0", "0.2.0-rc.1") > 0);
  assert.ok(compareVersions("0.2.0-rc.2", "0.2.0-rc.10") < 0);
  assert.ok(compareVersions("0.2.0-alpha", "0.2.0-alpha.1") < 0);
  assert.ok(compareVersions("0.2.0-1", "0.2.0-alpha") < 0);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
  assert.throws(() => compareVersions("x", "1.0.0"));
});

// ───────── sélection de release ─────────

const assets = [{ name: "zimatools.raw" }, { name: "SHA256SUMS" }, { name: "zimatools.raw.sha256" }];
const rel = (tag: string, extra: Partial<GithubRelease> = {}): GithubRelease => ({ tag_name: tag, assets, published_at: "2026-12-03T00:00:00Z", ...extra });
const RELEASES: GithubRelease[] = [
  rel("module-v0.2.0"),
  rel("module-v0.10.0"),
  rel("module-v0.9.0"),
  rel("module-v0.11.0", { draft: true }),
  rel("module-v0.12.0-rc.1", { prerelease: true }),
  rel("module-v0.13.0", { prerelease: true }),
  rel("v9.9.9"),
  rel("module-vfoo"),
  rel("module-v0.14.0", { assets: [{ name: "install.sh" }] }),
];

test("selectLatest : plus haute release publiée avec assets, sans brouillon ni pré-version", () => {
  assert.equal(selectLatest(RELEASES)?.version, "0.10.0");
});

test("selectLatest : pré-versions seulement si demandées ; release sans assets ignorée", () => {
  assert.equal(selectLatest(RELEASES, { includePrerelease: true })?.version, "0.13.0");
  assert.equal(selectLatest([rel("module-v0.14.0", { assets: [] })]), null);
  assert.equal(selectLatest([]), null);
});

test("selectExact : version précise, jamais un brouillon, ni un tag étranger", () => {
  assert.equal(selectExact(RELEASES, "0.9.0")?.tag, "module-v0.9.0");
  assert.equal(selectExact(RELEASES, "module-v0.2.0")?.version, "0.2.0");
  assert.equal(selectExact(RELEASES, "0.11.0"), null);
  assert.equal(selectExact(RELEASES, "9.9.9"), null);
  assert.equal(selectExact(RELEASES, "0.12.0-rc.1")?.prerelease, true);
  assert.equal(selectExact(RELEASES, "n'importe quoi"), null);
});

// ───────── SHA-256 ─────────

test("parseSha256Sums : format sha256sum, nom exact, hash en minuscules", () => {
  const h = "A".repeat(64);
  const other = "b".repeat(64);
  const text = `${h}  zimatools.raw\n${other} *autre.raw\n${other}  zimatools.raw.sha256\n`;
  assert.equal(parseSha256Sums(text, "zimatools.raw"), "a".repeat(64));
  assert.equal(parseSha256Sums(text, "autre.raw"), other);
  assert.equal(parseSha256Sums(text, "absent.raw"), null);
  assert.equal(parseSha256Sums("pas un hash  zimatools.raw", "zimatools.raw"), null);
  assert.equal(parseSha256Sums("", "zimatools.raw"), null);
});

test("assertSha : refuse une différence ou un attendu invalide", () => {
  const h = sha("x");
  assert.doesNotThrow(() => assertSha(h, h));
  assert.throws(() => assertSha(h, sha("y")), /SHA-256/);
  assert.throws(() => assertSha(h, "nope"), /SHA-256/);
});

test("sha256File : correspond à sha256sum du contenu", async () => {
  const d = await mkdtemp(join(tmpdir(), "zt-sha-"));
  await writeFile(join(d, "f"), "contenu");
  assert.equal(await sha256File(join(d, "f")), sha("contenu"));
});

// ───────── update_check / update_apply (réseau et systemd simulés) ─────────

const RAW = Buffer.from("faux-zimatools-raw-0.3.0");
const OLD = Buffer.from("ancien-zimatools-raw-0.2.0");

function fakeFetcher(opts: { rawBody?: Buffer; sums?: string; releases?: GithubRelease[]; apiStatus?: number } = {}) {
  const calls: string[] = [];
  const raw = opts.rawBody ?? RAW;
  const f = async (url: string) => {
    calls.push(url);
    if (url.startsWith("https://api.github.com/repos/bobdivx/zimatools/releases")) {
      return new Response(JSON.stringify(opts.releases ?? [rel("module-v0.3.0"), rel("module-v0.2.0")]), { status: opts.apiStatus ?? 200 });
    }
    if (url === "https://github.com/bobdivx/zimatools/releases/download/module-v0.3.0/SHA256SUMS") {
      return new Response(opts.sums ?? `${sha(RAW)}  zimatools.raw\n`);
    }
    if (url === "https://github.com/bobdivx/zimatools/releases/download/module-v0.3.0/zimatools.raw") return new Response(raw);
    return new Response("not found", { status: 404 });
  };
  return { f, calls };
}

async function sandbox(version: string | null = "0.2.0", env: Record<string, string> = {}) {
  const d = await mkdtemp(join(tmpdir(), "zt-upd-"));
  const root = join(d, "lib");
  await mkdir(root, { recursive: true });
  if (version) await writeFile(join(root, "VERSION.json"), JSON.stringify({ name: "zimatools", version, gitSha: "abc1234" }));
  await writeFile(join(d, "installed.raw"), OLD);
  await writeFile(join(d, "updater.sh"), "#!/bin/sh\nexit 0\n");
  const cfg = updateConfig({
    ZIMATOOLS_DATA_DIR: join(d, "data"),
    ZIMATOOLS_ROOT: root,
    ZIMATOOLS_SYSEXT_PATH: join(d, "installed.raw"),
    ZIMATOOLS_UPDATER_SCRIPT: join(d, "updater.sh"),
    ZIMATOOLS_RUNTIME: "zimaos-module",
    ZIMATOOLS_PORT: "8484",
    ...env,
  } as NodeJS.ProcessEnv);
  return { d, cfg };
}

function fakeRunner() {
  const calls: { cmd: string; args: string[] }[] = [];
  return { calls, run: async (cmd: string, args: string[]) => (calls.push({ cmd, args }), { stdout: "", stderr: "" }) };
}

test("update_check : version installée, dernière release, mise à jour disponible", async () => {
  const { cfg } = await sandbox("0.2.0");
  const r = await checkForUpdate(cfg, { fetcher: fakeFetcher().f });
  assert.equal(r.installed.version, "0.2.0");
  assert.equal(r.latest?.version, "0.3.0");
  assert.equal(r.updateAvailable, true);
  assert.equal(r.lastUpdate, null);
  assert.equal(r.selfUpdate.applicable, true);
  const same = await checkForUpdate(cfg, { fetcher: fakeFetcher({ releases: [rel("module-v0.2.0")] }).f });
  assert.equal(same.updateAvailable, false);
});

test("update_check : GitHub injoignable => erreur lisible, état local conservé", async () => {
  const { cfg } = await sandbox("0.2.0");
  const r = await checkForUpdate(cfg, { fetcher: fakeFetcher({ apiStatus: 403 }).f });
  assert.match(r.error ?? "", /GitHub API 403/);
  assert.equal(r.installed.version, "0.2.0");
  assert.equal(r.latest, null);
  assert.equal(r.updateAvailable, null);
});

test("update_check : relit le dernier statut écrit par le job", async () => {
  const { cfg } = await sandbox("0.3.0");
  await mkdir(cfg.updateDir, { recursive: true });
  await writeFile(cfg.statusFile, JSON.stringify({ state: "rolled_back", from: "0.2.0", to: "0.3.0", message: "health KO" }));
  const r = await checkForUpdate(cfg, { fetcher: fakeFetcher().f });
  assert.equal(r.lastUpdate?.state, "rolled_back");
});

test("statut actif trop ancien => stale, ne bloque plus", async () => {
  const { cfg } = await sandbox();
  await mkdir(cfg.updateDir, { recursive: true });
  const old = new Date(Date.now() - 3 * 3600_000).toISOString();
  await writeFile(cfg.statusFile, JSON.stringify({ state: "running", updatedAt: old }));
  const s = await readStatus(cfg);
  assert.equal(s?.stale, true);
  assert.equal(isActiveStatus(s), false);
  assert.equal(isActiveStatus({ state: "running", updatedAt: new Date().toISOString() }), true);
  assert.equal(isActiveStatus({ state: "success", updatedAt: new Date().toISOString() }), false);
});

test("update_apply : exige confirm=true, avant tout accès réseau", async () => {
  const { cfg } = await sandbox();
  const net = fakeFetcher();
  const run = fakeRunner();
  for (const confirm of [false, undefined as any, "true" as any]) {
    await assert.rejects(applyUpdate({ version: "0.3.0", confirm }, cfg, { fetcher: net.f, runner: run.run }), /confirm=true/);
  }
  assert.equal(net.calls.length, 0);
  assert.equal(run.calls.length, 0);
});

test("update_apply : refusé hors module ZimaOS ou si désactivé", async () => {
  const docker = await sandbox("0.2.0", { ZIMATOOLS_RUNTIME: "docker" });
  assert.match(applyBlocker(docker.cfg) ?? "", /module ZimaOS/);
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, docker.cfg, { fetcher: fakeFetcher().f, runner: fakeRunner().run }), /module ZimaOS/);
  const off = await sandbox("0.2.0", { ZIMATOOLS_SELF_UPDATE: "0" });
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, off.cfg), /désactivée/);
});

test("update_apply : version cible invalide ou injection => refus", async () => {
  const { cfg } = await sandbox();
  for (const version of ["latest", "0.3", "0.3.0; reboot", "$(id)", ""]) {
    await assert.rejects(applyUpdate({ version, confirm: true }, cfg, { fetcher: fakeFetcher().f, runner: fakeRunner().run }), /invalide/, version);
  }
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true, sha256: "xyz" }, cfg), /sha256 invalide/);
});

test("update_apply : pas de downgrade / réinstallation sans force", async () => {
  const { cfg } = await sandbox("0.3.0");
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: fakeFetcher().f, runner: fakeRunner().run }), /pas plus récente/);
  await assert.rejects(applyUpdate({ version: "0.2.0", confirm: true }, cfg, { fetcher: fakeFetcher().f, runner: fakeRunner().run }), /pas plus récente/);
});

test("update_apply : release inexistante ou brouillon => refus", async () => {
  const { cfg } = await sandbox("0.2.0");
  const net = fakeFetcher({ releases: [rel("module-v0.3.0", { draft: true })] });
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: net.f, runner: fakeRunner().run }), /Aucune release publiée/);
});

test("update_apply : SHA-256 incorrect => rien installé, rien laissé sur disque, aucun job", async () => {
  const { cfg } = await sandbox("0.2.0");
  const net = fakeFetcher({ rawBody: Buffer.from("image corrompue ou malveillante") });
  const run = fakeRunner();
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: net.f, runner: run.run }), /SHA-256/);
  assert.equal(run.calls.length, 0);
  assert.equal(existsSync(cfg.statusFile), false);
  const left = (await readdir(cfg.updateDir).catch(() => [])).filter((n) => n.startsWith("run-"));
  assert.deepEqual(left, []);
  assert.deepEqual(await readdir(join(cfg.updateDir, "backups")).catch(() => []), []);
});

test("update_apply : sha256 fourni différent de SHA256SUMS => refus", async () => {
  const { cfg } = await sandbox("0.2.0");
  await assert.rejects(
    applyUpdate({ version: "0.3.0", confirm: true, sha256: sha("autre") }, cfg, { fetcher: fakeFetcher().f, runner: fakeRunner().run }),
    /ne correspond pas/,
  );
});

test("update_apply : SHA256SUMS sans zimatools.raw => refus", async () => {
  const { cfg } = await sandbox("0.2.0");
  await assert.rejects(
    applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: fakeFetcher({ sums: `${sha(RAW)}  autre.raw\n` }).f, runner: fakeRunner().run }),
    /ne contient pas/,
  );
});

test("update_apply : succès => sauvegarde identique, statut scheduled, job systemd-run détaché", async () => {
  const { cfg } = await sandbox("0.2.0");
  const run = fakeRunner();
  const out = await applyUpdate({ version: "module-v0.3.0", confirm: true, sha256: sha(RAW) }, cfg, { fetcher: fakeFetcher().f, runner: run.run, now: () => 1_800_000_000_000 });
  assert.equal(out.scheduled, true);
  assert.equal(out.from, "0.2.0");
  assert.equal(out.to, "0.3.0");
  assert.equal(out.sha256, sha(RAW));
  assert.equal(out.unit, "zimatools-update-1800000000");

  // sauvegarde = copie exacte de l'image installée, nommée zimatools.raw
  assert.ok(out.backup.endsWith("/zimatools.raw")); // zpkg déduit le nom du module du nom du fichier
  assert.equal(basename(out.backup), "zimatools.raw");
  assert.equal(await sha256File(out.backup), sha(OLD));

  // l'image téléchargée est vérifiée et en place pour le job
  const runDir = (await readdir(cfg.updateDir)).find((n) => n.startsWith("run-"))!;
  assert.equal(await sha256File(join(cfg.updateDir, runDir, "zimatools.raw")), sha(RAW)); // image à installer : aussi zimatools.raw

  // job détaché : unité transitoire, sans bloquer, args passés sans shell
  assert.equal(run.calls.length, 1);
  const { cmd, args } = run.calls[0];
  assert.equal(cmd, "systemd-run");
  assert.ok(args.includes("--no-block"));
  assert.ok(args.includes("--unit=zimatools-update-1800000000"));
  assert.ok(args.includes("--setenv=ZIMATOOLS_UPDATE_REPO=bobdivx/zimatools"));
  assert.ok(args.includes("--setenv=ZIMATOOLS_UPDATE_STRICT_TARGET=1")); // 0.3.0 : /health publie la vraie version
  assert.ok(args.includes("--setenv=ZIMATOOLS_UPDATE_STRICT_FROM=0")); // 0.2.0 : /health affiche encore "0.1.0" en dur
  const i = args.indexOf("/bin/sh");
  assert.equal(args[i + 1], join(cfg.updateDir, runDir, "updater.sh"));
  assert.deepEqual(args.slice(i + 2), [join(cfg.updateDir, runDir), "0.3.0", "0.2.0", sha(RAW), out.backup, cfg.statusFile, "8484"]);

  const st = await readStatus(cfg, 1_800_000_000_000);
  assert.equal(st?.state, "scheduled");
  assert.equal(st?.to, "0.3.0");
  assert.equal(isActiveStatus(st, 1_800_000_000_000), true);

  // un second appel est refusé tant que le job est actif
  await assert.rejects(
    applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: fakeFetcher().f, runner: run.run, now: () => 1_800_000_030_000 }),
    /déjà en cours/,
  );
  assert.equal(run.calls.length, 1);
});

test("update_apply : systemd-run indisponible => statut failed, rien d'installé, erreur claire", async () => {
  const { cfg } = await sandbox("0.2.0");
  const runner = async () => {
    throw Object.assign(new Error("spawn systemd-run ENOENT"), { stderr: "" });
  };
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: fakeFetcher().f, runner }), /Rien n'a été modifié/);
  assert.equal((await readStatus(cfg))?.state, "failed");
  assert.equal(await sha256File(cfg.sysextPath), sha(OLD));
  // et un nouvel essai reste possible
  const run = fakeRunner();
  await applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: fakeFetcher().f, runner: run.run });
  assert.equal(run.calls.length, 1);
});

test("update_apply : image installée introuvable => pas de sauvegarde, donc pas de mise à jour", async () => {
  const { cfg } = await sandbox("0.2.0", { ZIMATOOLS_SYSEXT_PATH: "/nonexistent/zimatools.raw" });
  const run = fakeRunner();
  await assert.rejects(applyUpdate({ version: "0.3.0", confirm: true }, cfg, { fetcher: fakeFetcher().f, runner: run.run }), /pas de sauvegarde possible/);
  assert.equal(run.calls.length, 0);
});

test("buildSystemdRunArgs : unité nommée, détachée, bornée dans le temps", () => {
  const a = buildSystemdRunArgs("zimatools-update-1", "/x/updater.sh", ["a", "b"]);
  assert.deepEqual(a.slice(0, 3), ["--unit=zimatools-update-1", "--no-block", "--collect"]);
  assert.ok(a.some((x) => x.startsWith("--property=RuntimeMaxSec=")));
  assert.deepEqual(a.slice(-4), ["/bin/sh", "/x/updater.sh", "a", "b"]);
});

test("les deux outils sont chargés par le serveur avec les bonnes annotations", async () => {
  const tools = await loadRealTools();
  const names = tools.map((t) => t.name);
  assert.ok(names.includes("zimatools.update_check"));
  assert.ok(names.includes("zimatools.update_apply"));
  const dir = new URL("../src/tools/", import.meta.url);
  const Check = (await import(new URL("ZimatoolsUpdateCheckTool.ts", dir).href)).default;
  const Apply = (await import(new URL("ZimatoolsUpdateApplyTool.ts", dir).href)).default;
  const check = new Check();
  const apply = new Apply();
  assert.equal(check.annotations.readOnlyHint, true);
  assert.equal(apply.annotations.destructiveHint, true);
  assert.equal(apply.annotations.readOnlyHint, false);
  const def = JSON.stringify(apply.toolDefinition.inputSchema);
  assert.ok(def.includes("confirm") && def.includes("version"));
  // appel sans confirm : refus, pas d'exécution
  assert.match(await apply.execute({ version: "0.3.0", confirm: false }), /confirm=true/);
});

test("healthVersionTrusted : /health publie la vraie version à partir de 0.2.1 seulement", () => {
  assert.equal(healthVersionTrusted("0.2.0"), false);
  assert.equal(healthVersionTrusted("0.1.0"), false);
  assert.equal(healthVersionTrusted("0.2.1"), true);
  assert.equal(healthVersionTrusted("0.3.0"), true);
  assert.equal(healthVersionTrusted("0.2.1-rc.1"), false);
  assert.equal(healthVersionTrusted("unknown"), false);
});

test("resolveAppVersion : VERSION.json du module, puis package.json, jamais une constante en dur", async () => {
  const d = await mkdtemp(join(tmpdir(), "zt-ver-"));
  await writeFile(join(d, "VERSION.json"), JSON.stringify({ version: "9.8.7" }));
  await writeFile(join(d, "package.json"), JSON.stringify({ version: "1.2.3" }));
  assert.equal(resolveAppVersion({ ZIMATOOLS_ROOT: d } as NodeJS.ProcessEnv, join(d, "package.json")), "9.8.7");
  assert.equal(resolveAppVersion({} as NodeJS.ProcessEnv, join(d, "package.json")), "1.2.3");
  assert.equal(resolveAppVersion({ ZIMATOOLS_ROOT: "/nonexistent" } as NodeJS.ProcessEnv, join(d, "package.json")), "1.2.3");
  assert.equal(resolveAppVersion({} as NodeJS.ProcessEnv, join(d, "absent.json")), "unknown");
});
