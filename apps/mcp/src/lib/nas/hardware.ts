// Hardware inventory, sensors and resource hogs — read-only (sysfs, /proc, dmidecode, nvidia-smi,
// Docker stats API). Fans are reported, never controlled.
import { readdir, readFile, readlink, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { hostExec, mapLimit, type Exec } from "./exec.js";
import { dockerSockAvailable, dockerSockJson } from "../dockerSock.js";

export interface FsDeps {
  readText?: (path: string) => Promise<string>;
  list?: (path: string) => Promise<string[]>;
  resolveLink?: (path: string) => Promise<string | null>;
}

const fsRead = (p: string) => readFile(p, "utf8");
const fsList = (p: string) => readdir(p);
const fsLink = async (p: string) => {
  try {
    return await realpath(p);
  } catch {
    try {
      return await readlink(p);
    } catch {
      return null;
    }
  }
};

async function tryRead(deps: FsDeps, path: string): Promise<string | null> {
  try {
    return (await (deps.readText ?? fsRead)(path)).trim();
  } catch {
    return null;
  }
}

const num = (v: unknown): number | null => {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s || /^\[?N\/A\]?$/i.test(s) || /not supported/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

// ───────────────────────── sensors (hwmon) ─────────────────────────

export interface TempSensor {
  label: string;
  celsius: number;
  maxC: number | null;
  critC: number | null;
}

export interface FanSensor {
  label: string;
  rpm: number | null;
  /** PWM duty 0-255 as read from sysfs (read-only) */
  pwm: number | null;
  pwmPercent: number | null;
}

export interface HwmonChip {
  id: string;
  name: string;
  /** block device / PCI device the chip belongs to, when sysfs tells us */
  device: string | null;
  temps: TempSensor[];
  fans: FanSensor[];
}

/** millidegrees → °C ; values outside a plausible range (sysfs uses 65261850 for "no limit") → null */
function milliC(v: string | null): number | null {
  const n = num(v);
  if (n == null) return null;
  const c = Math.round(n / 100) / 10;
  return c > -50 && c < 200 ? c : null;
}

export async function readHwmon(root = "/sys/class/hwmon", deps: FsDeps = {}): Promise<HwmonChip[]> {
  let entries: string[] = [];
  try {
    entries = await (deps.list ?? fsList)(root);
  } catch {
    return [];
  }
  const chips: HwmonChip[] = [];
  for (const id of entries.filter((e) => /^hwmon\d+$/.test(e)).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))) {
    const dir = join(root, id);
    let files: string[] = [];
    try {
      files = await (deps.list ?? fsList)(dir);
    } catch {
      continue;
    }
    const name = (await tryRead(deps, join(dir, "name"))) || id;
    const temps: TempSensor[] = [];
    for (const f of files.filter((f) => /^temp\d+_input$/.test(f)).sort(natural)) {
      const n = f.match(/^temp(\d+)_/)![1];
      const c = milliC(await tryRead(deps, join(dir, f)));
      if (c == null) continue;
      temps.push({
        label: (await tryRead(deps, join(dir, `temp${n}_label`))) || (n === "1" ? name : `temp${n}`),
        celsius: c,
        maxC: milliC(await tryRead(deps, join(dir, `temp${n}_max`))),
        critC: milliC(await tryRead(deps, join(dir, `temp${n}_crit`))),
      });
    }
    const fans: FanSensor[] = [];
    for (const f of files.filter((f) => /^fan\d+_input$/.test(f)).sort(natural)) {
      const n = f.match(/^fan(\d+)_/)![1];
      const pwm = files.includes(`pwm${n}`) ? num(await tryRead(deps, join(dir, `pwm${n}`))) : null;
      fans.push({
        label: (await tryRead(deps, join(dir, `fan${n}_label`))) || `fan${n}`,
        rpm: num(await tryRead(deps, join(dir, f))),
        pwm,
        pwmPercent: pwm != null ? Math.round((pwm / 255) * 100) : null,
      });
    }
    if (!temps.length && !fans.length) continue;
    chips.push({ id, name, device: await chipDevice(dir, deps), temps, fans });
  }
  return chips;
}

