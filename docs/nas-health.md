# NAS health: disks, hardware, app updates and config backups

This release adds four groups of tools. They are exposed through MCP, through the REST API (`/api/*`, admin session or bearer token), and on the **Disks**, **Hardware** and **Apps** pages of the dashboard.

| Group | MCP tools | Writes to the NAS? |
|---|---|---|
| Disks & RAID | `disks.health`, `disks.smart`, `disks.raid`, `disks.power_state`, `disks.usage`, `disks.alerts` | No (read-only) |
| Ghost volumes | `storage.stale_volumes`, `storage.stale_volume_remove` | Only one orphan row of the ZimaOS storage database, after preview + backup + `confirm=true` ([details](stale-volumes.md)) |
| Hardware | `hardware.info`, `hardware.sensors`, `hardware.top_processes`, `hardware.top_containers` | No (read-only) |
| App updates | `apps.update_check` (read-only), `apps.update_apply` (destructive, `confirm=true`) | Yes, only with `confirm=true` |
| Config backup | `docker_config.backup`, `docker_config.list_backups`, `docker_config.restore` (dry-run unless `confirm=true`) | Backup: data folder only. Restore: only with `confirm=true` |

Everything runs on the host as the ZimaOS module (root, `docker.sock`). In the Docker image the host tools (`smartctl`, `mdadm`, `hdparm`, `dmidecode`) are usually missing: the tools then say so instead of failing.

## Disks & RAID

Sources, all read-only: `lsblk -J -b`, `hdparm -C`, `smartctl -j -a -n standby`, `/proc/mdstat`, `mdadm --detail`, `df -P -B1`.

- **Sleeping disks are never woken.** The spin state is read with `hdparm -C` (does not spin up a drive). When it reports `standby`/`sleeping`, `smartctl` is not called at all; `-n standby` is a second safety net. The disk shows *Sleeping — not woken* and keeps its last values out of the alerts.
- SMART results are cached for 5 minutes (`ZIMATOOLS_SMART_CACHE_SEC`), the whole report for 30 seconds, and the Disks page only polls while it is visible. Note that on some drive models any SMART query on an *active* disk counts as activity and can delay its spin-down timer.
- **USB bridges**: when `smartctl` cannot identify the device behind a USB enclosure it is retried with `-d sat`; if that fails too, the disk is listed with the reason (*device type not detected*).
- **Missing binary**: `smartctl`, `hdparm` or `mdadm` not installed → the disk list, RAID (from `/proc/mdstat`) and space still work; an info alert explains what is missing.
- Serial numbers are masked (last 4 characters only); WWN and UUIDs are never returned.
- No tool can write, format, trim, test or change the power settings of a disk.

### Alerts and thresholds

`disks.alerts` (and the banner of the Disks page) lists problems by severity:

| Check | Warning | Critical | Environment variable |
|---|---|---|---|
| HDD temperature (°C) | 50 | 60 | `ZIMATOOLS_ALERT_HDD_TEMP_WARN` / `_CRIT` |
| SSD / NVMe temperature (°C) | 70 | 80 | `ZIMATOOLS_ALERT_SSD_TEMP_WARN` / `_CRIT` |
| Reallocated sectors | 1 | 50 | `ZIMATOOLS_ALERT_REALLOCATED_WARN` / `_CRIT` |
| Pending sectors | 1 | 10 | `ZIMATOOLS_ALERT_PENDING_WARN` / `_CRIT` |
| NVMe percentage used | 80 | 95 | `ZIMATOOLS_ALERT_NVME_WEAR_WARN` / `_CRIT` |
| Space used per mount (%) | 85 | 95 | `ZIMATOOLS_ALERT_SPACE_WARN` / `_CRIT` |

Always critical: SMART overall-health *failed*, NVMe critical-warning flags, spare below threshold, a RAID array that is degraded or has a failed / missing member, an inactive array. A rebuild/resync/check in progress is reported with its percentage and ETA.

REST: `GET /api/disks` (`?refresh=1` skips the 30 s cache), `GET /api/disks/{device}/smart` (full attributes).

## Hardware

Read-only: `/proc/cpuinfo`, `/proc/stat`, `/proc/meminfo`, `/sys/class/dmi/id` (vendor, board, BIOS — no serial or UUID), `dmidecode -t processor -t memory` (RAM modules, when available), `/sys/class/hwmon` (temperatures and fans), `nvidia-smi` and the `amdgpu` sysfs files (`gpu_busy_percent`, `mem_info_vram_*`, hwmon) for AMD cards.

