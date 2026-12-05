import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  analyzeRaids,
  liveStateFromSnapshot,
  listStaleBackups,
  normUuid,
  parseDbPath,
  parseMountinfo,
  removeStaleVolume,
  restoreStaleVolume,
  scanStaleVolumes,
  StaleRefused,
  type StaleDeps,
} from "../src/lib/staleVolumes.js";

const FIX = path.join(import.meta.dirname, "fixtures", "stale-volumes");
const load = (n: string) => JSON.parse(fs.readFileSync(path.join(FIX, n), "utf8"));

// Exact DDL read from a ZimaOS 1.8.0 local-storage.db
const DDL = [
  "CREATE TABLE `o_disk` (`id` integer,`uuid` text,`mount_point` text,`created_at` integer,`is_deleted` integer,PRIMARY KEY (`id`))",
  "CREATE TABLE `raids` (`id` integer,`name` text,`uuid` text,`uuids` text,`path` text,`mount_point` text,`level` integer,`shortage` numeric,`devices` text,`serials` text,`is_default` numeric,`disk_number` integer,`reshape` numeric,`dev_size` integer,`status` text,`members` text,`fs_type` text,PRIMARY KEY (`id`))",
];

function setup(fixture: string, mutate?: (f: any) => void, onService?: (action: string, dbPath: string) => void) {
  const calls: string[] = [];
  let serviceUp = true;
  const f = load(fixture);
  mutate?.(f);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zt-stale-"));
  const dbPath = path.join(dir, "local-storage.db");
  const db = new DatabaseSync(dbPath);
  for (const s of DDL) db.exec(s);
  for (const [table, rows] of Object.entries(f.db) as [string, any[]][]) {
    for (const r of rows) {
      const cols = Object.keys(r);
      db.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => r[c]));
    }
  }
  db.close();
  const live = liveStateFromSnapshot(f.live);
  let clock = Date.parse("2026-12-05T10:00:00Z");
  const deps: StaleDeps = {
    dbPath,
    live: async () => live,
    backupDir: path.join(dir, "backups"),
    readText: async (p) => (p === "/etc/os-release" ? 'VERSION_ID="1.8.1"\n' : fs.readFileSync(p, "utf8")),
    now: () => new Date((clock += 1000)),
    service: async (a) => {
      calls.push(a);
      if (a === "is-active") return serviceUp;
      serviceUp = a === "start";
      onService?.(a, dbPath);
      return true;
    },
    settleMs: 0,
  };
  const rows = (table: string) => {
    const c = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return c.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as any[];
    } finally {
      c.close();
    }
  };
  return { f, dir, dbPath, deps, rows, calls };
}

test("parsers: uuid normalisation, DBPath, mountinfo escapes", () => {
  assert.equal(normUuid("351978ec:c534f56d:73a89291:e74a2a11"), normUuid("351978EC-C534-F56D-73A8-9291E74A2A11"));
  assert.equal(parseDbPath("[common]\nRuntimePath = /x\n\n[app]\nLogPath = /l\nDBPath      = /var/lib/casaos/db\n"), "/var/lib/casaos/db");
  const m = parseMountinfo("36 1 9:0 / /media/My\\040Disk rw - btrfs /dev/md0 rw\n");
  assert.equal(m.get("/media/My Disk"), "/dev/md0");
});

test("recreated RAID 0: the old 'Media' row is a removable ghost, the new one is live", async () => {
  const { deps } = setup("recreated-raid0.json");
  const r = await scanStaleVolumes(deps);
  assert.equal(r.available, true);
  assert.equal(r.zimaosVersion, "1.8.1");
  const ghost = r.entries.find((e) => e.key === "raid:1")!;
  const live = r.entries.find((e) => e.key === "raid:4")!;
  assert.equal(ghost.status, "ghost");
  assert.equal(ghost.removable, true, ghost.blockers.join());
  for (const why of ["duplicate_name", "uuid_missing", "path_reused", "mount_point_reused", "members_reused"]) assert.ok(ghost.reasons.includes(why), why);
  assert.ok(ghost.members.every((m) => m.present && m.claim === "other"));
  assert.deepEqual(ghost.duplicates, ["raid:4"]);
  assert.equal(live.status, "live");
  assert.equal(live.removable, false);
  assert.deepEqual(live.duplicates, ["raid:1"]);
  assert.deepEqual(r.ghosts.map((g) => g.key), ["raid:1"]);
  // Documents / Backup / Docker / Cache are all live
  assert.ok(r.entries.filter((e) => !["raid:1"].includes(e.key)).every((e) => e.status === "live"));
});