function natural(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true });
}

async function chipDevice(dir: string, deps: FsDeps): Promise<string | null> {
  const resolve = deps.resolveLink ?? fsLink;
  // drivetemp: hwmonX/device/block/sdX ; nvme: hwmonX/device → .../nvme/nvme0
  try {
    const blocks = await (deps.list ?? fsList)(join(dir, "device", "block"));
    if (blocks.length) return blocks[0];
  } catch {
    /* not a SCSI disk */
  }
  const target = await resolve(join(dir, "device"));
  if (!target) return null;
  const b = basename(target);
  return /^(nvme\d+|card\d+|\d{4}:[0-9a-f]{2}:[0-9a-f]{2}\.\d)$/.test(b) ? b : null;
}

// ───────────────────────── system / board / BIOS ─────────────────────────

export interface DmiInfo {
  systemVendor: string | null;
  productName: string | null;
  productVersion: string | null;
  boardVendor: string | null;
  boardName: string | null;
  boardVersion: string | null;
  biosVendor: string | null;
  biosVersion: string | null;
  biosDate: string | null;
}

const DMI_FIELDS: Array<[keyof DmiInfo, string]> = [
  ["systemVendor", "sys_vendor"],
  ["productName", "product_name"],
  ["productVersion", "product_version"],
  ["boardVendor", "board_vendor"],
  ["boardName", "board_name"],
  ["boardVersion", "board_version"],
  ["biosVendor", "bios_vendor"],
  ["biosVersion", "bios_version"],
  ["biosDate", "bios_date"],
];

/** /sys/class/dmi/id (serial numbers and UUIDs are deliberately not read). */
export async function readDmi(root = "/sys/class/dmi/id", deps: FsDeps = {}): Promise<DmiInfo> {
  const out = {} as DmiInfo;
  for (const [k, f] of DMI_FIELDS) {
    const v = await tryRead(deps, join(root, f));
    out[k] = v && !/^(default string|to be filled by o\.e\.m\.|not specified|none)$/i.test(v) ? v : null;
  }
  return out;
}

export interface MemoryModule {
  locator: string | null;
  sizeMiB: number | null;
  type: string | null;
  speedMTs: number | null;
  manufacturer: string | null;
}

export interface DmidecodeInfo {
  processor: { version: string | null; maxSpeedMHz: number | null; cores: number | null; threads: number | null } | null;
  memory: MemoryModule[];
  maxMemory: string | null;
}

/** `dmidecode -t processor -t memory` (lines with serials/UUID/asset tags are ignored). */
export function parseDmidecode(text: string): DmidecodeInfo {
  const blocks = (text || "").split(/\n(?=Handle 0x)/);
  let processor: DmidecodeInfo["processor"] = null;
  const memory: MemoryModule[] = [];
  let maxMemory: string | null = null;
  for (const b of blocks) {
    const get = (k: string) => {
      const m = new RegExp(`^\\s*${k}:\\s*(.+)$`, "m").exec(b);
      const v = m?.[1].trim() ?? null;
      return v && !/^(unknown|not specified|no module installed|none|<OUT OF SPEC>)$/i.test(v) ? v : null;
    };
    if (/^Processor Information/m.test(b) && !processor) {
      processor = {
        version: get("Version"),
        maxSpeedMHz: num(get("Max Speed")?.replace(/\s*MHz$/i, "")),
        cores: num(get("Core Count")),
        threads: num(get("Thread Count")),
      };
    } else if (/^Physical Memory Array/m.test(b)) {
      maxMemory = get("Maximum Capacity");
    } else if (/^Memory Device$/m.test(b)) {
      const size = get("Size");
      if (!size) continue;
      const m = /^(\d+)\s*(MB|GB|TB|MiB|GiB|TiB)/i.exec(size);
      const mult = m ? ({ MB: 1, GB: 1024, TB: 1024 * 1024 } as Record<string, number>)[m[2].toUpperCase().replace("I", "")] : 0;
      memory.push({
        locator: get("Locator"),
        sizeMiB: m ? Number(m[1]) * mult : null,
        type: get("Type"),
        speedMTs: num((get("Configured Memory Speed") || get("Speed"))?.replace(/\s*(MT\/s|MHz)$/i, "")),
        manufacturer: get("Manufacturer"),
      });
    }
  }
  return { processor, memory, maxMemory };
}

