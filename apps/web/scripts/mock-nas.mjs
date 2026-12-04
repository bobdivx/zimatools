// Données factices disques / matériel / mises à jour / sauvegardes, calquées sur un ZimaCube réel (valeurs anonymisées).
const now = () => new Date().toISOString();
const TB = 1e12;

function hdd(device, model, size, raid, power, temp, hours, extra = {}) {
  const sleeping = power === "standby";
  return {
    device, model, kind: "hdd", transport: "sata", sizeBytes: size, raid, mountpoints: [], power,
    smart: sleeping
      ? { available: false, skipped: "standby", reason: "disk is in standby; not woken up", passed: null, temperatureC: null, powerOnHours: null, serial: null, reallocated: null, pending: null, nvmeWearPercent: null, nvmeSparePercent: null, exitFlags: [] }
      : { available: true, passed: true, temperatureC: temp, powerOnHours: hours, serial: "WD-•••••K3", reallocated: 0, pending: 0, nvmeWearPercent: null, nvmeSparePercent: null, exitFlags: [], ...extra },
  };
}
function nvme(device, model, size, raid, temp, hours, wear, mounts = []) {
  return { device, model, kind: "nvme", transport: "nvme", sizeBytes: size, raid, mountpoints: mounts, power: "unknown", smart: { available: true, passed: true, temperatureC: temp, powerOnHours: hours, serial: "S6•••••2A", reallocated: null, pending: null, nvmeWearPercent: wear, nvmeSparePercent: 100, exitFlags: [] } };
}

