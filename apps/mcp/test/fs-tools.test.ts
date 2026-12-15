import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  FsRefused,
  configuredRoots,
  createDirectorySafe,
  editFileSafe,
  fileInfo,
  listDirectory,
  loadFsSettings,
  readFileSafe,
  readFsAudit,
  resolveSafe,
  saveFsSettings,
  searchFiles,
  writeFileSafe,
  type FsEnv,
} from "../src/lib/fsTools.js";

function setup(extra: NodeJS.ProcessEnv = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zt-fs-")));
  const media = path.join(base, "media");
  const data = path.join(base, "DATA");
  const outside = path.join(base, "outside");
  for (const d of [media, data, outside, path.join(data, "AppData", "zimatools-module"), path.join(data, "AppData", "zimatools-docker-backup-x"), path.join(data, "AppData", "other")]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.mkdirSync(path.join(media, "Documents", "Pro"), { recursive: true });
  fs.writeFileSync(path.join(media, "Documents", "notes.txt"), "hello zimatools\nsecond line\n");
  fs.writeFileSync(path.join(media, "Documents", "Pro", "Facture-2025.pdf"), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2]));
  fs.writeFileSync(path.join(outside, "secret.txt"), "nope");
  fs.writeFileSync(path.join(data, "AppData", "zimatools-module", "secrets.env"), "ZIMATOOLS_ADMIN_PASSWORD=x\n");
  fs.writeFileSync(path.join(data, "AppData", "zimatools-docker-backup-x", "docker-inspect.json"), "{}");
  fs.writeFileSync(path.join(data, "AppData", "other", "config.yml"), "port: 1\n");
  fs.symlinkSync(outside, path.join(media, "escape"));
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(media, "secret-link.txt"));
  fs.symlinkSync(path.join(media, "Documents"), path.join(data, "docs-link"));
  fs.symlinkSync(path.join(outside, "ghost.txt"), path.join(media, "dangling.txt"));
  const env: NodeJS.ProcessEnv = {
    ZIMATOOLS_FS_ROOTS: media + ":" + data,
    ZIMATOOLS_DATA_DIR: path.join(data, "AppData", "zimatools-module"),
    ZIMATOOLS_ADMIN_PASSWORD: "admin-fs-test",
    ...extra,
  };
  const d: FsEnv = { env };
  return { base, media, data, outside, env, d };
}

const refused = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: any) => e instanceof FsRefused && e.code === code, "expected refusal " + code);

describe("fs tools: roots and path resolution", () => {
  it("defaults to /media and /DATA, never /", () => {
    assert.deepEqual(configuredRoots({}), ["/media", "/DATA"]);
    assert.deepEqual(configuredRoots({ ZIMATOOLS_FS_ROOTS: "/,relative,/srv/x/,/srv/x" }), ["/srv/x"]);
  });

  it("refuses relative paths, traversal and paths outside the roots", () => {
    const { media, outside, d } = setup();
    refused(() => resolveSafe("Documents", d), "bad_path");
    refused(() => resolveSafe(media + "/../outside/secret.txt", d), "outside_roots");
    refused(() => resolveSafe(outside + "/secret.txt", d), "outside_roots");
    refused(() => resolveSafe("/etc/passwd", d), "outside_roots");
    refused(() => resolveSafe(media + "/a\0b", d), "bad_path");
    assert.equal(resolveSafe(media + "/Documents/../Documents/notes.txt", d).exists, true);
  });

  it("refuses symbolic links that leave the roots, accepts those that stay inside", () => {
    const { media, data, d } = setup();
    refused(() => resolveSafe(media + "/escape/secret.txt", d), "symlink_escape");
    refused(() => resolveSafe(media + "/secret-link.txt", d), "symlink_escape");
    refused(() => readFileSafe(media + "/escape/secret.txt", {}, d), "symlink_escape");
    refused(() => resolveSafe(media + "/escape/new-file.txt", d), "symlink_escape");
    assert.equal(readFileSafe(data + "/docs-link/notes.txt", {}, d).content, "hello zimatools\nsecond line\n");
  });

  it("never reaches ZimaTools data, its zimatools* siblings, or ZIMATOOLS_FS_DENY", () => {
    const { data, d, env } = setup();
    refused(() => readFileSafe(data + "/AppData/zimatools-module/secrets.env", {}, d), "denied");
    refused(() => fileInfo(data + "/AppData/zimatools-docker-backup-x/docker-inspect.json", d), "denied");
    const names = listDirectory(data + "/AppData", {}, d).entries.map((e) => e.name);
    assert.deepEqual(names, ["other"]);
    assert.equal(searchFiles("secrets", {}, d).hits.length, 0);
    refused(() => fileInfo(data + "/AppData/other/config.yml", { env: { ...env, ZIMATOOLS_FS_DENY: data + "/AppData/other" } }), "denied");
  });
});

