import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeContainerUsage,
  containerIdFromCgroup,
  cpuPercent,
  parseCpuinfo,
  parseDmidecode,
  parseMeminfo,
  parseNvidiaSmiCsv,
  parseProcPidStat,
  parseProcStatCpu,
  rankProcesses,
  readDmi,
  readDrmGpus,
  readHwmon,
} from "../src/lib/nas/hardware.js";

const FX = join(import.meta.dirname, "fixtures");

test("hwmon (ZimaCube): coretemp, NVMe, drivetemp; bogus 65261 °C limits dropped", async () => {
  const chips = await readHwmon(join(FX, "hwmon-zimacube"));
  assert.deepEqual([...new Set(chips.map((c) => c.name))].sort(), ["acpitz", "coretemp", "drivetemp", "nvme"]);
  const core = chips.find((c) => c.name === "coretemp")!;
  assert.equal(core.temps[0].label, "Package id 0");
  assert.equal(core.temps[0].celsius, 42);
  assert.equal(core.temps[0].critC, 105);
  const nvme = chips.find((c) => c.id === "hwmon2")!;
  assert.equal(nvme.temps.find((t) => t.label === "Sensor 2")!.celsius, 68.9);
  assert.equal(nvme.temps.find((t) => t.label === "Sensor 1")!.maxC, null); // 65261850 m°C = "no limit"
  assert.equal(chips.reduce((n, c) => n + c.fans.length, 0), 0); // the ZimaCube exposes no fan sensor
});

test("hwmon fans are read (RPM + PWM %) without writing", async () => {
  const root = mkdtempSync(join(tmpdir(), "zt-hwmon-"));
  const d = join(root, "hwmon0");
  mkdirSync(d);
  for (const [f, v] of Object.entries({ name: "nct6798", fan1_input: "1180", fan1_label: "CPU fan", pwm1: "128", fan2_input: "0", temp1_input: "38500" })) writeFileSync(join(d, f), v + "\n");
  const [chip] = await readHwmon(root);
  assert.deepEqual(chip.fans, [
    { label: "CPU fan", rpm: 1180, pwm: 128, pwmPercent: 50 },
    { label: "fan2", rpm: 0, pwm: null, pwmPercent: null },
  ]);
  assert.equal(chip.temps[0].celsius, 38.5);
});

test("DMI from sysfs (ZimaCube) — placeholders dropped, no serial", async () => {
  const dmi = await readDmi(join(FX, "dmi-zimacube"));
  assert.equal(dmi.boardVersion, "ZimaCube");
  assert.equal(dmi.biosVersion, "5.27");
  assert.equal(dmi.biosDate, "05/06/2024");
  assert.equal(dmi.productVersion, null); // "Default String"
  assert.ok(!JSON.stringify(dmi).toLowerCase().includes("serial"));
});

test("dmidecode (ZimaCube): N100, 1 × 32 GiB DDR4-3200", () => {
  const d = parseDmidecode(readFileSync(join(FX, "dmidecode-zimacube.txt"), "utf8"));
  assert.equal(d.processor?.version, "Intel(R) N100");
  assert.equal(d.processor?.cores, 4);
  assert.equal(d.processor?.maxSpeedMHz, 3400);
  assert.deepEqual(d.memory, [{ locator: "Controller0-ChannelA-DIMM0", sizeMiB: 32768, type: "DDR4", speedMTs: 3200, manufacturer: "Transcend Information" }]);
});

test("nvidia-smi CSV (RTX A2000) and [N/A] fields", () => {
  const [g] = parseNvidiaSmiCsv(readFileSync(join(FX, "nvidia-smi-a2000.csv"), "utf8"));
  assert.equal(g.name, "NVIDIA RTX A2000");
  assert.equal(g.temperatureC, 35);
  assert.equal(g.memoryTotalMiB, 6138);
  assert.equal(g.pstate, "P8");
  const [n] = parseNvidiaSmiCsv("0, Tesla P4, 550.1, 40, [N/A], 3, 100, 7680, [N/A], P0");
  assert.equal(n.fanPercent, null);
  assert.equal(n.powerW, null);
});

