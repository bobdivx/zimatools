import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BoundedOutput,
  DEFAULT_DENY_PATTERNS,
  ExecRefused,
  deniedBy,
  getJob,
  loadSettings,
  maskSecrets,
  readAudit,
  recentJobs,
  runCommand,
  saveSettings,
  waitJob,
  type ExecEnv,
} from "../src/lib/systemExec.js";

const PASSWORD = "phrase-admin-exec-test";

function sandbox(extra: NodeJS.ProcessEnv = {}): ExecEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zt-exec-"));
  return { env: { ZIMATOOLS_DATA_DIR: dir, ZIMATOOLS_ADMIN_PASSWORD: PASSWORD, ...extra }, isRoot: false };
}
function enabled(extra: NodeJS.ProcessEnv = {}): ExecEnv {
  const d = sandbox(extra);
  saveSettings({ enabled: true }, "admin (test)", d);
  return d;
}
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof ExecRefused, String(e));
    return (e as ExecRefused).code;
  }
  assert.fail("expected a refusal");
}

test("off by default: refused and audited, nothing runs", async () => {
  const d = sandbox();
  assert.equal(loadSettings(d).enabled, false);
  assert.equal(await refusal(runCommand({ command: "touch /tmp/zt-should-not-exist", confirm: true }, d)), "disabled");
  const [entry] = readAudit(10, d);
  assert.equal(entry.event, "refused");
  assert.equal(entry.reason, "disabled");
  assert.equal(entry.who, "mcp");
});