describe("fs tools: reading", () => {
  it("file info and directory listing", () => {
    const { media, d } = setup();
    const info = fileInfo(media + "/Documents", d);
    assert.equal(info.isDir, true);
    assert.equal(info.entries, 2);
    const f = fileInfo(media + "/Documents/notes.txt", d);
    assert.equal(f.type, "file");
    assert.equal(f.size, 28);
    const ls = listDirectory(media + "/Documents", {}, d);
    assert.deepEqual(ls.entries.map((e) => [e.type, e.name]), [["directory", "Pro"], ["file", "notes.txt"]]);
    refused(() => listDirectory(media + "/Documents/notes.txt", {}, d), "not_a_directory");
    refused(() => fileInfo(media + "/nope", d), "not_found");
  });

  it("read caps, offset and binary detection", () => {
    const { media, d } = setup();
    const part = readFileSafe(media + "/Documents/notes.txt", { maxBytes: 5 }, d);
    assert.equal(part.content, "hello");
    assert.equal(part.truncated, true);
    const next = readFileSafe(media + "/Documents/notes.txt", { maxBytes: 100, offset: 6 }, d);
    assert.equal(next.content, "zimatools\nsecond line\n");
    assert.equal(next.truncated, false);
    const bin = readFileSafe(media + "/Documents/Pro/Facture-2025.pdf", {}, d);
    assert.equal(bin.binary, true);
    assert.equal(bin.content, null);
    assert.equal(readFileSafe(media + "/Documents/notes.txt", { maxBytes: 10 ** 9 }, d).bytes, 28);
  });

  it("search by name, by content, from a dir, without following links", () => {
    const { media, d } = setup();
    const byName = searchFiles("FACTURE", {}, d);
    assert.deepEqual(byName.hits.map((h) => h.path), [media + "/Documents/Pro/Facture-2025.pdf"]);
    assert.equal(searchFiles("second line", {}, d).hits.length, 0);
    const byContent = searchFiles("second line", { content: true, dir: media + "/Documents" }, d);
    assert.deepEqual(byContent.hits.map((h) => [h.path, h.match]), [[media + "/Documents/notes.txt", "content"]]);
    assert.equal(searchFiles("secret", {}, d).hits.every((h) => h.type === "symlink"), true);
    const capped = searchFiles("o", { maxResults: 1 }, d);
    assert.equal(capped.hits.length, 1);
    assert.equal(capped.stoppedBy, "results");
  });
});

