# Ghost volumes (ZimaOS 1.8+)

**Symptom.** After a RAID failed and was recreated, the ZimaOS Storage page shows two volumes with the same name. The old one cannot be deleted from the UI.

**Cause.** ZimaOS keeps its list of volumes in a small database owned by `zimaos-local-storage`:

| What | Where (ZimaOS 1.8.0, checked on a ZimaCube) |
|---|---|
| Database file | `DBPath` from `/etc/casaos/local-storage.conf` (`/var/lib/casaos/db`) + `local-storage.db` |
| RAID volumes | table `raids`: `id`, `name`, `uuid` (md array UUID), `path` (`/dev/mdX`), `mount_point`, `members` (JSON with disk serials), … |
| Single-disk volumes | table `o_disk`: `id`, `uuid` (filesystem UUID), `mount_point`, `is_deleted` |
| md arrays | assembled by ZimaOS itself: no `mdadm.conf`, no `fstab` entry |

Two kinds of leftover rows are handled:

- **Recreated array**: the new array gets a **new md UUID** and a new row, but the old row can remain.
- **Same UUID, new md number** (seen on 1.8.x): the same array comes back as `/dev/md1` after a reboot and ZimaOS adds a second row with the **same** UUID. The old `/dev/md0` row shows *Disks missed*, *Format and Break* answers *Failed to disable: Precheck failed*, and Files may show an empty volume. ZimaTools 0.6.0 treated both rows as live and showed nothing; 0.6.1 detects it: the only row whose md device carries the UUID right now is the real one, the others are stale duplicates. If two rows share both the UUID and the md path, nothing is removable. The official API deletes a RAID **by device path** (`DELETE /v2/local_storage/raid?path=/dev/mdX`). The old and new arrays often share that path, so the UI either refuses or would target the live array.

## What ZimaTools does

Disks page → **Ghost volumes**, or the MCP tools `storage.stale_volumes` / `storage.stale_volume_remove`.

1. **Detect** (read-only). Each row of `raids` and `o_disk` is compared with the live system: assembled md arrays (`/sys/block/md*/md/uuid`), `/dev/disk/by-uuid`, `/proc/self/mountinfo`, and the RAID superblock UUID of every disk (`lsblk`). The scan reads kernel and udev data only and never wakes a sleeping disk. An entry is a **ghost** when its UUID no longer exists, it is not mounted by its own device, and none of its disks still carries that array.
2. **Preview** shows the exact row and the SQL statement.
3. **Remove** (needs explicit confirmation). The live system is checked again, then ZimaTools:
   - makes a consistent copy of `local-storage.db` (`VACUUM INTO`) plus a `manifest.json` with the row, in `/DATA/AppData/zimatools/storage-backups/<id>/` (mode 0600);
   - stops `zimaos-local-storage` (it keeps RAID state in memory and writes it back, which can recreate a deleted row), then deletes **only that row**, by `id`, `uuid` **and** md `path`, inside a transaction that rolls back unless exactly one row changes. Single-disk entries are not deleted: they get ZimaOS's own `is_deleted = 1` flag;
   - starts `zimaos-local-storage` again and checks that the row did not come back (reported as a warning if it did).
4. **Restore** puts the saved row back. It refuses if another volume now uses that id; the full database copy is kept anyway.

### Hard refusals

Removal is refused if any of these is true:
- the volume is mounted by its own device;
- its UUID is present;
- a connected disk still carries this array's superblock (for example, an array that is simply not assembled);
- a connected member disk has no recognisable signature;
- the mount source cannot be identified;
- the live scan failed;
- the database schema is unknown.

### What it never does

It never runs `mdadm`, mounts or unmounts anything, writes to a disk, or touches a file on your volumes. Your data is not affected: only the leftover entry in ZimaOS's list goes away.

## Limits (read before removing)

- **If the disks of that volume are only disconnected** (an enclosure switched off, a cable unplugged), the entry also looks like a ghost. Reconnect them first. Removal is restorable, but do not remove a volume you still expect to come back.
- ZimaOS 1.8.1 also re-imports volumes at startup from mdadm and from a `.zimaos_storage.json` file it writes at the root of each volume, unless that file marks the volume as deleted. ZimaTools never writes that file. A stale duplicate is not re-imported because its UUID already belongs to the live row; a volume whose disks are still connected may come back, and the result then says so.
- Reload the Storage page after the removal (the service is restarted by ZimaTools).
- This works on the database layout of ZimaOS 1.8.x. On any other layout ZimaTools shows nothing and changes nothing.
- It requires the ZimaTools **module** install (it runs on the host). The Docker install cannot see the ZimaOS database, and the card reports that.
- Tested with unit tests on a real ZimaOS 1.8.0 database layout and a recreated-RAID-0 fixture. The removal itself has not yet been run on a NAS that had the duplicate.

## Manual rollback

If anything looks wrong, use Restore in the card (or `storage.stale_volume_remove` with `restore_backup_id` and `confirm=true`). Restore also stops and restarts `zimaos-local-storage`. As a last resort, stop `zimaos-local-storage`, copy `storage-backups/<id>/local-storage.db` back to `/var/lib/casaos/db/local-storage.db`, and start the service again.

## Credits

Thanks to Memz (IceWhale Discord community helper) for diagnosing the duplicate RAID rows sharing the same UUID in local-storage.db, and to The Count of Sesame Street and Porus for reporting it.
