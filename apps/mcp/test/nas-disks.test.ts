import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  collectDiskReport,
  decodeSmartExit,
  evaluateAlerts,
  raidMemberRisks,
  attributeAtOrBelowThreshold,
  diskHealthStatus,
  parseDf,
  parseHdparmC,
  parseLsblk,
  parseMdadmDetail,
  parseMdstat,
  parseSmartctlJson,
  readSmart,
  resolveDisk,
  DEFAULT_THRESHOLDS,
  type BlockDisk,
} from "../src/lib/nas/disks.js";
import type { Exec } from "../src/lib/nas/exec.js";

const FX = join(import.meta.dirname, "fixtures");
const fx = (f: string) => readFileSync(join(FX, f), "utf8");

// ── real outputs captured on a ZimaCube (ZimaOS 1.8.0, smartctl 7.5) ──

test("lsblk (ZimaCube): 6 SATA HDD + 5 NVMe, nbd/loop ignored", () => {
  const disks = parseLsblk(fx("lsblk-zimacube.json"));
  assert.equal(disks.length, 11);
  assert.deepEqual(disks.filter((d) => d.kind === "hdd").map((d) => d.name), ["sda", "sdb", "sdc", "sdd", "sde", "sdf"]);
  assert.equal(disks.filter((d) => d.kind === "nvme").length, 5);
  assert.ok(disks.every((d) => !d.name.startsWith("nbd")));
  const nvme3 = disks.find((d) => d.name === "nvme3n1")!;
  assert.deepEqual(nvme3.mountpoints, ["/DATA/.media/Docker"]); // lsblk MOUNTPOINT shows one of the mounts
  assert.equal(nvme3.sizeBytes, 512110190592);
});

test("hdparm -C : standby / active / NVMe", () => {
  assert.equal(parseHdparmC(fx("hdparm-standby.txt")), "standby");
  assert.equal(parseHdparmC(fx("hdparm-active.txt")), "active/idle");
  assert.equal(parseHdparmC(fx("hdparm-nvme.txt")), "unknown");
  assert.equal(parseHdparmC(" drive state is:  sleeping"), "sleeping");
});

test("smartctl SATA HDD (sda): passed, counters, attribute failed in the past", () => {
  const s = parseSmartctlJson("/dev/sda", fx("smartctl-sata-hdd-sda.json"), { withAttributes: true });
  assert.equal(s.available, true);
  assert.equal(s.model, "ST1000DM010-2EP102");
  assert.equal(s.passed, true);
  assert.equal(s.temperatureC, 30);
  assert.equal(s.powerOnHours, 49804);
  assert.equal(s.ata?.reallocated, 0);
  assert.equal(s.ata?.pending, 0);
  assert.equal(s.ata?.udmaCrcErrors, 0);
  assert.deepEqual(s.ata?.failingNow, []);
  assert.deepEqual(s.ata?.failedInPast, ["Airflow_Temperature_Cel"]);
  assert.equal(s.exitStatus, 32);
  assert.deepEqual(s.exitFlags, ["attribute was at or below threshold in the past"]);
  assert.equal(s.serial, "REDACTED");
  assert.ok(s.attributes!.length > 15);
  // Temperature_Celsius raw.value packs min/max: the count comes from raw.string
  assert.equal(s.attributes!.find((a) => a.id === 194)!.rawString, "30 (0 8 0 0 0)");
});

test("smartctl SATA HDD (sdc, WD Red): exit 0, no flags", () => {
  const s = parseSmartctlJson("/dev/sdc", fx("smartctl-sata-hdd-sdc.json"));
  assert.equal(s.passed, true);
  assert.equal(s.rotationRpm, 5400);
  assert.deepEqual(s.exitFlags, []);
});