describe("fs tools: writing is off by default and signed", () => {
  it("refuses every write while disabled, and audits the refusal", () => {
    const { media, d } = setup();
    assert.equal(loadFsSettings(d).writeEnabled, false);
    refused(() => writeFileSafe(media + "/Documents/new.txt", "x", {}, d), "write_disabled");
    refused(() => editFileSafe(media + "/Documents/notes.txt", { content: "x" }, {}, d), "write_disabled");
    refused(() => createDirectorySafe(media + "/Documents/new", {}, d), "write_disabled");
    assert.equal(fs.existsSync(media + "/Documents/new.txt"), false);
    assert.equal(fs.readFileSync(media + "/Documents/notes.txt", "utf8"), "hello zimatools\nsecond line\n");
    assert.equal(readFsAudit(10, d)[0].event, "refused");
  });

  it("a hand-made or tampered settings file keeps writing off", () => {
    const { media, env, d } = setup();
    const file = path.join(env.ZIMATOOLS_DATA_DIR!, "fs-tools", "settings.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ writeEnabled: true }));
    assert.equal(loadFsSettings(d).writeEnabled, false);
    assert.equal(loadFsSettings(d).tampered, true);
    saveFsSettings({ writeEnabled: true }, "admin (dashboard)", d);
    assert.equal(loadFsSettings(d).writeEnabled, true);
    // another admin password = another key: the saved setting no longer counts
    assert.equal(loadFsSettings({ env: { ...env, ZIMATOOLS_ADMIN_PASSWORD: "other" } }).writeEnabled, false);
    refused(() => writeFileSafe(media + "/x.txt", "x", {}, { env: { ...env, ZIMATOOLS_ADMIN_PASSWORD: "other" } }), "tampered");
  });

  it("ZIMATOOLS_FS_WRITE=off locks it off; no admin password = cannot enable", () => {
    const { env, d } = setup();
    saveFsSettings({ writeEnabled: true }, "admin (dashboard)", d);
    const locked: FsEnv = { env: { ...env, ZIMATOOLS_FS_WRITE: "off" } };
    assert.equal(loadFsSettings(locked).writeEnabled, false);
    assert.equal(loadFsSettings(locked).locked, true);
    assert.throws(() => saveFsSettings({ writeEnabled: true }, "admin", locked), /ZIMATOOLS_FS_WRITE/);
    assert.throws(() => saveFsSettings({ writeEnabled: true }, "admin", { env: { ...env, ZIMATOOLS_ADMIN_PASSWORD: "" } }), /ZIMATOOLS_ADMIN_PASSWORD/);
  });

  it("when enabled: write, edit, mkdir inside roots only, atomically, audited", () => {
    const { media, data, d } = setup();
    saveFsSettings({ writeEnabled: true }, "admin (dashboard)", d);
    const w = writeFileSafe(media + "/Documents/new.txt", "abc", {}, d);
    assert.deepEqual(w, { path: media + "/Documents/new.txt", bytes: 3, created: true });
    refused(() => writeFileSafe(media + "/Documents/deep/x.txt", "abc", {}, d), "no_parent");
    assert.equal(writeFileSafe(media + "/Documents/deep/x.txt", "abc", { createDirs: true }, d).created, true);
    fs.chmodSync(media + "/Documents/notes.txt", 0o640);
    const e = editFileSafe(media + "/Documents/notes.txt", { oldText: "second", newText: "2nd" }, {}, d);
    assert.equal(e.replacements, 1);
    assert.equal(fs.readFileSync(media + "/Documents/notes.txt", "utf8"), "hello zimatools\n2nd line\n");
    assert.equal(fs.statSync(media + "/Documents/notes.txt").mode & 0o777, 0o640);
    refused(() => editFileSafe(media + "/Documents/notes.txt", { oldText: "absent" }, {}, d), "no_match");
    writeFileSafe(media + "/Documents/twice.txt", "a a", {}, d);
    refused(() => editFileSafe(media + "/Documents/twice.txt", { oldText: "a", newText: "b" }, {}, d), "ambiguous");
    assert.equal(editFileSafe(media + "/Documents/twice.txt", { oldText: "a", newText: "b", replaceAll: true }, {}, d).replacements, 2);
    refused(() => editFileSafe(media + "/Documents/missing.txt", { content: "x" }, {}, d), "not_found");
    assert.deepEqual(createDirectorySafe(media + "/Documents/a/b", {}, d), { path: media + "/Documents/a/b", created: true });
    assert.equal(createDirectorySafe(media + "/Documents/a/b", {}, d).created, false);
    // still confined
    refused(() => writeFileSafe(media + "/escape/pwn.txt", "x", {}, d), "symlink_escape");
    refused(() => writeFileSafe(media + "/dangling.txt", "x", {}, d), "symlink_escape");
    refused(() => writeFileSafe(media + "/secret-link.txt", "x", {}, d), "symlink_escape");
    refused(() => writeFileSafe(data + "/AppData/zimatools-module/secrets.env", "x", {}, d), "denied");
    refused(() => writeFileSafe(media + "/../outside/x.txt", "x", {}, d), "outside_roots");
    assert.equal(fs.readFileSync(path.join(path.dirname(media), "outside", "secret.txt"), "utf8"), "nope");
    assert.equal(fs.readdirSync(media + "/Documents").some((n) => n.includes(".zt-tmp-")), false);
    const events = readFsAudit(100, d).map((a) => a.event);
    for (const ev of ["settings", "write", "edit", "mkdir", "refused"]) assert.ok(events.includes(ev as any), "audit has " + ev);
  });
});
