import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseSmartctlJson, parseMdstat, diskHealthStatus, type BlockDisk, type RaidArray, type MountUsage } from "../src/lib/nas/disks.js";
import { buildStorageNotices, formatSize, renderPhrase } from "../src/lib/nas/notices.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fx = (name: string) => readFileSync(join(dir, name), "utf8");

const disk = (name: string, model: string, raid: string, smartRaw: string): BlockDisk & { raid: string; smart: ReturnType<typeof parseSmartctlJson> } => ({
  name,
  path: `/dev/${name}`,
  sizeBytes: 2e12,
  model,
  transport: "sata",
  rotational: true,
  kind: "hdd",
  mountpoints: [],
  fstypes: [],
  raid,
  smart: parseSmartctlJson(`/dev/${name}`, smartRaw),
});

const md0: RaidArray = {
  name: "md0",
  active: true,
  readOnly: false,
  level: "raid0",
  members: [
    { device: "sdd", role: 0, faulty: false, spare: false },
    { device: "sde", role: 1, faulty: false, spare: false },
    { device: "sdf", role: 2, faulty: false, spare: false },
  ],
  blocks: 5860146176,
  expected: null,
  working: null,
  slots: null,
  degraded: false,
  missing: 0,
  failed: [],
  progress: null,
};

const media: MountUsage = {
  source: "/dev/md0",
  fstype: "btrfs",
  mountpoint: "/media/Media",
  sizeBytes: 6000789684224,
  usedBytes: 3157056634880,
  availableBytes: 2842432847872,
  usedPercent: 53,
  remote: false,
};

test("sdd on RAID 0: plain-language critical notice (184, CRC, no redundancy, backup then replace)", () => {
  const sdd = disk("sdd", "ST2000DM001-1CH164", "md0", fx("smartctl-sata-hdd-sdd.json"));
  assert.equal(diskHealthStatus(sdd.smart), "failing");
  assert.equal(sdd.smart.ata?.failingAttributes[0]?.id, 184);
  assert.equal(sdd.smart.ata?.failingAttributes[0]?.raw, 43);
  assert.equal(sdd.smart.ata?.udmaCrcErrors, 2880);

  const notices = buildStorageNotices({ disks: [sdd], arrays: [md0], mounts: [media] });
  const n = notices.find((x) => x.disk === "sdd");
  assert.ok(n, "expected a notice for sdd");
  assert.equal(n.severity, "critical");
  assert.equal(n.model, "ST2000DM001-1CH164");
  assert.equal(n.volume, "md0");
  assert.equal(n.mount, "/media/Media");
  assert.match(n.problemText, /Attribute 184/);
  assert.match(n.problemText, /43 internal data transfer errors/);
  assert.match(n.problemText, /2880 UDMA CRC errors/);
  assert.match(n.problemText, /known to fail/);
  assert.match(n.riskText, /RAID 0, no redundancy/);
  assert.match(n.riskText, /\/media\/Media/);
  assert.match(n.riskText, /2\.9 TB used/);
  assert.match(n.actionText, /Back up \/media\/Media now, then replace sdd/);
  assert.match(n.actionText, /RAID 5 or a mirror/);
  // A failing member already covers this volume: no extra generic RAID 0 card.
  assert.equal(notices.some((x) => x.id === "raid0-md0"), false);
});

test("healthy RAID 0 that holds data: light warning, even with no failing disk", () => {
  const healthy = disk("sdd", "ST2000VN004-2E4164", "md0", fx("smartctl-sata-hdd-sda.json"));
  // sda fixture has no failing-now attribute
  assert.equal(healthy.smart.ata?.failingNow.length, 0);
  const notices = buildStorageNotices({ disks: [healthy], arrays: [md0], mounts: [media] });
  const n = notices.find((x) => x.id === "raid0-md0");
  assert.ok(n);
  assert.equal(n.severity, "warning");
  assert.equal(n.volume, "md0");
  assert.equal(n.mount, "/media/Media");
  assert.match(n.problemText, /RAID 0 volume/);
  assert.match(n.riskText, /sdd, sde, sdf/);
  assert.match(n.actionText, /Keep a backup of \/media\/Media/);
});