test("smartctl NVMe: health log", () => {
  const s = parseSmartctlJson("/dev/nvme3n1", fx("smartctl-nvme-nvme3n1.json"));
  assert.equal(s.protocol, "NVMe");
  assert.equal(s.temperatureC, 56);
  assert.equal(s.nvme?.percentageUsed, 8);
  assert.equal(s.nvme?.availableSpare, 100);
  assert.equal(s.nvme?.mediaErrors, 0);
  assert.equal(s.ata, undefined);
});

test("smartctl on a virtual device (nbd): unavailable with a reason", () => {
  const s = parseSmartctlJson("/dev/nbd0", fx("smartctl-nbd0-unknown.json"));
  assert.equal(s.available, false);
  assert.match(s.reason!, /device type not detected/);
});

test("mdstat (ZimaCube): raid5 / raid1 / raid0 clean", () => {
  const a = parseMdstat(fx("mdstat-zimacube.txt"));
  assert.deepEqual(a.map((x) => [x.name, x.level, x.degraded]), [["md2", "raid5", false], ["md1", "raid1", false], ["md0", "raid0", false]]);
  assert.deepEqual(a[0].members.map((m) => m.device), ["sda", "sdb", "sdc"]);
  assert.equal(a[0].slots, "UUU");
  assert.equal(a[2].expected, null); // raid0: no [n/m]
});

test("mdadm --detail (md2): clean raid5", () => {
  const d = parseMdadmDetail(fx("mdadm-detail-md2.txt"));
  assert.equal(d.state, "clean");
  assert.equal(d.level, "raid5");
  assert.equal(d.failedDevices, 0);
  assert.deepEqual(d.members.map((m) => m.device), ["/dev/sda", "/dev/sdb", "/dev/sdc"]);
});

test("df (ZimaCube): pseudo filesystems removed, pools kept", () => {
  const m = parseDf(fx("df-zimacube.txt"));
  const mps = m.map((x) => x.mountpoint);
  for (const mp of ["/DATA", "/media/Docker", "/media/Media", "/media/Backup", "/media/Documents", "/media/Cache"]) assert.ok(mps.includes(mp), mp);
  assert.ok(!mps.includes("/") && !mps.includes("/tmp") && !mps.includes("/usr"));
  const docker = m.find((x) => x.mountpoint === "/media/Docker")!;
  assert.equal(docker.fstype, "btrfs");
  assert.ok(docker.usedPercent > 30 && docker.usedPercent < 40);
  assert.equal(m.find((x) => x.fstype === "fuse.rclone")?.remote, true);
});

test("real ZimaCube data → only informational alerts", () => {
  const disks = parseLsblk(fx("lsblk-zimacube.json"));
  const sda = disks.find((d) => d.name === "sda")!;
  const nvme = disks.find((d) => d.name === "nvme3n1")!;
  const alerts = evaluateAlerts({
    disks: [
      { disk: sda, smart: parseSmartctlJson("/dev/sda", fx("smartctl-sata-hdd-sda.json")) },
      { disk: nvme, smart: parseSmartctlJson("/dev/nvme3n1", fx("smartctl-nvme-nvme3n1.json")) },
    ],
    arrays: parseMdstat(fx("mdstat-zimacube.txt")),
    mounts: parseDf(fx("df-zimacube.txt")),
  });
  assert.deepEqual(alerts.map((a) => a.severity), ["info"]);
  assert.match(alerts[0].message, /Airflow_Temperature_Cel/);
});

// ── synthetic edge cases (standard kernel / smartctl formats) ──

