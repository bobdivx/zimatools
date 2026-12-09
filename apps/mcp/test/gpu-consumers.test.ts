import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyConsumer,
  detectGpuConsumers,
  parseComputeApps,
  systemdUnitFromCgroup,
} from "../src/lib/nas/gpuConsumers.js";

const MOVIES_CG = "0::/system.slice/zimaos-movies.service\n";
const MOVIES_FFMPEG_CG = "0::/system.slice/zimaos-movies.service/ffmpeg-1234\n";
const cid = (c: string) => c.repeat(64);
const POPCORN_CG = `0::/system.slice/docker-${cid("a")}.scope\n`;
const OLLAMA_CG = `12:devices:/docker/${cid("b")}\n`;

test("parseComputeApps reads nvidia-smi csv, ignores junk", () => {
  const apps = parseComputeApps("4242, /usr/bin/ffmpeg, 412\n  77, ollama, 2300\n\nnot a line\nabc, x, 1\n99, [Not Found], [N/A]\n");
  assert.deepEqual(apps, [
    { pid: 4242, processName: "/usr/bin/ffmpeg", usedMiB: 412 },
    { pid: 77, processName: "ollama", usedMiB: 2300 },
    { pid: 99, processName: "[Not Found]", usedMiB: null },
  ]);
});

test("systemdUnitFromCgroup returns the innermost service", () => {
  assert.equal(systemdUnitFromCgroup(MOVIES_CG), "zimaos-movies.service");
  assert.equal(systemdUnitFromCgroup(MOVIES_FFMPEG_CG), "zimaos-movies.service");
  assert.equal(systemdUnitFromCgroup("0::/user.slice/user-1000.slice/session-3.scope"), null);
});

test("classifyConsumer: Movies unit, containers, unknown", () => {
  assert.equal(classifyConsumer({ cgroup: MOVIES_FFMPEG_CG, processName: "ffmpeg" }).client, "movies");
  assert.equal(classifyConsumer({ cgroup: "0::/system.slice/icewhale_movies.service", processName: "x" }).client, "movies");
  assert.equal(classifyConsumer({ cgroup: POPCORN_CG, containerName: "popcornn-server", processName: "ffmpeg" }).client, "popcorn");
  assert.equal(classifyConsumer({ cgroup: OLLAMA_CG, containerName: "ollama", processName: "ollama" }).client, "ollama");
  assert.equal(classifyConsumer({ cgroup: "", containerName: "df-123", processName: "python" }).kind, "docker");
  const other = classifyConsumer({ cgroup: "0::/system.slice/foo.service", processName: "foo" });
  assert.deepEqual([other.client, other.kind], ["foo", "systemd"]);
  assert.deepEqual(classifyConsumer({ cgroup: "", processName: "blender" }).kind, "process");
});

test("detectGpuConsumers groups Movies ffmpeg processes with their VRAM and names containers", async () => {
  const cgroups: Record<string, string> = {
    "/proc/100/cgroup": MOVIES_FFMPEG_CG,
    "/proc/101/cgroup": MOVIES_FFMPEG_CG,
    "/proc/200/cgroup": POPCORN_CG,
    "/proc/300/cgroup": OLLAMA_CG,
  };
  const calls: string[][] = [];
  const found = await detectGpuConsumers({
    exec: async (_cmd, args) => {
      calls.push(args);
      return { code: 0, stdout: "100, ffmpeg, 300\n101, ffmpeg, 120\n200, ffmpeg, 900\n300, ollama, 2100\n999, ghost, 5\n", stderr: "" };
    },
    readText: async (p) => {
      if (p in cgroups) return cgroups[p];
      throw new Error("ENOENT");
    },
    containerNames: async () => new Map([[cid("a"), "popcornn-server"], [cid("b"), "ollama"]]),
  });
  assert.match(calls[0].join(" "), /--query-compute-apps=pid,process_name,used_memory/);
  const byClient = Object.fromEntries(found.map((c) => [c.client, c]));
  assert.equal(byClient.movies.vramMiB, 420);
  assert.deepEqual(byClient.movies.pids, [100, 101]);
  assert.equal(byClient.movies.source, "zimaos-movies.service");
  assert.equal(byClient.popcorn.vramMiB, 900);
  assert.equal(byClient.ollama.vramMiB, 2100);
  assert.equal(byClient.ghost.kind, "process");
  assert.equal(found[0].client, "ollama"); // sorted by VRAM
});

test("detectGpuConsumers never throws: no nvidia-smi, exec error, no process", async () => {
  assert.deepEqual(await detectGpuConsumers({ exec: async () => ({ code: 127, stdout: "", stderr: "", missing: true }) }), []);
  assert.deepEqual(await detectGpuConsumers({ exec: async () => { throw new Error("boom"); } }), []);
  assert.deepEqual(await detectGpuConsumers({ exec: async () => ({ code: 0, stdout: "\n", stderr: "" }) }), []);
});