// ───────────────────────── CPU / memory ─────────────────────────

export interface CpuTimes {
  total: number;
  idle: number;
}

export function parseProcStatCpu(text: string): CpuTimes | null {
  const line = (text || "").split("\n").find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  const v = line.trim().split(/\s+/).slice(1).map(Number);
  const idle = (v[3] || 0) + (v[4] || 0); // idle + iowait
  const total = v.slice(0, 8).reduce((a, b) => a + (b || 0), 0); // without guest (already in user)
  return { total, idle };
}

export function cpuPercent(a: CpuTimes, b: CpuTimes): number | null {
  const dt = b.total - a.total;
  if (dt <= 0) return null;
  return Math.round(((dt - (b.idle - a.idle)) / dt) * 1000) / 10;
}

export function parseMeminfo(text: string): { totalBytes: number | null; availableBytes: number | null; usedPercent: number | null; swapTotalBytes: number | null; swapFreeBytes: number | null } {
  const kb = (k: string) => {
    const m = new RegExp(`^${k}:\\s+(\\d+)\\s*kB`, "m").exec(text || "");
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = kb("MemTotal");
  const avail = kb("MemAvailable");
  return {
    totalBytes: total,
    availableBytes: avail,
    usedPercent: total && avail != null ? Math.round(((total - avail) / total) * 1000) / 10 : null,
    swapTotalBytes: kb("SwapTotal"),
    swapFreeBytes: kb("SwapFree"),
  };
}

export function parseCpuinfo(text: string): { model: string | null; logicalCpus: number } {
  const model = /^model name\s*:\s*(.+)$/m.exec(text || "")?.[1].trim() ?? null;
  const logicalCpus = ((text || "").match(/^processor\s*:/gm) || []).length;
  return { model, logicalCpus };
}

// ───────────────────────── GPUs ─────────────────────────

export interface GpuInfo {
  vendor: "nvidia" | "amd" | "intel" | "other";
  index: number;
  name: string;
  driver: string | null;
  temperatureC: number | null;
  fanPercent: number | null;
  utilizationPercent: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  powerW: number | null;
  pstate?: string | null;
  source: "nvidia-smi" | "sysfs";
}

export const NVIDIA_QUERY = "index,name,driver_version,temperature.gpu,fan.speed,utilization.gpu,memory.used,memory.total,power.draw,pstate";

export function parseNvidiaSmiCsv(text: string): GpuInfo[] {
  return (text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^(NVIDIA-SMI|Failed|No devices)/i.test(l))
    .map((l) => l.split(",").map((c) => c.trim()))
    .filter((c) => c.length >= 9)
    .map((c) => ({
      vendor: "nvidia" as const,
      index: num(c[0]) ?? 0,
      name: c[1],
      driver: c[2] || null,
      temperatureC: num(c[3]),
      fanPercent: num(c[4]),
      utilizationPercent: num(c[5]),
      memoryUsedMiB: num(c[6]),
      memoryTotalMiB: num(c[7]),
      powerW: num(c[8]),
      pstate: c[9] || null,
      source: "nvidia-smi" as const,
    }));
}

const VENDORS: Record<string, GpuInfo["vendor"]> = { "0x10de": "nvidia", "0x1002": "amd", "0x8086": "intel" };

/** DRM cards from sysfs. AMD (amdgpu) exposes load/VRAM/temperature/power here; NVIDIA and Intel are listed only. */
export async function readDrmGpus(root = "/sys/class/drm", deps: FsDeps = {}): Promise<GpuInfo[]> {
  let cards: string[] = [];
  try {
    cards = (await (deps.list ?? fsList)(root)).filter((c) => /^card\d+$/.test(c)).sort(natural);
  } catch {
    return [];
  }
  const out: GpuInfo[] = [];
  for (const card of cards) {
    const dev = join(root, card, "device");
    const vendorId = await tryRead(deps, join(dev, "vendor"));
    if (!vendorId) continue;
    const vendor = VENDORS[vendorId.toLowerCase()] ?? "other";
    const deviceId = await tryRead(deps, join(dev, "device"));
    const g: GpuInfo = {
      vendor,
      index: Number(card.slice(4)),
      name: `${vendor === "other" ? vendorId : vendor.toUpperCase()} GPU ${deviceId ?? ""}`.trim(),
      driver: null,
      temperatureC: null,
      fanPercent: null,
      utilizationPercent: null,
      memoryUsedMiB: null,
      memoryTotalMiB: null,
      powerW: null,
      source: "sysfs",
    };
    const drv = await (deps.resolveLink ?? fsLink)(join(dev, "driver"));
    if (drv) g.driver = basename(drv);
    if (vendor === "amd") {
      const busy = num(await tryRead(deps, join(dev, "gpu_busy_percent")));
      const used = num(await tryRead(deps, join(dev, "mem_info_vram_used")));
      const total = num(await tryRead(deps, join(dev, "mem_info_vram_total")));
      g.utilizationPercent = busy;
      g.memoryUsedMiB = used != null ? Math.round(used / 1048576) : null;
      g.memoryTotalMiB = total != null ? Math.round(total / 1048576) : null;
      const product = await tryRead(deps, join(dev, "product_name"));
      if (product) g.name = product;
      try {
        const hw = (await (deps.list ?? fsList)(join(dev, "hwmon"))).find((h) => /^hwmon\d+$/.test(h));
        if (hw) {
          g.temperatureC = milliC(await tryRead(deps, join(dev, "hwmon", hw, "temp1_input")));
          const p = num((await tryRead(deps, join(dev, "hwmon", hw, "power1_average"))) ?? (await tryRead(deps, join(dev, "hwmon", hw, "power1_input"))));
          g.powerW = p != null ? Math.round(p / 1e4) / 100 : null;
          const pwm = num(await tryRead(deps, join(dev, "hwmon", hw, "pwm1")));
          g.fanPercent = pwm != null ? Math.round((pwm / 255) * 100) : null;
        }
      } catch {
        /* no hwmon */
      }
    }
    out.push(g);
  }
  return out;
}

export async function readGpus(deps: FsDeps & { exec?: Exec } = {}): Promise<{ gpus: GpuInfo[]; errors: string[] }> {
  const exec = deps.exec ?? hostExec;
  const errors: string[] = [];
  const drm = await readDrmGpus("/sys/class/drm", deps);
  let nvidia: GpuInfo[] = [];
  if (drm.some((g) => g.vendor === "nvidia") || !drm.length) {
    const r = await exec("nvidia-smi", [`--query-gpu=${NVIDIA_QUERY}`, "--format=csv,noheader,nounits"], { timeoutMs: 8000 });
    if (r.code === 0) nvidia = parseNvidiaSmiCsv(r.stdout);
    else if (!r.missing) errors.push(`nvidia-smi: ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
    else if (drm.some((g) => g.vendor === "nvidia")) errors.push("nvidia-smi not found");
  }
  return { gpus: [...nvidia, ...drm.filter((g) => g.vendor !== "nvidia" || !nvidia.length)], errors };
}

// ───────────────────────── processes ─────────────────────────

export interface ProcSample {
  pid: number;
  comm: string;
  state: string;
  ticks: number;
  rssPages: number;
}

/** One line of /proc/<pid>/stat. `comm` may contain spaces and parentheses. */
export function parseProcPidStat(line: string): ProcSample | null {
  const open = line.indexOf("(");
  const close = line.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = Number(line.slice(0, open).trim());
  const comm = line.slice(open + 1, close);
  const f = line.slice(close + 2).trim().split(/\s+/);
  // f[0] = state (field 3) → utime = field 14 = f[11], stime = f[12], rss = field 24 = f[21]
  const utime = Number(f[11]);
  const stime = Number(f[12]);
  const rss = Number(f[21]);
  if (!Number.isFinite(pid) || !Number.isFinite(utime)) return null;
  return { pid, comm, state: f[0], ticks: utime + stime, rssPages: Number.isFinite(rss) ? rss : 0 };
}

export function containerIdFromCgroup(text: string): string | null {
  const m = /(?:docker[-/]|\/docker\/|containerd[-/]|cri-containerd-)([0-9a-f]{64})/.exec(text || "");
  return m ? m[1] : null;
}

export interface TopProcess {
  pid: number;
  name: string;
  user: string | null;
  cpuPercent: number;
  rssBytes: number;
  memPercent: number | null;
  container: string | null;
}

const CLK_TCK = 100;
const PAGE = 4096;

async function sampleProcs(deps: FsDeps): Promise<Map<number, ProcSample>> {
  const map = new Map<number, ProcSample>();
  let pids: string[] = [];
  try {
    pids = (await (deps.list ?? fsList)("/proc")).filter((p) => /^\d+$/.test(p));
  } catch {
    return map;
  }
  await mapLimit(pids, 64, async (p) => {
    const line = await tryRead(deps, `/proc/${p}/stat`);
    const s = line ? parseProcPidStat(line) : null;
    if (s) map.set(s.pid, s);
  });
  return map;
}

function passwdMap(text: string | null): Map<number, string> {
  const m = new Map<number, string>();
  for (const l of (text || "").split("\n")) {
    const c = l.split(":");
    if (c.length > 3) m.set(Number(c[2]), c[0]);
  }
  return m;
}

/** Ranks two /proc samples. Only the short process name is reported (never the command line, which can hold secrets). */
export function rankProcesses(
  a: Map<number, ProcSample>,
  b: Map<number, ProcSample>,
  intervalMs: number,
  memTotalBytes: number | null,
  sortBy: "cpu" | "memory" = "cpu",
  limit = 15,
): Array<Omit<TopProcess, "user" | "container">> {
  const rows: Array<Omit<TopProcess, "user" | "container">> = [];
  for (const [pid, s] of b) {
    const prev = a.get(pid);
    const dTicks = prev ? s.ticks - prev.ticks : 0;
    const cpu = intervalMs > 0 ? Math.round(((dTicks / CLK_TCK) / (intervalMs / 1000)) * 1000) / 10 : 0;
    const rssBytes = s.rssPages * PAGE;
    rows.push({ pid, name: s.comm, cpuPercent: Math.max(0, cpu), rssBytes, memPercent: memTotalBytes ? Math.round((rssBytes / memTotalBytes) * 1000) / 10 : null });
  }
  rows.sort((x, y) => (sortBy === "memory" ? y.rssBytes - x.rssBytes : y.cpuPercent - x.cpuPercent || y.rssBytes - x.rssBytes));
  return rows.slice(0, Math.max(1, Math.min(limit, 100)));
}

export async function topProcesses(
  opts: { sortBy?: "cpu" | "memory"; limit?: number; intervalMs?: number } = {},
  deps: FsDeps = {},
): Promise<{ intervalMs: number; logicalCpus: number; processes: TopProcess[] }> {
  const intervalMs = Math.max(200, Math.min(opts.intervalMs ?? 1000, 5000));
  const a = await sampleProcs(deps);
  await new Promise((r) => setTimeout(r, intervalMs));
  const b = await sampleProcs(deps);
  const mem = parseMeminfo((await tryRead(deps, "/proc/meminfo")) || "");
  const cpuinfo = parseCpuinfo((await tryRead(deps, "/proc/cpuinfo")) || "");
  const ranked = rankProcesses(a, b, intervalMs, mem.totalBytes, opts.sortBy ?? "cpu", opts.limit ?? 15);
  const users = passwdMap(await tryRead(deps, "/etc/passwd"));
  const names = await containerNames();
  const processes = await Promise.all(
    ranked.map(async (r) => {
      const status = await tryRead(deps, `/proc/${r.pid}/status`);
      const uid = Number(/^Uid:\s+(\d+)/m.exec(status || "")?.[1]);
      const cid = containerIdFromCgroup((await tryRead(deps, `/proc/${r.pid}/cgroup`)) || "");
      return { ...r, user: Number.isFinite(uid) ? users.get(uid) ?? String(uid) : null, container: cid ? names.get(cid) ?? cid.slice(0, 12) : null };
    }),
  );
  return { intervalMs, logicalCpus: cpuinfo.logicalCpus, processes };
}

async function containerNames(): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  try {
    if (!(await dockerSockAvailable())) return m;
    const list = await dockerSockJson<Array<{ Id: string; Names?: string[] }>>("GET", "/containers/json");
    for (const c of list || []) m.set(c.Id, (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, ""));
  } catch {
    /* docker unavailable */
  }
  return m;
}

// ───────────────────────── containers ─────────────────────────

export interface ContainerUsage {
  name: string;
  image: string;
  cpuPercent: number | null;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
  memPercent: number | null;
  pids: number | null;
  netRxBytes: number | null;
  netTxBytes: number | null;
  blockReadBytes: number | null;
  blockWriteBytes: number | null;
}

/** Docker `/containers/{id}/stats?stream=false` → usage (same formula as `docker stats`). */
export function computeContainerUsage(name: string, image: string, s: any): ContainerUsage {
  const cpuDelta = (s?.cpu_stats?.cpu_usage?.total_usage ?? 0) - (s?.precpu_stats?.cpu_usage?.total_usage ?? 0);
  const sysDelta = (s?.cpu_stats?.system_cpu_usage ?? 0) - (s?.precpu_stats?.system_cpu_usage ?? 0);
  const cpus = s?.cpu_stats?.online_cpus || s?.cpu_stats?.cpu_usage?.percpu_usage?.length || 1;
  const cpu = sysDelta > 0 && cpuDelta >= 0 ? Math.round((cpuDelta / sysDelta) * cpus * 1000) / 10 : null;
  const usage = s?.memory_stats?.usage;
  const cache = s?.memory_stats?.stats?.inactive_file ?? s?.memory_stats?.stats?.total_inactive_file ?? s?.memory_stats?.stats?.cache ?? 0;
  const mem = typeof usage === "number" ? Math.max(0, usage - cache) : null;
  const limit = typeof s?.memory_stats?.limit === "number" ? s.memory_stats.limit : null;
  let rx = 0;
  let tx = 0;
  let hasNet = false;
  for (const n of Object.values<any>(s?.networks || {})) {
    hasNet = true;
    rx += n?.rx_bytes ?? 0;
    tx += n?.tx_bytes ?? 0;
  }
  let br = 0;
  let bw = 0;
  let hasBlk = false;
  for (const e of s?.blkio_stats?.io_service_bytes_recursive || []) {
    hasBlk = true;
    if (/^read$/i.test(e.op)) br += e.value;
    if (/^write$/i.test(e.op)) bw += e.value;
  }
  return {
    name,
    image,
    cpuPercent: cpu,
    memoryBytes: mem,
    memoryLimitBytes: limit,
    memPercent: mem != null && limit ? Math.round((mem / limit) * 1000) / 10 : null,
    pids: s?.pids_stats?.current ?? null,
    netRxBytes: hasNet ? rx : null,
    netTxBytes: hasNet ? tx : null,
    blockReadBytes: hasBlk ? br : null,
    blockWriteBytes: hasBlk ? bw : null,
  };
}

export async function topContainers(opts: { sortBy?: "cpu" | "memory"; limit?: number } = {}): Promise<{ containers: ContainerUsage[]; error?: string }> {
  if (!(await dockerSockAvailable())) return { containers: [], error: "docker.sock unavailable" };
  const list = await dockerSockJson<Array<{ Id: string; Names?: string[]; Image?: string }>>("GET", "/containers/json");
  const rows = await mapLimit(list || [], 8, async (c) => {
    const name = (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, "");
    try {
      const s = await dockerSockJson<any>("GET", `/containers/${c.Id}/stats?stream=false`, { timeoutMs: 15_000 });
      return computeContainerUsage(name, c.Image || "", s);
    } catch {
      return null;
    }
  });
  const by = opts.sortBy ?? "cpu";
  const containers = rows
    .filter((r): r is ContainerUsage => Boolean(r))
    .sort((a, b) => (by === "memory" ? (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0) : (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0)));
  return { containers: containers.slice(0, Math.max(1, Math.min(opts.limit ?? 15, 200))) };
}

// ───────────────────────── summary ─────────────────────────

export interface HardwareInfo {
  at: string;
  hostname: string | null;
  os: string | null;
  kernel: string | null;
  uptimeSeconds: number | null;
  cpu: { model: string | null; logicalCpus: number; cores: number | null; maxSpeedMHz: number | null; usagePercent: number | null; load: number[] | null };
  memory: ReturnType<typeof parseMeminfo> & { modules: MemoryModule[]; maxCapacity: string | null };
  board: DmiInfo;
  gpus: GpuInfo[];
  errors: string[];
}

export async function hardwareInfo(deps: FsDeps & { exec?: Exec } = {}): Promise<HardwareInfo> {
  const exec = deps.exec ?? hostExec;
  const errors: string[] = [];
  const s1 = parseProcStatCpu((await tryRead(deps, "/proc/stat")) || "");
  const [cpuinfo, meminfo, loadavg, uptime, osRelease, hostname, kernel, board, gpus, dmi] = await Promise.all([
    tryRead(deps, "/proc/cpuinfo"),
    tryRead(deps, "/proc/meminfo"),
    tryRead(deps, "/proc/loadavg"),
    tryRead(deps, "/proc/uptime"),
    tryRead(deps, "/etc/os-release"),
    tryRead(deps, "/proc/sys/kernel/hostname"),
    tryRead(deps, "/proc/sys/kernel/osrelease"),
    readDmi("/sys/class/dmi/id", deps),
    readGpus(deps),
    exec("dmidecode", ["-t", "processor", "-t", "memory"], { timeoutMs: 8000 }),
  ]);
  await new Promise((r) => setTimeout(r, 250));
  const s2 = parseProcStatCpu((await tryRead(deps, "/proc/stat")) || "");
  const ci = parseCpuinfo(cpuinfo || "");
  let dmid: DmidecodeInfo = { processor: null, memory: [], maxMemory: null };
  if (dmi.code === 0) dmid = parseDmidecode(dmi.stdout);
  else if (dmi.missing) errors.push("dmidecode not found: RAM module details unavailable");
  else errors.push(`dmidecode: ${(dmi.stderr || "failed").trim().split("\n")[0]}`);
  errors.push(...gpus.errors);
  const os = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease || "")?.[1] ?? null;
  return {
    at: new Date().toISOString(),
    hostname,
    os,
    kernel,
    uptimeSeconds: num(uptime?.split(/\s+/)[0]),
    cpu: {
      model: ci.model ?? dmid.processor?.version ?? null,
      logicalCpus: ci.logicalCpus,
      cores: dmid.processor?.cores ?? null,
      maxSpeedMHz: dmid.processor?.maxSpeedMHz ?? null,
      usagePercent: s1 && s2 ? cpuPercent(s1, s2) : null,
      load: loadavg ? loadavg.split(/\s+/).slice(0, 3).map(Number) : null,
    },
    memory: { ...parseMeminfo(meminfo || ""), modules: dmid.memory, maxCapacity: dmid.maxMemory },
    board,
    gpus: gpus.gpus,
    errors,
  };
}
