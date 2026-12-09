import { test } from "node:test";
import assert from "node:assert/strict";
import { GpuArbiter, type GpuInfo } from "../src/lib/gpuArbiter.js";
import type { DetectedConsumer } from "../src/lib/nas/gpuConsumers.js";

const TOTAL = 6138; // RTX A2000

function rig(opts: { yieldTo?: string[]; headroomMiB?: number } = {}) {
  const state = { consumers: [] as DetectedConsumer[], used: 0 };
  const gpu = (): GpuInfo => ({
    index: 0,
    name: "NVIDIA RTX A2000",
    memoryTotalMiB: TOTAL,
    memoryUsedMiB: state.used,
    memoryFreeMiB: TOTAL - state.used,
    utilizationPercent: 10,
    temperatureC: 40,
  });
  const arbiter = new GpuArbiter({
    querySmi: async () => ({ gpus: [gpu()], stub: false }),
    detectConsumers: async () => state.consumers,
    watchMs: 0,
    headroomMiB: 768,
    ...opts,
  });
  /** Movies starts/stops transcoding (nvidia-smi sees it a moment later: force a fresh probe). */
  const movies = async (vramMiB: number | null) => {
    state.consumers =
      vramMiB == null
        ? []
        : [{ client: "movies", label: "Movies", kind: "systemd", source: "zimaos-movies.service", vramMiB, pids: [4242], processes: ["ffmpeg"] }];
    state.used = vramMiB ?? 0;
    await arbiter.refresh();
  };
  return { arbiter, movies, state };
}

test("priorities: Popcorn > Movies > Ollama > agents", () => {
  const { arbiter } = rig();
  const p = arbiter.queueList().priorities;
  assert.ok(p.popcorn > p.movies && p.movies > p.ollama && p.ollama > p.agents);
  assert.equal(p.movies, 75);
});

test("Movies detected: shown in status with its priority, no lease needed", async () => {
  const { arbiter, movies } = rig();
  await movies(420);
  const st = await arbiter.status();
  assert.equal(st.detected.length, 1);
  assert.equal(st.detected[0].client, "movies");
  assert.equal(st.detected[0].priority, 75);
  assert.equal(st.detected[0].reserved, false);
  assert.deepEqual(st.yieldTo, ["movies"]);
  assert.equal(st.leases.length, 0);
});

test("shared agent request keeps headroom for Movies, then is queued until room", async () => {
  const { arbiter, movies } = rig();
  await movies(420); // free = 6138-420 = 5718, headroom 768 -> 4950 usable
  const ok = await arbiter.acquire("agents", 60, { vramMiB: 4000 });
  assert.equal(ok.granted, true);
  await arbiter.release({ client: "agents" });
  const tooBig = await arbiter.acquire("agents", 60, { vramMiB: 5400 });
  assert.equal(tooBig.granted, false);
  assert.equal(tooBig.reason, "queued");
  await movies(null); // Movies stops: the queue moves on
  const q = arbiter.queueList();
  assert.equal(q.queue.length, 0);
  assert.equal(q.leases[0]?.client, "agents");
});

test("exclusive request from a lower priority waits while Movies transcodes", async () => {
  const { arbiter, movies } = rig();
  await movies(300);
  const r = await arbiter.acquire("ollama", 60, { exclusive: true });
  assert.equal(r.granted, false);
  assert.equal(r.reason, "queued");
  await movies(null);
  assert.equal(arbiter.queueList().leases[0]?.client, "ollama");
});

test("Popcorn is not delayed by Movies", async () => {
  const { arbiter, movies } = rig();
  await movies(300);
  const r = await arbiter.acquire("popcorn", 60);
  assert.equal(r.granted, true);
  assert.equal(r.lease?.exclusive, true);
});

test("an exclusive lower-priority lease is sent back to the queue when Movies appears", async () => {
  const { arbiter, movies } = rig();
  const events: string[] = [];
  arbiter.on("preempted", (p) => events.push(`${p.client}>${(p as any).from}`));
  const first = await arbiter.acquire("ollama", 600, { exclusive: true });
  assert.equal(first.granted, true);
  await movies(250);
  const q = arbiter.queueList();
  assert.equal(q.leases.length, 0);
  assert.deepEqual(q.queue.map((i) => i.client), ["ollama"]);
  assert.deepEqual(events, ["movies>ollama"]);
  await movies(null);
  assert.equal(arbiter.queueList().leases[0]?.client, "ollama");
});

test("shared leases are kept (only VRAM is reserved); an idle GPU changes nothing", async () => {
  const { arbiter, movies } = rig();
  await arbiter.acquire("ollama", 600, { vramMiB: 3000 });
  await movies(250);
  assert.equal(arbiter.queueList().leases[0]?.client, "ollama");
  const idle = rig();
  const r = await idle.arbiter.acquire("agents", 60, { vramMiB: 6000 });
  assert.equal(r.granted, true); // no consumer detected: previous behaviour
});

test("a client that holds its own lease is not counted twice; yieldTo can be emptied", async () => {
  const { arbiter, movies } = rig();
  await arbiter.acquire("movies", 600, { vramMiB: 1000 }); // a future hook
  await movies(300);
  assert.equal((await arbiter.status()).detected[0].reserved, true);
  assert.equal((await arbiter.acquire("agents", 60, { vramMiB: 4800 })).granted, true);
  const off = rig({ yieldTo: [] });
  await off.movies(300);
  assert.equal((await off.arbiter.acquire("agents", 60, { exclusive: true })).granted, true);
});

test("a custom Movies priority is respected", async () => {
  const { arbiter, movies } = rig();
  arbiter.setPriority("movies", 20); // below agents (25): agents no longer yield
  await movies(300);
  assert.equal((await arbiter.acquire("agents", 60, { exclusive: true })).granted, true);
});