test("mdstat degraded + recovery + faulty/spare + pending resync + inactive", () => {
  const a = parseMdstat(fx("mdstat-degraded-recovery.synthetic.txt"));
  const md127 = a.find((x) => x.name === "md127")!;
  assert.equal(md127.degraded, true);
  assert.equal(md127.missing, 1);
  assert.deepEqual(md127.failed, ["sdc"]);
  assert.equal(md127.members.find((m) => m.device === "sde")!.spare, true);
  assert.deepEqual(md127.progress, { action: "recovery", percent: 17.3, finishMinutes: 243.6, speedKBps: 165742 });
  const md126 = a.find((x) => x.name === "md126")!;
  assert.equal(md126.readOnly, true);
  assert.equal(md126.progress?.pending, "PENDING");
  assert.equal(a.find((x) => x.name === "md125")!.active, false);
  const alerts = evaluateAlerts({ disks: [], arrays: a, mounts: [] });
  assert.ok(alerts.some((x) => x.severity === "critical" && /Failed member/.test(x.message)));
  assert.ok(alerts.some((x) => x.severity === "critical" && /1 of 3 member/.test(x.message)));
  assert.ok(alerts.some((x) => x.target === "md125" && /inactive/.test(x.message)));
  assert.ok(alerts.some((x) => x.severity === "warning" && /recovery 17.3%/.test(x.message)));
});

test("mdadm --detail degraded: removed slot and faulty member", () => {
  const d = parseMdadmDetail(fx("mdadm-detail-degraded.synthetic.txt"));
  assert.equal(d.state, "clean, degraded, recovering");
  assert.equal(d.rebuildStatus, "17% complete");
  assert.ok(d.members.some((m) => m.state === "removed" && m.device === null));
  assert.ok(d.members.some((m) => m.state === "faulty" && m.device === "/dev/sdc"));
});

test("smartctl standby skip and unknown USB bridge", () => {
  const sb = parseSmartctlJson("/dev/sdb", fx("smartctl-standby.synthetic.json"));
  assert.equal(sb.skipped, "standby");
  assert.equal(sb.available, false);
  const usb = parseSmartctlJson("/dev/sdh", fx("smartctl-usb-unknown-bridge.synthetic.json"));
  assert.equal(usb.available, false);
  assert.match(usb.reason!, /USB bridge/);
  assert.deepEqual(decodeSmartExit(8 | 16), ["SMART status: DISK FAILING", "prefail attribute at or below threshold"]);
});

test("thresholds: failing disk, hot HDD, reallocated / pending sectors, worn NVMe, full filesystem", () => {
  const j = JSON.parse(fx("smartctl-sata-hdd-sda.json"));
  j.smart_status.passed = false;
  j.temperature.current = 61;
  j.ata_smart_attributes.table.find((a: any) => a.id === 5).raw = { value: 120, string: "120" };
  j.ata_smart_attributes.table.find((a: any) => a.id === 197).raw = { value: 3, string: "3" };
  const hdd: BlockDisk = { name: "sda", path: "/dev/sda", sizeBytes: 1, model: null, transport: "sata", rotational: true, kind: "hdd", mountpoints: [], fstypes: [] };
  const n = JSON.parse(fx("smartctl-nvme-nvme3n1.json"));
  n.nvme_smart_health_information_log.percentage_used = 91;
  n.nvme_smart_health_information_log.available_spare = 9;
  const nvme: BlockDisk = { ...hdd, name: "nvme3n1", path: "/dev/nvme3n1", kind: "nvme", rotational: false };
  const alerts = evaluateAlerts(
    {
      disks: [
        { disk: hdd, smart: parseSmartctlJson("/dev/sda", JSON.stringify(j)) },
        { disk: nvme, smart: parseSmartctlJson("/dev/nvme3n1", JSON.stringify(n)) },
      ],
      arrays: [],
      mounts: [{ source: "/dev/md0", fstype: "btrfs", mountpoint: "/media/Media", sizeBytes: 100, usedBytes: 96, availableBytes: 4, usedPercent: 96, remote: false }],
    },
    DEFAULT_THRESHOLDS,
  );
  const crit = alerts.filter((a) => a.severity === "critical").map((a) => `${a.target}:${a.kind}`);
  assert.ok(crit.includes("sda:smart"));
  assert.ok(crit.includes("sda:temperature"));
  assert.ok(crit.includes("sda:sectors")); // 120 reallocated ≥ 50
  assert.ok(crit.includes("nvme3n1:wear")); // spare 9 ≤ 10
  assert.ok(crit.includes("/media/Media:space"));
  assert.ok(alerts.some((a) => a.severity === "warning" && /3 pending/.test(a.message)));
  assert.ok(alerts.some((a) => a.severity === "warning" && /Endurance used 91%/.test(a.message)));
  assert.equal(alerts[0].severity, "critical");
});