test("degraded RAID 5: critical, no remaining fault tolerance", () => {
  const arrays = parseMdstat(fx("mdstat-degraded-recovery.synthetic.txt"));
  const degraded = arrays.find((a) => a.degraded) ?? arrays[0];
  const mount: MountUsage = {
    source: `/dev/${degraded.name}`,
    fstype: "ext4",
    mountpoint: "/media/Backup",
    sizeBytes: 8e12,
    usedBytes: 3e12,
    availableBytes: 5e12,
    usedPercent: 38,
    remote: false,
  };
  const notices = buildStorageNotices({ disks: [], arrays: [degraded], mounts: [mount] });
  const n = notices.find((x) => x.volume === degraded.name);
  assert.ok(n);
  assert.equal(n.severity, "critical");
  assert.match(n.riskText, /no remaining fault tolerance/);
  assert.match(n.riskText, /\/media\/Backup/);
  assert.match(n.actionText, /replace the missing or failed member/);
});

test("failing disk in healthy RAID 5: still has tolerance, replace soon", () => {
  const sdd = disk("sdd", "ST2000DM001-1CH164", "md2", fx("smartctl-sata-hdd-sdd.json"));
  const md2: RaidArray = {
    ...md0,
    name: "md2",
    level: "raid5",
    expected: 3,
    working: 3,
    slots: "UUU",
    members: [
      { device: "sda", role: 0, faulty: false, spare: false },
      { device: "sdb", role: 1, faulty: false, spare: false },
      { device: "sdd", role: 2, faulty: false, spare: false },
    ],
  };
  const backup: MountUsage = { ...media, source: "/dev/md2", mountpoint: "/media/Backup" };
  const notices = buildStorageNotices({ disks: [sdd], arrays: [md2], mounts: [backup] });
  const n = notices.find((x) => x.disk === "sdd");
  assert.ok(n);
  assert.equal(n.severity, "critical");
  assert.match(n.riskText, /can still survive one failure/);
  assert.match(n.actionText, /let the array rebuild/);
});

test("reallocated sectors only: warning, not critical (when the array has redundancy)", () => {
  const j = JSON.parse(fx("smartctl-sata-hdd-sda.json"));
  j.smart_status.passed = true;
  j.ata_smart_attributes.table.find((a: any) => a.id === 5).raw = { value: 8, string: "8" };
  const sda = disk("sda", "WDC WD10EFRX", "md2", JSON.stringify(j));
  const md2: RaidArray = {
    ...md0,
    name: "md2",
    level: "raid5",
    expected: 3,
    working: 3,
    slots: "UUU",
    members: [{ device: "sda", role: 0, faulty: false, spare: false }],
  };
  const notices = buildStorageNotices({
    disks: [sda],
    arrays: [md2],
    mounts: [{ ...media, source: "/dev/md2", mountpoint: "/media/Backup" }],
  });
  const n = notices.find((x) => x.disk === "sda");
  assert.ok(n);
  assert.equal(n.severity, "warning");
  assert.match(n.problemText, /8 reallocated sectors/);
});

test("healthy RAID 5 / RAID 1 with data: no courtesy warning", () => {
  const healthy = disk("sda", "WDC WD10EFRX", "md2", fx("smartctl-sata-hdd-sda.json"));
  const md2: RaidArray = { ...md0, name: "md2", level: "raid5", expected: 3, working: 3, slots: "UUU", members: [{ device: "sda", role: 0, faulty: false, spare: false }] };
  const notices = buildStorageNotices({
    disks: [healthy],
    arrays: [md2],
    mounts: [{ ...media, source: "/dev/md2", mountpoint: "/media/Backup" }],
  });
  assert.equal(notices.length, 0);
});

test("formatSize and hidden bind-mounts are ignored in favour of /media/*", () => {
  assert.equal(formatSize(3157056634880), "2.9 TB");
  const hidden: MountUsage[] = [
    { ...media, mountpoint: "/DATA/.media/Media" },
    { ...media, mountpoint: "/var/lib/casaos_data/.media/Media" },
    media,
  ];
  const sdd = disk("sdd", "ST2000DM001-1CH164", "md0", fx("smartctl-sata-hdd-sdd.json"));
  const n = buildStorageNotices({ disks: [sdd], arrays: [md0], mounts: hidden }).find((x) => x.disk === "sdd");
  assert.equal(n?.mount, "/media/Media");
  assert.equal(renderPhrase({ key: "Back up {mount} now, then replace {disk}.", vars: { mount: "/media/Media", disk: "sdd" } }), "Back up /media/Media now, then replace sdd.");
});