export function disksReport(scenario) {
  const busy = scenario === "busy";
  const disks = [
    hdd("/dev/sda", "WDC WD40EFPX-68C6CN0", 4 * TB, "md2", "standby"),
    hdd("/dev/sdb", "WDC WD40EFPX-68C6CN0", 4 * TB, "md2", "active/idle", 36, 9120),
    hdd("/dev/sdc", "WDC WD40EFPX-68C6CN0", 4 * TB, "md2", "active/idle", 37, 9118, busy ? { reallocated: 8 } : {}),
    hdd("/dev/sdd", "ST2000DM008-2UB102", 2 * TB, "md0", "active/idle", 41, 21870),
    hdd("/dev/sde", "ST2000DM008-2UB102", 2 * TB, "md0", "active/idle", 42, 21866),
    hdd("/dev/sdf", "ST2000DM008-2UB102", 2 * TB, "md0", "active/idle", 40, 21871),
    nvme("/dev/nvme0n1", "Samsung SSD 980 1TB", 1 * TB, null, 44, 12011, 3, ["/media/Docker"]),
    nvme("/dev/nvme1n1", "WD Blue SN580 1TB", 1 * TB, "md1", 47, 7020, 1),
    nvme("/dev/nvme2n1", "Lexar SSD NM620 512GB", 0.512 * TB, null, 51, 15102, 9, ["/"]),
    nvme("/dev/nvme3n1", "KINGSTON SNV2S500G", 0.5 * TB, null, 49, 8800, 4),
    nvme("/dev/nvme4n1", "WD Blue SN580 1TB", 1 * TB, "md1", 46, 7018, 1),
  ];
  const arrays = [
    { name: "md2", level: "raid5", active: true, state: busy ? "clean, checking" : "clean", degraded: false, members: [{ device: "sda", role: 0, faulty: false, spare: false }, { device: "sdb", role: 1, faulty: false, spare: false }, { device: "sdc", role: 3, faulty: false, spare: false }], expected: 3, working: 3, slots: "UUU", missing: 0, failed: [], progress: busy ? { action: "check", percent: 42.6, finishMinutes: 213.4, speedKBps: 151000 } : null, sizeBytes: 8 * TB },
    { name: "md1", level: "raid1", active: true, state: "clean", degraded: false, members: [{ device: "nvme1n1", role: 0, faulty: false, spare: false }, { device: "nvme4n1", role: 1, faulty: false, spare: false }], expected: 2, working: 2, slots: "UU", missing: 0, failed: [], progress: null, sizeBytes: 1 * TB },
    { name: "md0", level: "raid0", active: true, state: "clean", degraded: false, members: ["sdd", "sde", "sdf"].map((d, i) => ({ device: d, role: i, faulty: false, spare: false })), expected: null, working: null, slots: null, missing: 0, failed: [], progress: null, sizeBytes: 6 * TB },
  ];
  const mount = (mountpoint, fstype, size, pct, source) => ({ source, fstype, mountpoint, sizeBytes: size, usedBytes: Math.round(size * pct / 100), availableBytes: Math.round(size * (100 - pct) / 100), usedPercent: pct, remote: false });
  const mounts = [
    mount("/", "ext4", 0.5 * TB, 31, "/dev/nvme2n1p3"),
    mount("/media/Docker", "ext4", 0.477 * TB, busy ? 88 : 64, "/dev/nvme0n1p1"),
    mount("/media/RAID5", "ext4", 8 * TB, 57, "/dev/md2"),
    mount("/media/Fast", "ext4", 1 * TB, 22, "/dev/md1"),
    mount("/media/Stripe", "ext4", 6 * TB, 71, "/dev/md0"),
  ];
  const alerts = busy
    ? [
        { severity: "warning", kind: "sectors", target: "sdc", message: "8 reallocated sectors", value: 8, threshold: 1 },
        { severity: "warning", kind: "space", target: "/media/Docker", message: "88% used", value: 88, threshold: 85 },
      ]
    : [];
  const notices = [];
  if (busy) {
    notices.push({
      id: "disk-sdc",
      severity: "warning",
      disk: "sdc",
      model: "WDC WD40EFPX-68C6CN0",
      volume: "md2",
      mount: "/media/RAID5",
      usedBytes: Math.round(8e12 * 0.57),
      problems: [{ key: "This disk has {n} reallocated sectors.", vars: { n: 8 } }],
      risk: { key: "This disk is in {kind} {volume} ({mount}). The array can still survive one failure, but you should replace the disk soon.", vars: { kind: "RAID5", volume: "md2", mount: "/media/RAID5" } },
      action: { key: "Back up {mount} to be safe, then replace {disk} and let the array rebuild.", vars: { mount: "/media/RAID5", disk: "sdc" } },
    });
  }
  notices.push({
    id: "raid0-md0",
    severity: "warning",
    disk: null,
    model: null,
    volume: "md0",
    mount: "/media/Stripe",
    usedBytes: Math.round(6e12 * 0.71),
    problems: [{ key: "{volume} is a RAID 0 volume ({mount}, {used} used) with no redundancy.", vars: { volume: "md0", mount: "/media/Stripe", used: "4.3 TB" } }],
    risk: { key: "If any of {members} fails, everything on {mount} is lost.", vars: { members: "sdd, sde, sdf", mount: "/media/Stripe" } },
    action: { key: "Keep a backup of {mount}, and consider migrating this volume to RAID 5 or a mirror.", vars: { mount: "/media/Stripe" } },
  });
  return {
    at: now(), status: alerts.length || notices.some((n) => n.severity === "critical") ? (alerts.some((a) => a.severity === "critical") ? "critical" : "warning") : notices.length ? "warning" : "ok",
    counts: { disks: disks.length, arrays: arrays.length, mounts: mounts.length, critical: 0, warning: alerts.length },
    tools: { smartctl: true, hdparm: true, mdadm: true, lsblk: true },
    alerts, disks, arrays, mounts, notices, errors: [],
  };
}