- Fans are **read only**: ZimaTools never writes a PWM value. The ZimaCube exposes no fan sensor; the page says so.
- `hardware.top_processes` samples `/proc/<pid>/stat` twice (1 s apart by default) and returns the process name, user, CPU %, RSS and the container it belongs to (from its cgroup). The command line is never returned, because it can contain secrets.
- `hardware.top_containers` uses the Docker stats API (same formula as `docker stats`).

REST: `GET /api/hardware`, `GET /api/hardware/processes?sort=cpu|memory`, `GET /api/hardware/containers?sort=cpu|memory`.

## App updates with rollback

`apps.update_check` compares, for every container, the digest of its tag on the registry (a `HEAD` on the manifest, anonymous token when the registry asks for one — nothing is pulled and it does not count against Docker Hub pull limits) with the local `RepoDigests`.

| State | Meaning |
|---|---|
| `update_available` | The registry has a newer image. `pulledNotApplied` = the newer image is already pulled but the container still runs the old one. |
| `up_to_date` | Same digest. |
| `untracked` | Local build or bare image id (DevForge/Coolify apps, …). |
| `pinned` | The reference contains a digest (`image:tag@sha256:…`): never updated. |
| `error` | Registry unreachable, private registry without credentials, … |

The dashboard shows an *update* badge on the app tiles and an **Update now** button (with a confirmation dialog).

`apps.update_apply` (`confirm=true` required) runs a background job:

1. Saves the full `docker inspect` of the container to `<data>/app-updates/backups/<name>/<timestamp>.json` and tags the current image `zimatools-rollback/<name>:<timestamp>`.
2. Pulls the tag. Same image → `up_to_date`, nothing else happens.
3. Renames the old container `<name>-zt-old-<timestamp>` and stops it, then creates the new one with the same settings (image defaults such as `ENV`/`CMD` come from the new image, like Watchtower), reconnects its networks and starts it.
4. Verifies it: Docker healthcheck `healthy` if the image has one, otherwise *running without restarting* for 20 s (120 s timeout).
5. Success → the old container is removed (its volumes are kept). Failure → the new container is removed and the old one is renamed back and restarted (`rolled_back`; `rollback_failed` if even that fails, with the backup path to recover by hand). The last log lines of the failed container are kept in the job.

Poll the job with `apps.update_apply` + `job_id`, or `GET /api/apps/updates/jobs/{id}`.

### Protected apps

Never updated by ZimaTools (refused by `apps.update_apply`, skipped by the automatic watchdog):

```
ollama, popcornn-server, zimatools*, devforge*
```

The list is stored in `<data>/app-updates.json` and can be changed with `PUT /api/apps/updates/protection {"patterns":["ollama","myapp*"]}`; `ZIMATOOLS_UPDATE_PROTECT` (comma-separated globs) is always added on top.

REST: `GET /api/apps/updates`, `POST /api/apps/updates/check`, `POST /api/apps/{name}/update {"confirm":true}`.

## Docker configuration backup & restore

`docker_config.backup` writes a snapshot to `<data>/config-backups/<YYYYMMDD-HHMMSSZ>/` (directory `0700`, files `0600`, because environment variables can contain secrets):

- `manifest.json` — date, ZimaTools and Docker versions, host, image digests;
- `containers/<name>.json` — the full `docker inspect`;
- `compose/<project>/…` — the compose files the container was created from (`com.docker.compose.project.config_files`, the CasaOS/ZimaOS app store copy in `/var/lib/casaos/apps/<project>/`) and the project's `.env`;
- `rebuilt-compose.yml` — a compose file rebuilt from `docker inspect` for every container, including those started without compose. Useful to move apps to another machine.

`docker_config.list_backups` lists them. Snapshots are never pruned automatically.

`docker_config.restore`:

- **dry-run by default**: per app, whether the container still exists and a unified diff of the compose files and of the container settings, secrets masked;
- `dry_run=false` + `confirm=true`: writes the saved compose files back (the current file is kept as `<file>.zimatools-<timestamp>.bak`); `compose_up=true` also runs `docker compose -p <project> up -d` (skipped for protected apps); `recreate_missing=true` recreates containers that no longer exist and had no compose file. Existing non-compose containers are never replaced;
- `target_dir=/DATA/…` exports the snapshot (manifest, compose files, rebuilt compose) to an empty folder under `/DATA`, `/media`, `/mnt` or the data folder, to copy to another NAS.

The Apps page shows the snapshots, a **Back up now** button and a *Compare with now* preview (dry-run). Applying a restore is only possible through the MCP tool or the API.

REST: `GET /api/config-backups`, `POST /api/config-backups`, `POST /api/config-backups/{id}/restore` (`dryRun` defaults to `true`).
