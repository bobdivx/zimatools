import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, it } from "node:test";
import { bindOauthAccessLookup } from "../src/oauth/accessLookup.js";
import { resetLoginLimiter } from "../src/lib/dashboardAuth.js";

const PASSWORD = "phrase-admin-exec-http";
const STATIC = "static-token-exec-http";
const OAUTH = "oauth-access-token-of-an-agent";
process.env.ZIMATOOLS_ADMIN_PASSWORD = PASSWORD;
process.env.ZIMATOOLS_MCP_TOKEN = STATIC;
delete process.env.ZIMAOS_SSH_HOST;
delete process.env.ZIMAOS_API_BASE;
delete process.env.ZIMATOOLS_SYSTEM_EXEC;
process.env.ZIMATOOLS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zima-exec-api-"));

const { createHttpApp } = await import("../src/httpApi.js");
const app = createHttpApp();
const json = { "Content-Type": "application/json" };

async function adminCookie() {
  const res = await app.request("/api/session", { method: "POST", headers: json, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

describe("system.exec HTTP settings", () => {
  before(() => {
    resetLoginLimiter();
    bindOauthAccessLookup((t) => t === OAUTH);
  });

  it("anonymous: 401", async () => {
    assert.equal((await app.request("/api/system/exec/settings")).status, 401);
    assert.equal((await app.request("/api/system/exec/audit")).status, 401);
  });

  it("an MCP/API token can read but never enable (403)", async () => {
    for (const token of [STATIC, OAUTH]) {
      const auth = { authorization: "Bearer " + token };
      const get = await app.request("/api/system/exec/settings", { headers: auth });
      assert.equal(get.status, 200);
      const s = await get.json();
      assert.equal(s.enabled, false);
      assert.equal(s.canEdit, false);
      const put = await app.request("/api/system/exec/settings", {
        method: "PUT",
        headers: { ...json, ...auth },
        body: JSON.stringify({ enabled: true, confirm: true }),
      });
      assert.equal(put.status, 403);
      assert.equal((await put.json()).error, "admin_session_required");
    }
  });

  it("admin session: confirm required, then enabled; audit lists the change", async () => {
    const cookie = await adminCookie();
    const noConfirm = await app.request("/api/system/exec/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ enabled: true }) });
    assert.equal(noConfirm.status, 400);
    const ok = await app.request("/api/system/exec/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ enabled: true, confirm: true }) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).settings.enabled, true);
    const s = await (await app.request("/api/system/exec/settings", { headers: { cookie } })).json();
    assert.equal(s.enabled, true);
    assert.equal(s.canEdit, true);
    assert.equal(s.limits.maxTimeoutSec, 900);
    const audit = await (await app.request("/api/system/exec/audit", { headers: { cookie } })).json();
    assert.equal(audit.entries[0].event, "settings");
    assert.equal(audit.entries[0].who, "admin (dashboard)");
    const bad = await app.request("/api/system/exec/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ denyPatterns: ["("] }) });
    assert.equal(bad.status, 400);
    const off = await app.request("/api/system/exec/settings", { method: "PUT", headers: { ...json, cookie }, body: JSON.stringify({ enabled: false }) });
    assert.equal((await off.json()).settings.enabled, false);
  });

  it("jobs routes", async () => {
    const auth = { authorization: "Bearer " + STATIC };
    assert.equal((await app.request("/api/system/exec/jobs", { headers: auth })).status, 200);
    assert.equal((await app.request("/api/system/exec/jobs/x-unknown-id", { headers: auth })).status, 404);
  });
});