export function hardware() {
  const j = (v, d) => Math.round((v + (Math.random() - 0.5) * d) * 10) / 10;
  return {
    at: now(), hostname: "ZimaCube", os: "ZimaOS v1.8.0", kernel: "6.12.25", uptimeSeconds: 1_312_000,
    cpu: { model: "Intel(R) N100", logicalCpus: 4, cores: 4, maxSpeedMHz: 3400, usagePercent: j(23, 10), load: [j(1.4, 0.3), 1.2, 1.1] },
    memory: { totalBytes: 33_404_000_000, availableBytes: 17_100_000_000, usedPercent: j(48.8, 1), swapTotalBytes: 0, swapFreeBytes: 0, modules: [{ locator: "DIMM 0", sizeMiB: 32768, type: "DDR4", speedMTs: 3200, manufacturer: "Transcend" }], maxCapacity: "32 GB" },
    board: { systemVendor: "IceWhale", productName: "ZimaCube", productVersion: null, boardVendor: "IceWhale", boardName: "ADL-N", boardVersion: "ZimaCube", biosVendor: "American Megatrends International, LLC.", biosVersion: "5.27", biosDate: "05/06/2024" },
    gpus: [{ vendor: "nvidia", index: 0, name: "NVIDIA RTX A2000 12GB", driver: "580.105.08", temperatureC: Math.round(j(52, 4)), fanPercent: 30, utilizationPercent: Math.round(j(35, 20)), memoryUsedMiB: 6120, memoryTotalMiB: 12282, powerW: j(38, 6), pstate: "P2", source: "nvidia-smi" }],
    sensors: [
      { id: "hwmon3", name: "coretemp", device: null, temps: [{ label: "Package id 0", celsius: j(54, 3), maxC: 105, critC: 105 }, ...[0, 1, 2, 3].map((i) => ({ label: `Core ${i}`, celsius: j(52, 4), maxC: 105, critC: 105 }))], fans: [] },
      { id: "hwmon0", name: "acpitz", device: null, temps: [{ label: "temp1", celsius: 27.8, maxC: null, critC: 110 }], fans: [] },
      ...["nvme0n1", "nvme1n1", "nvme2n1"].map((d, i) => ({ id: `hwmon${5 + i}`, name: "nvme", device: d, temps: [{ label: "Composite", celsius: j(46 + i * 2, 2), maxC: 82.8, critC: 84.8 }], fans: [] })),
    ],
    errors: [],
  };
}

export function processes(sort) {
  const rows = [
    { pid: 1834, name: "ollama", user: "root", cpuPercent: 61.2, rssBytes: 5_820_000_000, memPercent: 17.4, container: "ollama" },
    { pid: 2411, name: "python3", user: "root", cpuPercent: 18.4, rssBytes: 912_000_000, memPercent: 2.7, container: "homeassistant" },
    { pid: 3120, name: "qbittorrent-nox", user: "hotio", cpuPercent: 9.7, rssBytes: 640_000_000, memPercent: 1.9, container: "qbittorrent" },
    { pid: 901, name: "dockerd", user: "root", cpuPercent: 4.1, rssBytes: 210_000_000, memPercent: 0.6, container: null },
    { pid: 5512, name: "node", user: "root", cpuPercent: 3.3, rssBytes: 480_000_000, memPercent: 1.4, container: "devforge" },
    { pid: 5620, name: "postgres", user: "postgres", cpuPercent: 1.8, rssBytes: 160_000_000, memPercent: 0.5, container: "devforge-pg" },
    { pid: 1201, name: "casaos-gateway", user: "root", cpuPercent: 0.9, rssBytes: 42_000_000, memPercent: 0.1, container: null },
    { pid: 3021, name: "traefik", user: "root", cpuPercent: 0.6, rssBytes: 88_000_000, memPercent: 0.3, container: "devforge-traefik" },
  ];
  return { intervalMs: 400, logicalCpus: 4, processes: rows.sort((a, b) => (sort === "memory" ? b.rssBytes - a.rssBytes : b.cpuPercent - a.cpuPercent)) };
}

export function containers(sort) {
  const rows = processes(sort).processes.filter((p) => p.container).map((p) => ({ name: p.container, image: "", cpuPercent: p.cpuPercent, memoryBytes: p.rssBytes * 1.1, memoryLimitBytes: null, memPercent: p.memPercent, pids: 12 }));
  return { containers: rows };
}