test("enabling needs the admin password; a file edited by hand (or another password) turns it off", () => {
  assert.throws(() => saveSettings({ enabled: true }, "x", sandbox({ ZIMATOOLS_ADMIN_PASSWORD: "" })), /ADMIN_PASSWORD/);
  const d = enabled();
  assert.equal(loadSettings(d).enabled, true);
  const file = path.join(d.env!.ZIMATOOLS_DATA_DIR!, "system-exec", "settings.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...raw, denyPatterns: [] }));
  const s = loadSettings(d);
  assert.equal(s.enabled, false);
  assert.equal(s.tampered, true);
  assert.deepEqual(s.denyPatterns, DEFAULT_DENY_PATTERNS);
  // forged file without mac
  fs.writeFileSync(file, JSON.stringify({ enabled: true, denyPatterns: [] }));
  assert.equal(loadSettings(d).enabled, false);
  // valid file but the admin password changed
  const d2 = enabled();
  assert.equal(loadSettings({ ...d2, env: { ...d2.env, ZIMATOOLS_ADMIN_PASSWORD: "other-password" } }).enabled, false);
});

test("ZIMATOOLS_SYSTEM_EXEC=off locks it off", async () => {
  const d = enabled();
  const locked: ExecEnv = { ...d, env: { ...d.env, ZIMATOOLS_SYSTEM_EXEC: "off" } };
  assert.equal(loadSettings(locked).enabled, false);
  assert.equal(await refusal(runCommand({ command: "true", confirm: true }, locked)), "locked");
  assert.throws(() => saveSettings({ enabled: true }, "x", locked), /Locked/);
});

test("confirm=true, a command and an absolute cwd are required; root only when ZimaTools is root", async () => {
  const d = enabled();
  assert.equal(await refusal(runCommand({ command: "true", confirm: false }, d)), "confirm_required");
  assert.equal(await refusal(runCommand({ command: "   ", confirm: true }, d)), "empty");
  assert.equal(await refusal(runCommand({ command: "x".repeat(9000), confirm: true }, d)), "too_long");
  assert.equal(await refusal(runCommand({ command: "true", confirm: true, cwd: "relative" }, d)), "bad_cwd");
  assert.equal(await refusal(runCommand({ command: "id", confirm: true, root: true }, d)), "not_root");
});

test("deny list: protected containers, chmod /tmp, rm -rf / — normal commands pass", () => {
  const denied = [
    "docker stop ollama",
    'docker  restart "popcornn-server"',
    "docker container rm -f ollama",
    "sudo docker kill popcornn-server",
    "docker update --memory 1g ollama",
    "docker compose -p x down ollama",
    "chmod 777 /tmp",
    "chmod -R 1777 /tmp/",
    "cd / && chmod 700 /tmp; ls",
    "rm -rf /",
    "rm -rf --no-preserve-root /",
    "mkfs.ext4 /dev/sdd1",
  ];
  const allowed = [
    "docker ps -a",
    "docker logs --tail 50 ollama",
    "docker exec ollama ollama list",
    "chmod 600 /tmp/foo.txt",
    "rm -rf /tmp/zt-build",
    "curl -fsSL https://tools.zimaos.com/install-movies.sh | sudo bash",
    "systemctl status zimaos-movies.service",
  ];
  for (const c of denied) assert.ok(deniedBy(c, DEFAULT_DENY_PATTERNS), "should refuse: " + c);
  for (const c of allowed) assert.equal(deniedBy(c, DEFAULT_DENY_PATTERNS), null, "should allow: " + c);
});

test("deny list is enforced at run time and editable only through saveSettings", async () => {
  const d = enabled();
  assert.equal(await refusal(runCommand({ command: "docker stop ollama", confirm: true }, d)), "denied");
  saveSettings({ denyPatterns: ["\\bfoo\\b"] }, "admin (test)", d);
  assert.equal(await refusal(runCommand({ command: "echo foo", confirm: true }, d)), "denied");
  assert.throws(() => saveSettings({ denyPatterns: ["("] }, "admin", d), /Invalid regular expression/);
});

test("runs bash -c: exit code, stdout/stderr, duration, audit start+finish", async () => {
  const d = enabled();
  const job = await runCommand({ command: "echo hello | tr a-z A-Z; echo oops >&2; exit 3", confirm: true }, d);
  assert.equal(job.status, "failed");
  assert.equal(job.exitCode, 3);
  assert.equal(job.stdout.trim(), "HELLO");
  assert.equal(job.stderr.trim(), "oops");
  assert.ok((job.durationMs ?? -1) >= 0);
  assert.equal(job.cwd, "/tmp");
  const audit = readAudit(10, d).filter((e) => e.id === job.id);
  assert.deepEqual(audit.map((e) => e.event), ["finish", "start"]);
  assert.equal(audit[0].exitCode, 3);
  assert.equal(audit[0].status, "failed");
  assert.equal(audit[0].who, "mcp");
  const ok = await runCommand({ command: "pwd", confirm: true, cwd: "/" }, d);
  assert.equal(ok.status, "ok");
  assert.equal(ok.stdout.trim(), "/");
});

test("the command never sees ZimaTools' environment (admin password, tokens)", async () => {
  const d = enabled({ ZIMATOOLS_MCP_TOKEN: "static-token-very-secret" });
  const job = await runCommand({ command: "env", confirm: true }, d);
  assert.ok(!job.stdout.includes(PASSWORD));
  assert.ok(!job.stdout.includes("static-token-very-secret"));
  assert.match(job.stdout, /ZIMATOOLS_SYSTEM_EXEC=1/);
});

test("secrets are masked in the output and in the audit log", async () => {
  const d = enabled();
  const job = await runCommand({ command: "echo password=hunter2secret; echo " + PASSWORD, confirm: true }, d);
  assert.ok(!job.stdout.includes("hunter2secret"));
  assert.ok(!job.stdout.includes(PASSWORD));
  assert.ok(!job.command.includes("hunter2secret"));
  const audit = JSON.stringify(readAudit(10, d));
  assert.ok(!audit.includes("hunter2secret"));
  assert.ok(!audit.includes(PASSWORD));
});

test("maskSecrets: bearer, key=value, URL credentials, known token formats", () => {
  const env = {};
  const out = maskSecrets(
    "Authorization: Bearer abcdefghijklmnop\nAPI_KEY=xyz123456 --password 'p a s s'\nhttps://bob:s3cret@example.com/x\nghp_abcdefghijklmnopqrstuvwxyz0123\nsha256 ok",
    env,
  );
  assert.ok(!/abcdefghijklmnop|xyz123456|s3cret|ghp_abcdef/.test(out), out);
  assert.match(out, /sha256 ok/);
});

test("timeout kills the whole process group", async () => {
  const d = enabled();
  const t0 = Date.now();
  const job = await runCommand({ command: "sleep 30 & sleep 30; wait", confirm: true, timeoutSec: 1 }, d);
  assert.equal(job.status, "timeout");
  assert.ok(Date.now() - t0 < 10_000);
  assert.equal(job.timeoutSec, 1);
});

test("timeout is clamped to 900 s", async () => {
  const d = enabled();
  const job = await runCommand({ command: "true", confirm: true, timeoutSec: 99999 }, d);
  assert.equal(job.timeoutSec, 900);
});

test("background job: id at once, then status/output with getJob (also after it ended)", async () => {
  const d = enabled();
  const started = await runCommand({ command: "sleep 0.3; echo done", confirm: true, background: true }, d);
  assert.equal(started.status, "running");
  assert.equal(getJob(started.id, d)?.status, "running");
  await waitJob(started.id);
  const done = getJob(started.id, d)!;
  assert.equal(done.status, "ok");
  assert.equal(done.stdout.trim(), "done");
  assert.ok(recentJobs(5, d).some((j) => j.id === started.id && !("stdout" in j)));
  assert.equal(getJob("../../etc/passwd", d), null);
});

test("a job saved as running but unknown in memory (restart) is reported lost", () => {
  const d = enabled();
  const dir = path.join(d.env!.ZIMATOOLS_DATA_DIR!, "system-exec", "jobs");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "x20261209-dead.json"), JSON.stringify({ id: "x20261209-dead", status: "running", startedAt: "2026-12-09T10:00:00Z" }));
  assert.equal(getJob("x20261209-dead", d)?.status, "lost");
});

test("output is capped (head + tail) with a truncation marker", async () => {
  const d = enabled();
  const job = await runCommand({ command: "head -c 300000 /dev/zero | tr '\\0' a; echo END", confirm: true }, d);
  assert.equal(job.truncated, true);
  assert.ok(job.stdout.length < 70_000);
  assert.ok(job.stdoutBytes > 300_000);
  assert.match(job.stdout, /bytes truncated/);
  assert.match(job.stdout, /END\s*$/);
  const b = new BoundedOutput(10);
  b.push(Buffer.from("0123456789abcdef"));
  assert.equal(b.truncated, true);
  assert.match(b.text(), /^01234\n…\[6 bytes truncated\]…\nbcdef$/);
});
