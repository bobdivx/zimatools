import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, it } from "node:test";
import { bindOauthAccessLookup } from "../src/oauth/accessLookup.js";
import { resetLoginLimiter } from "../src/lib/dashboardAuth.js";

const PASSWORD = "phrase-admin-fs-http";
const STATIC = "static-token-fs-http";
const OAUTH = "oauth-access-token-fs-agent";
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zima-fs-api-")));
fs.mkdirSync(path.join(base, "media"));
process.env.ZIMATOOLS_ADMIN_PASSWORD = PASSWORD;
process.env.ZIMATOOLS_MCP_TOKEN = STATIC;
delete process.env.ZIMAOS_SSH_HOST;
delete process.env.ZIMAOS_API_BASE;
delete process.env.ZIMATOOLS_FS_WRITE;
process.env.ZIMATOOLS_FS_ROOTS = path.join(base, "media") + ":" + path.join(base, "absent");
process.env.ZIMATOOLS_DATA_DIR = path.join(base, "data");

const { createHttpApp } = await import("../src/httpApi.js");
const app = createHttpApp();
const json = { "Content-Type": "application/json" };

async function adminCookie() {
  const res = await app.request("/api/session", { method: "POST", headers: json, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

describe("fs tools HTTP settings", () => {
  before(() => {
    resetLoginLimiter();
    bindOauthAccessLookup((t) => t === OAUTH);
  });

  it("anonymous: 401", async () => {
    assert.equal((await app.request("/api/fs/settings")).status, 401);
    assert.equal((await app.request("/api/fs/audit")).status, 401);
  });

  it("an MCP/API token can read but never enable writing (403)", async () => {
    for (const token of [STATIC, OAUTH]) {
      const auth = { authorization: "Bearer " + token };
      const get = await app.request("/api/fs/settings", { headers: auth });
      assert.equal(get.status, 200);
      const s = await get.json();
      assert.equal(s.writeEnabled, false);
      assert.equal(s.canEdit, false);
      assert.deepEqual(s.roots, [
        { path: path.join(base, "media"), exists: true },
        { path: path.join(base, "absent"), exists: false },
      ]);
      const put = await app.request("/api/fs/settings", { method: "PUT", headers: { ...json, ...auth }, body: JSON.stringify({ writeEnabled: true, confirm: true }) });
      assert.equal(put.status, 403);
      assert.equal((await put.json()).error, "admin_session_required");
    }
  });

  it("admin session: confirm required, then enabled, audited, then off", async () => {
    const cookie = await adminCookie();
    const noConfirm = await app.request("/api/fs/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ writeEnabled: true }) });
    assert.equal(noConfirm.status, 400);
    const bad = await app.request("/api/fs/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ writeEnabled: "yes" }) });
    assert.equal(bad.status, 400);
    const ok = await app.request("/api/fs/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ writeEnabled: true, confirm: true }) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).settings.writeEnabled, true);
    const s = await (await app.request("/api/fs/settings", { headers: { cookie } })).json();
    assert.equal(s.writeEnabled, true);
    assert.equal(s.canEdit, true);
    assert.equal(s.limits.maxWriteBytes, 5 * 1024 * 1024);
    const audit = await (await app.request("/api/fs/audit", { headers: { cookie } })).json();
    assert.equal(audit.entries[0].event, "settings");
    assert.equal(audit.entries[0].who, "admin (dashboard)");
    const off = await app.request("/api/fs/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ writeEnabled: false }) });
    assert.equal((await off.json()).settings.writeEnabled, false);
  });
});