test("real ZimaCube snapshot: RAIDs live, leftover single-disk rows are ghosts", async () => {
  const { deps } = setup("zimacube-real-2026-12-05.json");
  const r = await scanStaleVolumes(deps);
  assert.deepEqual(r.entries.filter((e) => e.kind === "raid").map((e) => e.status), ["live", "live", "live"]);
  assert.deepEqual(r.ghosts.map((g) => g.mountPoint).sort(), ["/media/GitHub", "/media/sdb", "/media/sdc"]);
  assert.ok(r.ghosts.every((g) => g.removable));
  assert.equal(r.entries.find((e) => e.mountPoint === "/media/Docker")!.status, "live");
});

test("guards: mounted by its own device, unassembled member disks, unknown disk, failed scan", async () => {
  const f = load("recreated-raid0.json");
  const base = liveStateFromSnapshot(f.live);
  const ghostRow = f.db.raids[0];

  // 1. its member disks still carry THIS array's superblock (array just not assembled): refused
  const lsblk = structuredClone(f.live.lsblk);
  for (const d of lsblk.blockdevices) if (["sdd", "sde", "sdf"].includes(d.name)) { d.uuid = "0badc0de-5eed-1234-feed-f00d00c0ffee"; delete d.children; }
  let [e] = analyzeRaids([ghostRow], liveStateFromSnapshot({ ...f.live, lsblk }));
  assert.equal(e.status, "live");
  assert.ok(e.blockers.includes("member_disk_present"));

  // 2. mounted by a device whose UUID is the entry's: live, refused
  const mounted = liveStateFromSnapshot({ ...f.live, byUuid: [...f.live.byUuid, "0badc0de-5eed-1234-feed-f00d00c0ffee"] });
  [e] = analyzeRaids([ghostRow], mounted);
  assert.equal(e.removable, false);
  assert.ok(e.blockers.includes("uuid_present"));

  // 3. mount point mounted from a device we cannot map: refused
  const odd = { ...base, mounts: new Map([...base.mounts, ["/media/Media", "/dev/mystery9"]]) };
  [e] = analyzeRaids([ghostRow], odd);
  assert.ok(e.blockers.includes("mount_unverified"));
  assert.equal(e.removable, false);

  // 4. a member disk is present without any signature: refused
  const blank = structuredClone(f.live.lsblk);
  for (const d of blank.blockdevices) if (d.name === "sdd") { delete d.fstype; delete d.uuid; delete d.children; }
  [e] = analyzeRaids([ghostRow], liveStateFromSnapshot({ ...f.live, lsblk: blank }));
  assert.ok(e.blockers.includes("member_disk_unclassified"));
  assert.equal(e.removable, false);

  // 5. live scan failed: nothing is removable
  [e] = analyzeRaids([ghostRow], { ...base, ok: false });
  assert.ok(e.blockers.includes("live_scan_failed"));
  assert.equal(e.removable, false);
});