test("readSmart never calls smartctl for a disk in standby, and retries USB bridges with -d sat", async () => {
  const calls: string[][] = [];
  const exec: Exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args.includes("sat")) return { code: 0, stdout: fx("smartctl-sata-hdd-sdc.json"), stderr: "" };
    return { code: 1, stdout: fx("smartctl-usb-unknown-bridge.synthetic.json"), stderr: "" };
  };
  const base: BlockDisk = { name: "sdz", path: "/dev/sdz", sizeBytes: 1, model: null, transport: "sata", rotational: true, kind: "hdd", mountpoints: [], fstypes: [] };
  const sleeping = await readSmart(base, { power: "standby" }, { exec });
  assert.equal(sleeping.skipped, "standby");
  assert.equal(calls.length, 0);

  const usb = { ...base, name: "sdy", path: "/dev/sdy", transport: "usb", kind: "usb" as const };
  const s = await readSmart(usb, { power: "active/idle" }, { exec });
  assert.equal(s.available, true);
  assert.equal(s.deviceType, "sat");
  assert.deepEqual(calls[0], ["smartctl", "-n", "standby", "-a", "-j", "/dev/sdy"]);
  assert.deepEqual(calls[1], ["smartctl", "-n", "standby", "-d", "sat", "-a", "-j", "/dev/sdy"]);
  // cached: a later standby returns the last data instead of nothing
  const later = await readSmart(usb, { power: "standby" }, { exec });
  assert.equal(later.available, true);
  assert.equal(later.skipped, "standby");
  assert.equal(calls.length, 2);
});

test("collectDiskReport with a fake host: hdparm before smartctl, standby disks untouched, missing smartctl", async () => {
  const calls: string[] = [];
  const exec: Exec = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "lsblk") return { code: 0, stdout: fx("lsblk-zimacube.json"), stderr: "" };
    if (cmd === "df") return { code: 0, stdout: fx("df-zimacube.txt"), stderr: "" };
    if (cmd === "mdadm") return { code: 0, stdout: fx("mdadm-detail-md2.txt"), stderr: "" };
    if (cmd === "hdparm") return { code: 0, stdout: args[1] === "/dev/sda" ? fx("hdparm-standby.txt") : fx("hdparm-active.txt"), stderr: "" };
    if (cmd === "smartctl") return { code: 127, stdout: "", stderr: "not found", missing: true };
    return { code: 1, stdout: "", stderr: "" };
  };
  const r = await collectDiskReport({ exec, readText: async () => fx("mdstat-zimacube.txt") });
  assert.equal(r.disks.length, 11);
  assert.ok(!calls.some((c) => c.startsWith("smartctl") && c.endsWith("/dev/sda")), "sda is in standby: smartctl must not run");
  assert.ok(!calls.some((c) => c.startsWith("hdparm") && c.includes("nvme")), "no hdparm on NVMe");
  assert.equal(r.disks.find((d) => d.name === "sda")!.raid, "md2");
  assert.match(r.disks.find((d) => d.name === "sdc")!.smart!.reason!, /smartctl not found/);
  assert.equal(r.arrays.find((a) => a.name === "md2")?.detail?.state, "clean");
});

test("resolveDisk only accepts known disk names", () => {
  const disks = parseLsblk(fx("lsblk-zimacube.json"));
  assert.equal(resolveDisk(disks, "/dev/sda")?.name, "sda");
  assert.equal(resolveDisk(disks, "sda; rm -rf /"), null);
  assert.equal(resolveDisk(disks, "../../etc/passwd"), null);
  assert.equal(resolveDisk(disks, "sdz"), null);
});


