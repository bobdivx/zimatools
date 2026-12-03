import { test } from "node:test";
import assert from "node:assert/strict";
import { extractZimaosToken, setZimaosFetcher, zimaosTokenValid } from "../src/lib/zimaosAuth.js";
import { demuxDockerLogs } from "../src/lib/dockerSock.js";

test("extractZimaosToken : brut (CasaOS) ou Bearer", () => {
  assert.equal(extractZimaosToken("abc.def.ghi"), "abc.def.ghi");
  assert.equal(extractZimaosToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(extractZimaosToken("Basic a b"), null);
  assert.equal(extractZimaosToken(undefined), null);
});

test("zimaosTokenValid : accepte success=200, refuse 401, met en cache", async () => {
  let calls = 0;
  setZimaosFetcher(async (_url, init) => {
    calls++;
    const good = init.headers.Authorization === "good-token-123";
    return { ok: good, status: good ? 200 : 401, json: async () => ({ success: good ? 200 : 401 }) };
  });
  assert.equal(await zimaosTokenValid("good-token-123"), true);
  assert.equal(await zimaosTokenValid("good-token-123"), true);
  assert.equal(calls, 1);
  assert.equal(await zimaosTokenValid("bad-token-456"), false);
  assert.equal(await zimaosTokenValid("short"), false);
  setZimaosFetcher(null);
});

test("zimaosTokenValid : ZimaOS injoignable => refus", async () => {
  setZimaosFetcher(async () => {
    throw new Error("ECONNREFUSED");
  });
  assert.equal(await zimaosTokenValid("whatever-token-789"), false);
  setZimaosFetcher(null);
});

test("demuxDockerLogs : trames stdout/stderr et flux TTY brut", () => {
  const frame = (k: number, t: string) => {
    const b = Buffer.from(t);
    const h = Buffer.alloc(8);
    h[0] = k;
    h.writeUInt32BE(b.length, 4);
    return Buffer.concat([h, b]);
  };
  assert.equal(demuxDockerLogs(Buffer.concat([frame(1, "a\n"), frame(2, "b\n")])), "a\nb\n");
  assert.equal(demuxDockerLogs(Buffer.from("plain tty output\n")), "plain tty output\n");
});