test("remove: dry-run by default, then backup + exactly one row, restore puts it back", async () => {
  const { deps, rows } = setup("recreated-raid0.json");
  const before = rows("raids");
  const uuid = "0badc0de:5eed1234:feedf00d:00c0ffee";

  const preview: any = await removeStaleVolume({ key: "raid:1", uuid }, deps);
  assert.equal(preview.dryRun, true);
  assert.match(preview.actions[2], /^DELETE FROM "raids" WHERE id = 1 AND uuid = '0badc0de/);
  assert.deepEqual(rows("raids"), before, "dry-run changed nothing");

  await assert.rejects(removeStaleVolume({ key: "raid:1", uuid: "351978ec:c534f56d:73a89291:e74a2a11", confirm: true }, deps), StaleRefused);
  await assert.rejects(removeStaleVolume({ key: "raid:4", uuid: "351978ec:c534f56d:73a89291:e74a2a11", confirm: true }, deps), /live volume/);
  await assert.rejects(removeStaleVolume({ key: "raid:2", uuid: "7ec82e2f:c48d8ecf:d61e08b0:2b780055", confirm: true }, deps), /live volume/);
  assert.deepEqual(rows("raids"), before);

  const done: any = await removeStaleVolume({ key: "raid:1", uuid, confirm: true }, deps);
  assert.equal(done.ok, true);
  const afterRows = rows("raids");
  assert.deepEqual(afterRows.map((r) => r.id), [2, 3, 4]);
  assert.deepEqual(afterRows, before.filter((r) => r.id !== 1), "other rows untouched");
  assert.ok(fs.existsSync(done.dbCopy));
  const copy = new DatabaseSync(done.dbCopy, { readOnly: true });
  assert.equal((copy.prepare("SELECT count(*) AS n FROM raids").get() as any).n, 4);
  copy.close();
  assert.equal((fs.statSync(done.dbCopy).mode & 0o777).toString(8), "600");

  const list = listStaleBackups(deps);
  assert.equal(list.length, 1);
  assert.equal(list[0].key, "raid:1");

  const rp: any = await restoreStaleVolume({ backupId: done.backupId }, deps);
  assert.equal(rp.dryRun, true);
  assert.equal(rows("raids").length, 3);
  const rs: any = await restoreStaleVolume({ backupId: done.backupId, confirm: true }, deps);
  assert.equal(rs.ok, true);
  assert.deepEqual(rows("raids"), before, "restored byte-for-byte");
  assert.ok(listStaleBackups(deps)[0].restoredAt);
});

test("single-disk ghost uses ZimaOS soft delete (is_deleted) and restores it", async () => {
  const { deps, rows } = setup("zimacube-real-2026-12-05.json");
  const r = await scanStaleVolumes(deps);
  const g = r.ghosts.find((x) => x.mountPoint === "/media/sdb")!;
  const done: any = await removeStaleVolume({ key: g.key, uuid: g.uuid, confirm: true }, deps);
  assert.equal(rows("o_disk").find((x) => x.id === g.id).is_deleted, 1);
  assert.equal(rows("o_disk").filter((x) => x.is_deleted).length, 1);
  const again = await scanStaleVolumes(deps);
  assert.equal(again.entries.some((e) => e.key === g.key), false);
  await restoreStaleVolume({ backupId: done.backupId, confirm: true }, deps);
  assert.equal(rows("o_disk").find((x) => x.id === g.id).is_deleted, 0);
});

test("restore refuses when the id was reused by another volume", async () => {
  const { deps, dbPath } = setup("recreated-raid0.json");
  const done: any = await removeStaleVolume({ key: "raid:1", uuid: "0badc0de:5eed1234:feedf00d:00c0ffee", confirm: true }, deps);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO raids (id, name, uuid, path, mount_point, members) VALUES (1, 'New', 'ffff0000:ffff0000:ffff0000:ffff0000', '/dev/md5', '/media/New', '[]')").run();
  db.close();
  await assert.rejects(restoreStaleVolume({ backupId: done.backupId, confirm: true }, deps), /now used by another volume/);
  await assert.rejects(restoreStaleVolume({ backupId: "../etc", confirm: true }, deps), /invalid backup id/);
});

test("no database (Docker install / other OS): unavailable, nothing to remove", async () => {
  const r = await scanStaleVolumes({ dbPath: "/nonexistent/local-storage.db", live: async () => { throw new Error("must not scan"); } });
  assert.equal(r.available, false);
  assert.match(r.reason!, /not found/);
  await assert.rejects(removeStaleVolume({ key: "raid:1", uuid: "x", confirm: true }, { dbPath: "/nonexistent/x.db" }), StaleRefused);
});

test("same md UUID on two rows (md0 stale, md1 live): the md0 row is a removable ghost, the md1 row is kept", async () => {
  const { deps, rows } = setup("same-uuid-md0-md1.json");
  const r = await scanStaleVolumes(deps);
  const stale = r.entries.find((e) => e.key === "raid:1")!;
  const owner = r.entries.find((e) => e.key === "raid:2")!;
  assert.equal(stale.status, "ghost");
  assert.equal(stale.removable, true, stale.blockers.join());
  assert.equal(stale.owner, "raid:2");
  for (const why of ["duplicate_uuid", "md_missing", "mount_point_shared"]) assert.ok(stale.reasons.includes(why), why);
  assert.equal(owner.status, "live");
  assert.equal(owner.removable, false);
  assert.deepEqual(r.ghosts.map((g) => g.key), ["raid:1"]);

  const preview: any = await removeStaleVolume({ key: "raid:1", uuid: stale.uuid }, deps);
  assert.ok(preview.actions.some((a: string) => a.includes("AND path IS '/dev/md0'")));
  assert.ok(preview.actions.some((a: string) => a.startsWith("Stop zimaos-local-storage")));
  assert.equal(rows("raids").length, 2);
});

test("same-uuid removal deletes only the md0 row, with the storage service stopped, and restore puts it back", async () => {
  let rowsWhileStopped = -1;
  const { deps, rows, calls } = setup("same-uuid-md0-md1.json", undefined, (a, dbPath) => {
    if (a !== "stop") return;
    const c = new DatabaseSync(dbPath, { readOnly: true });
    rowsWhileStopped = (c.prepare("SELECT COUNT(*) AS n FROM raids").get() as any).n;
    c.close();
  });
  const done: any = await removeStaleVolume({ key: "raid:1", uuid: "aa11bb22:cc33dd44:ee55ff66:77889900", confirm: true }, deps);
  assert.equal(done.ok, true);
  assert.equal(done.cameBack, false);
  assert.equal(done.serviceRestarted, true);
  assert.equal(rowsWhileStopped, 2);
  assert.deepEqual(calls.filter((c) => c !== "is-active"), ["stop", "start"]);
  assert.deepEqual(rows("raids").map((x) => [x.id, x.path]), [[2, "/dev/md1"]]);
  const again = await scanStaleVolumes(deps);
  assert.equal(again.ghosts.length, 0);
  await restoreStaleVolume({ backupId: done.backupId, confirm: true }, deps);
  assert.deepEqual(rows("raids").map((x) => [x.id, x.path]), [[1, "/dev/md0"], [2, "/dev/md1"]]);
  assert.deepEqual(calls.filter((c) => c !== "is-active"), ["stop", "start", "stop", "start"]);
});

test("same-uuid guards: ambiguous owner, stale row's own device mounted, service that will not stop", async () => {
  const f = load("same-uuid-md0-md1.json");
  // both rows on the same md path: cannot tell them apart
  const samePath = f.db.raids.map((r: any) => ({ ...r, path: "/dev/md1" }));
  let entries = analyzeRaids(samePath, liveStateFromSnapshot(f.live));
  assert.ok(entries.every((e) => !e.removable));
  assert.ok(entries.every((e) => e.blockers.includes("duplicate_uuid_ambiguous")));
  // no row holds the uuid on its own path: nothing is removable
  entries = analyzeRaids(f.db.raids, liveStateFromSnapshot({ ...f.live, mdByPath: { "/dev/md5": "aa11bb22-cc33-dd44-ee55-ff6677889900" } }));
  assert.ok(entries.every((e) => !e.removable));
  // the stale row's own device is what is mounted: refused
  const mi = f.live.mountinfo.replace("/media/Safe-Storage rw - btrfs /dev/md1", "/media/Safe-Storage rw - btrfs /dev/md0");
  entries = analyzeRaids(f.db.raids, liveStateFromSnapshot({ ...f.live, mdByPath: { ...f.live.mdByPath, "/dev/md0": null }, mountinfo: mi }));
  const stale = entries.find((e) => e.id === 1)!;
  assert.equal(stale.removable, false);
  assert.ok(stale.blockers.includes("mounted") || stale.blockers.includes("md_inactive"));

  const { deps, rows } = setup("same-uuid-md0-md1.json");
  deps.service = async (a) => a === "is-active";
  await assert.rejects(removeStaleVolume({ key: "raid:1", uuid: "aa11bb22:cc33dd44:ee55ff66:77889900", confirm: true }, deps), /could not stop/);
  assert.equal(rows("raids").length, 2);
});

test("removal reports when ZimaOS puts the row back on start", async () => {
  const { deps } = setup("same-uuid-md0-md1.json", undefined, (a, dbPath) => {
    if (a !== "start") return;
    const c = new DatabaseSync(dbPath);
    c.prepare("INSERT INTO raids (id, name, uuid, path, mount_point, members) VALUES (3, 'Safe-Storage', 'aa11bb22:cc33dd44:ee55ff66:77889900', '/dev/md0', '/media/Safe-Storage', '[]')").run();
    c.close();
  });
  const done: any = await removeStaleVolume({ key: "raid:1", uuid: "aa11bb22:cc33dd44:ee55ff66:77889900", confirm: true }, deps);
  assert.equal(done.cameBack, true);
  assert.match(done.warning, /added this entry back/);
});
