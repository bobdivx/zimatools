import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Teste le vrai script du job détaché (module/rootfs/usr/lib/zimatools/zimatools-update.sh) avec de
 * faux zpkg / systemctl / curl : « installer » une image = écrire son contenu (un VERSION.json) dans la
 * racine factice ; /health répond OK sauf si la version installée est listée dans BAD_VERSIONS.
 */
const SCRIPT = fileURLToPath(new URL("../../../module/rootfs/usr/lib/zimatools/zimatools-update.sh", import.meta.url));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const img = (v: string) => JSON.stringify({ version: v }) + "\n";

async function setup(opts: { zpkgFailsFor?: string; badVersions?: string; restartFails?: boolean; backup?: boolean; backupName?: string; prev?: boolean; strictTarget?: boolean; strictFrom?: boolean; hardcodedHealth?: string } = {}) {
  const d = await mkdtemp(join(tmpdir(), "zt-job-"));
  const bin = join(d, "bin");
  const root = join(d, "root");
  const run = join(d, "run");
  await mkdir(bin);
  await mkdir(root);
  await mkdir(run);
  await writeFile(join(root, "VERSION.json"), img("0.2.0"));
  await writeFile(join(run, "zimatools.raw"), img("0.3.0"));
  await mkdir(join(d, "backup"));
  if (opts.backup !== false) await writeFile(join(d, "backup", opts.backupName ?? "zimatools.raw"), img("0.2.0"));
  const prev = join(d, "prev");
  await mkdir(prev);
  await writeFile(join(prev, "zimatools.raw"), img("0.2.0"));
  await writeFile(join(prev, "SHA256SUMS"), `${sha(img("0.2.0"))}  zimatools.raw\n`);
  const fake = (name: string, body: string) => {
    return writeFile(join(bin, name), `#!/bin/sh\n${body}\n`).then(() => chmodSync(join(bin, name), 0o755));
  };
  await fake("zpkg", `echo "zpkg $*" >> "$FAKE_LOG"
[ "$1 $2" = "install --force" ] || exit 64
# comme le vrai zpkg : le nom du module est déduit du nom du fichier
[ "$(basename "$3")" = "zimatools.raw" ] || { echo "module not pass validate" >&2; exit 1; }
if [ -n "$ZPKG_FAILS_FOR" ] && grep -q "\\"$ZPKG_FAILS_FOR\\"" "$3"; then exit 1; fi
cp "$3" "$ZIMATOOLS_ROOT/VERSION.json"`);
  await fake("systemctl", `echo "systemctl $*" >> "$FAKE_LOG"; ${opts.restartFails ? "exit 1" : "exit 0"}`);
  await fake("curl", `out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; http*) url="$1" ;; esac; shift; done
if [ -n "$out" ]; then
  echo "curl $url" >> "$FAKE_LOG"
  [ -n "$PREV_DIR" ] || exit 22
  case "$url" in
    */module-v0.2.0/SHA256SUMS) cp "$PREV_DIR/SHA256SUMS" "$out" ;;
    */module-v0.2.0/zimatools.raw) cp "$PREV_DIR/zimatools.raw" "$out" ;;
    *) exit 22 ;;
  esac
  exit 0
fi
for v in $BAD_VERSIONS; do grep -q "\"$v\"" "$ZIMATOOLS_ROOT/VERSION.json" && exit 22; done
v=$(sed -n 's/.*"version" *: *"\\([^"]*\\)".*/\\1/p' "$ZIMATOOLS_ROOT/VERSION.json")
printf '{"ok":true,"service":"zimatools","version":"%s"}\n' "\${HEALTH_FIXED_VERSION:-$v}"`);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    ZIMATOOLS_ROOT: root,
    ZIMATOOLS_UPDATE_DELAY: "0",
    ZIMATOOLS_UPDATE_HEALTH_TIMEOUT: "2",
    FAKE_LOG: join(d, "calls.log"),
    ZPKG_FAILS_FOR: opts.zpkgFailsFor ?? "",
    BAD_VERSIONS: opts.badVersions ?? "",
    PREV_DIR: opts.prev ? prev : "",
    ZIMATOOLS_UPDATE_STRICT_TARGET: opts.strictTarget ? "1" : "0",
    ZIMATOOLS_UPDATE_STRICT_FROM: opts.strictFrom ? "1" : "0",
    HEALTH_FIXED_VERSION: opts.hardcodedHealth ?? "",
  };
  const status = join(d, "status.json");
  const exec = (wantSha = sha(img("0.3.0"))) =>
    spawnSync("sh", [SCRIPT, run, "0.3.0", "0.2.0", wantSha, join(d, "backup", opts.backupName ?? "zimatools.raw"), status, "8484"], { env, encoding: "utf8" });
  const read = async () => JSON.parse(await readFile(status, "utf8"));
  const calls = async () => (await readFile(env.FAKE_LOG, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  const installed = async () => JSON.parse(await readFile(join(root, "VERSION.json"), "utf8")).version as string;
  return { exec, read, calls, installed, d };
}

test("job : succès => zpkg install + restart, version et /health confirmés, statut success", async () => {
  const t = await setup();
  const r = t.exec();
  assert.equal(r.status, 0, r.stderr);
  const st = await t.read();
  assert.equal(st.state, "success");
  assert.equal(st.to, "0.3.0");
  assert.equal(st.from, "0.2.0");
  assert.ok(st.finishedAt);
  assert.equal(await t.installed(), "0.3.0");
  const calls = await t.calls();
  assert.match(calls[0], /^zpkg install --force .*\/run\/zimatools\.raw$/);
  assert.equal(calls[1], "systemctl restart zimatools.service");
  assert.equal(calls.length, 2);
});

test("job : SHA-256 différent => rien installé, statut failed", async () => {
  const t = await setup();
  const r = t.exec(sha("autre chose"));
  assert.equal(r.status, 1);
  assert.equal((await t.read()).state, "failed");
  assert.equal(await t.installed(), "0.2.0");
  assert.deepEqual(await t.calls(), []);
});

test("job : zpkg install en échec => retour arrière vers la sauvegarde, statut rolled_back", async () => {
  const t = await setup({ zpkgFailsFor: "0.3.0" });
  const r = t.exec();
  assert.equal(r.status, 1);
  const st = await t.read();
  assert.equal(st.state, "rolled_back");
  assert.match(st.message, /retour arrière vers 0\.2\.0/);
  assert.equal(await t.installed(), "0.2.0");
  assert.ok((await t.calls()).some((c) => c.includes("/backup/zimatools.raw")));
});

test("job : /health KO sur la nouvelle version => retour arrière automatique", async () => {
  const t = await setup({ badVersions: "0.3.0" });
  const r = t.exec();
  assert.equal(r.status, 1);
  const st = await t.read();
  assert.equal(st.state, "rolled_back");
  assert.equal(await t.installed(), "0.2.0");
  const calls = await t.calls();
  assert.equal(calls.filter((c) => c.startsWith("systemctl restart")).length, 2);
});

test("job : redémarrage en échec => retour arrière tenté", async () => {
  const t = await setup({ restartFails: true });
  const r = t.exec();
  // le restart échoue aussi pendant le retour arrière : on le signale, sans prétendre que c'est réparé
  assert.equal(r.status, 2);
  assert.equal((await t.read()).state, "rollback_failed");
});

test("job : retour arrière impossible (sauvegarde absente) => rollback_failed", async () => {
  const t = await setup({ badVersions: "0.3.0", backup: false });
  const r = t.exec();
  assert.equal(r.status, 2);
  const st = await t.read();
  assert.equal(st.state, "rollback_failed");
  assert.match(st.message, /retour arrière impossible/);
});

test("job : le statut est du JSON valide, écrit de façon atomique (pas de .tmp restant)", async () => {
  const t = await setup();
  t.exec();
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual((await readdir(t.d)).filter((n) => n.includes(".tmp")), []);
});

test("job : sauvegarde mal nommée (zimatools-0.2.0.raw) refusée par zpkg + release re-téléchargée => rolled_back", async () => {
  // reproduit l'incident du 2026-12-03 : « module not pass validate » quand le .raw ne s'appelle pas zimatools.raw
  const t = await setup({ badVersions: "0.3.0", backupName: "zimatools-0.2.0.raw", prev: true });
  const r = t.exec();
  assert.equal(r.status, 1);
  const st = await t.read();
  assert.equal(st.state, "rolled_back");
  assert.match(st.message, /re-téléchargée/);
  assert.equal(await t.installed(), "0.2.0");
  assert.ok((await t.calls()).some((c) => c.startsWith("curl https://github.com/bobdivx/zimatools/releases/download/module-v0.2.0/")));
});

test("job : sauvegarde mal nommée et re-téléchargement impossible => rollback_failed (jamais un faux succès)", async () => {
  const t = await setup({ badVersions: "0.3.0", backupName: "zimatools-0.2.0.raw" });
  const r = t.exec();
  assert.equal(r.status, 2);
  assert.equal((await t.read()).state, "rollback_failed");
});

test("job : release re-téléchargée au SHA-256 incorrect => jamais installée", async () => {
  const t = await setup({ badVersions: "0.3.0", backupName: "zimatools-0.2.0.raw", prev: true });
  await writeFile(join(t.d, "prev", "SHA256SUMS"), `${sha("autre")}  zimatools.raw\n`);
  const r = t.exec();
  assert.equal(r.status, 2);
  assert.equal((await t.read()).state, "rollback_failed");
  assert.equal((await t.calls()).filter((c) => c.startsWith("zpkg")).length, 2); // image cible + sauvegarde mal nommée, pas la release douteuse
});

test("job strict : /health doit publier la version cible (sinon retour arrière)", async () => {
  const ok = await setup({ strictTarget: true });
  assert.equal(ok.exec().status, 0);
  const bad = await setup({ strictTarget: true, hardcodedHealth: "0.1.0" });
  assert.equal(bad.exec().status, 1);
  assert.equal((await bad.read()).state, "rolled_back");
});

test("job non strict (cible <= 0.2.0) : /health affichant 0.1.0 en dur ne bloque pas, VERSION.json fait foi", async () => {
  const t = await setup({ hardcodedHealth: "0.1.0" });
  assert.equal(t.exec().status, 0);
  assert.equal((await t.read()).state, "success");
});