test("AMD GPU via amdgpu sysfs", async () => {
  const root = mkdtempSync(join(tmpdir(), "zt-drm-"));
  const dev = join(root, "card1", "device");
  mkdirSync(join(dev, "hwmon", "hwmon5"), { recursive: true });
  const files: Record<string, string> = {
    vendor: "0x1002", device: "0x73bf", gpu_busy_percent: "37", mem_info_vram_used: String(2048 * 1048576), mem_info_vram_total: String(16384 * 1048576),
    "hwmon/hwmon5/temp1_input": "61000", "hwmon/hwmon5/power1_average": "123000000", "hwmon/hwmon5/pwm1": "51",
  };
  for (const [f, v] of Object.entries(files)) writeFileSync(join(dev, f), v + "\n");
  mkdirSync(join(root, "card0", "device"), { recursive: true });
  writeFileSync(join(root, "card0", "device", "vendor"), "0x10de\n");
  const gpus = await readDrmGpus(root);
  const amd = gpus.find((g) => g.vendor === "amd")!;
  assert.equal(amd.utilizationPercent, 37);
  assert.equal(amd.memoryUsedMiB, 2048);
  assert.equal(amd.memoryTotalMiB, 16384);
  assert.equal(amd.temperatureC, 61);
  assert.equal(amd.powerW, 123);
  assert.equal(amd.fanPercent, 20);
  assert.equal(gpus.find((g) => g.vendor === "nvidia")?.source, "sysfs");
});

test("/proc parsers: stat, meminfo, cpuinfo (ZimaCube values)", () => {
  const a = parseProcStatCpu("cpu  1045399 5153 1940901 6415109 1539330 0 0 0 0 0\n")!;
  const b = parseProcStatCpu("cpu  1045499 5153 1941001 6415209 1539330 0 0 0 0 0\n")!;
  assert.equal(cpuPercent(a, b), 66.7);
  const m = parseMeminfo("MemTotal:       32701644 kB\nMemFree:          516036 kB\nMemAvailable:   26266340 kB\n");
  assert.equal(m.totalBytes, 32701644 * 1024);
  assert.equal(m.usedPercent, 19.7);
  assert.deepEqual(parseCpuinfo("processor\t: 0\nmodel name\t: Intel(R) N100\nprocessor\t: 1\n"), { model: "Intel(R) N100", logicalCpus: 2 });
});

test("/proc/<pid>/stat with spaces and parentheses in comm; ranking; cgroup → container", () => {
  const line = "4549 (python3 (worker)) S 1 4549 4549 0 -1 4194560 100 0 0 0 1200 300 0 0 20 0 8 0 900 2900000000 182309 18446744073709551615";
  const s = parseProcPidStat(line)!;
  assert.equal(s.comm, "python3 (worker)");
  assert.equal(s.ticks, 1500);
  assert.equal(s.rssPages, 182309);
  const before = new Map([[1, { pid: 1, comm: "a", state: "S", ticks: 100, rssPages: 10 }], [2, { pid: 2, comm: "b", state: "S", ticks: 0, rssPages: 999 }]]);
  const after = new Map([[1, { pid: 1, comm: "a", state: "R", ticks: 250, rssPages: 10 }], [2, { pid: 2, comm: "b", state: "S", ticks: 5, rssPages: 999 }]]);
  const byCpu = rankProcesses(before, after, 1000, 4096 * 10_000);
  assert.deepEqual(byCpu.map((p) => [p.pid, p.cpuPercent]), [[1, 150], [2, 5]]);
  assert.equal(rankProcesses(before, after, 1000, null, "memory")[0].pid, 2);
  const id = "a".repeat(64);
  assert.equal(containerIdFromCgroup(`0::/system.slice/docker-${id}.scope\n`), id);
  assert.equal(containerIdFromCgroup(`12:memory:/docker/${id}\n`), id);
  assert.equal(containerIdFromCgroup("0::/system.slice/sshd.service\n"), null);
});

test("docker stats → usage (same formula as docker stats)", () => {
  const u = computeContainerUsage("ollama", "ollama/ollama:0.32.14", {
    cpu_stats: { cpu_usage: { total_usage: 2_000_000_000 }, system_cpu_usage: 20_000_000_000, online_cpus: 4 },
    precpu_stats: { cpu_usage: { total_usage: 1_000_000_000 }, system_cpu_usage: 10_000_000_000 },
    memory_stats: { usage: 3_000_000_000, limit: 32_000_000_000, stats: { inactive_file: 1_000_000_000 } },
    pids_stats: { current: 42 },
    networks: { eth0: { rx_bytes: 10, tx_bytes: 20 }, eth1: { rx_bytes: 1, tx_bytes: 2 } },
    blkio_stats: { io_service_bytes_recursive: [{ op: "read", value: 5 }, { op: "write", value: 7 }] },
  });
  assert.equal(u.cpuPercent, 40);
  assert.equal(u.memoryBytes, 2_000_000_000);
  assert.equal(u.memPercent, 6.3);
  assert.equal(u.netRxBytes, 11);
  assert.equal(u.blockWriteBytes, 7);
});