test("sdd ST2000DM001: overall SMART still 'passed' but End-to-End_Error is at/below threshold → failing, never healthy", () => {
  const s = parseSmartctlJson("/dev/sdd", fx("smartctl-sata-hdd-sdd.json"));
  assert.equal(s.available, true);
  assert.equal(s.passed, true, "smartctl overall-health can stay passed for an old-age attribute");
  assert.ok(s.ata?.failingNow.includes("End-to-End_Error"));
  assert.equal(s.ata?.reallocated, 0);
  assert.equal(s.ata?.pending, 0);
  assert.equal(diskHealthStatus(s), "failing");
  assert.ok(attributeAtOrBelowThreshold({ when_failed: "now", value: 100, thresh: 99 }));
  assert.ok(attributeAtOrBelowThreshold({ when_failed: "", value: 57, thresh: 99 }));
  assert.equal(attributeAtOrBelowThreshold({ when_failed: "", value: 100, thresh: 99 }), false);
  assert.equal(attributeAtOrBelowThreshold({ when_failed: "", value: 100, thresh: 0 }), false);

  const disk = {
    name: "sdd",
    path: "/dev/sdd",
    sizeBytes: 2e12,
    model: "ST2000DM001-1CH164",
    transport: "sata",
    rotational: true,
    kind: "hdd" as const,
    mountpoints: [],
    fstypes: [],
  };
  const healthy = parseSmartctlJson("/dev/sde", fx("smartctl-sata-hdd-sda.json"));
  const arrays = [
    {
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
    },
  ];
  const alerts = evaluateAlerts({
    disks: [
      { disk, smart: s },
      { disk: { ...disk, name: "sde", path: "/dev/sde" }, smart: healthy },
    ],
    arrays,
    mounts: [],
  });
  assert.ok(alerts.some((a) => a.severity === "critical" && a.target === "sdd" && /End-to-End_Error/.test(a.message)));
  assert.ok(alerts.some((a) => a.severity === "critical" && a.target === "md0" && /sdd/.test(a.message) && /no redundancy/.test(a.message)));
  const risks = raidMemberRisks(arrays[0], [
    { disk, smart: s },
    { disk: { ...disk, name: "sde", path: "/dev/sde" }, smart: healthy },
  ]);
  assert.deepEqual(risks.map((r) => r.device), ["sdd"]);
  assert.equal(risks[0].status, "failing");
});

test("reallocated / pending / uncorrectable sectors without a failing attribute → warning, not failing", () => {
  const j = JSON.parse(fx("smartctl-sata-hdd-sda.json"));
  j.smart_status.passed = true;
  j.ata_smart_attributes.table.find((a: any) => a.id === 5).raw = { value: 8, string: "8" };
  j.ata_smart_attributes.table.find((a: any) => a.id === 197).raw = { value: 2, string: "2" };
  j.ata_smart_attributes.table.find((a: any) => a.id === 198).raw = { value: 1, string: "1" };
  const s = parseSmartctlJson("/dev/sda", JSON.stringify(j));
  assert.equal(s.ata?.failingNow.length, 0);
  assert.equal(diskHealthStatus(s), "warning");
  const disk = {
    name: "sda",
    path: "/dev/sda",
    sizeBytes: 1,
    model: null,
    transport: "sata",
    rotational: true,
    kind: "hdd" as const,
    mountpoints: [],
    fstypes: [],
  };
  const alerts = evaluateAlerts({ disks: [{ disk, smart: s }], arrays: [], mounts: [] });
  assert.ok(alerts.some((a) => a.severity === "warning" && a.kind === "sectors"));
  assert.equal(alerts.some((a) => a.severity === "critical" && a.kind === "smart"), false);
});