const protection = { patterns: ["ollama", "popcornn-server", "zimatools*", "devforge*"], saved: ["ollama", "popcornn-server", "zimatools*", "devforge*"], fromEnv: [] };
let checkedAt = new Date(Date.now() - 25 * 60_000).toISOString();
let jobs = [];
function updateResults() {
  const at = checkedAt || now();
  const r = (name, image, state, extra = {}) => ({ name, image, state, protected: protection.patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : p === name)), localDigest: null, remoteDigest: null, checkedAt: at, ...extra });
  return [
    r("cloudflared", "wisdomsky/cloudflared-web:latest", jobs.some((j) => j.name === "cloudflared" && j.status === "succeeded") ? "up_to_date" : "update_available"),
    r("devforge-cloudflared", "cloudflare/cloudflared:latest", "update_available"),
    r("homeassistant", "homeassistant/home-assistant:2026.5.4", "up_to_date"),
    r("qbittorrent", "ghcr.io/hotio/qbittorrent:release-5.0.4", "up_to_date"),
    r("big-bear-pocketid", "ghcr.io/pocket-id/pocket-id:v2.7", "pinned"),
    r("ollama", "ollama/ollama:0.32.14", "up_to_date"),
    r("df-68e751f3-ec3", "df-68e751f3-ec3:latest", "untracked"),
    r("devforge-traefik", "traefik:v3.6", "update_available"),
    r("rustdesk-hbbs", "rustdesk/rustdesk-server:1", "update_available"),
    r("rustdesk-hbbr", "rustdesk/rustdesk-server:1", "update_available"),
  ];
}
export function updates() {
  return { checkedAt, results: checkedAt ? updateResults() : [], protection, jobs: jobs.slice(-10).reverse() };
}
export function checkUpdates() {
  checkedAt = now();
  return updates();
}
export function startUpdate(name) {
  const job = { id: "j" + Date.now(), name, image: "", status: "running", startedAt: now(), steps: [{ at: now(), step: "backup" }] };
  jobs.push(job);
  setTimeout(() => {
    job.status = "succeeded";
    job.finishedAt = now();
    job.steps.push({ at: now(), step: "healthy" });
  }, 6000);
  return job;
}
export const getJob = (id) => jobs.find((j) => j.id === id);

const backups = [{ id: "20261201-031500Z", createdAt: "2026-12-01T03:15:00Z", containers: 55, composeFiles: 14, zimatoolsVersion: "0.2.1", host: "ZimaCube", path: "/DATA/AppData/zimatools/data/config-backups/20261201-031500Z" }];
export function listBackups() {
  return { backups };
}
export function createBackup() {
  const d = new Date();
  const id = d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "-");
  backups.unshift({ ...backups[backups.length - 1], id, createdAt: d.toISOString(), path: backups[0].path.replace(/[^/]+$/, id) });
  return { ok: true, id, containers: 55, skippedFiles: [] };
}
export function restorePreview(id) {
  return {
    backupId: id, dryRun: true,
    plan: [
      { name: "homeassistant", container: "exists", protected: false, files: [{ original: "/DATA/AppData/casaos/apps/homeassistant/docker-compose.yml", status: "differs", diff: "--- backup\n+++ current\n@@ -7,3 +7,3 @@\n     image: homeassistant/home-assistant:2026.5.4\n-    restart: unless-stopped\n+    restart: always\n     network_mode: host" }], spec: { status: "same" }, actions: ["write /DATA/AppData/casaos/apps/homeassistant/docker-compose.yml (current file kept as .zimatools-<ts>.bak)"] },
      { name: "qbittorrent", container: "exists", protected: false, files: [], spec: { status: "same" }, actions: [] },
      { name: "big-bear-mosquitto-app-1", container: "missing", protected: false, files: [], spec: { status: "missing_now" }, actions: [] },
    ],
  };
}
