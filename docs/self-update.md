# Self-update of the ZimaOS module

ZimaTools can update **itself** from its web dashboard or from an MCP client (Grok, Cursor, Claude…) — no SSH, no PC in the loop.
Only available in the native ZimaOS module (`ZIMATOOLS_RUNTIME=zimaos-module`). With Docker, pull the new image instead.

> **Coming from 0.6.1 or older?** Those versions have no update button. Run the installer once more over SSH
> (`curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash`): it installs the latest
> release over the current one, keeps `/DATA/AppData/zimatools` and only restarts the service. From 0.7.0 on, the button is enough.

## From the web dashboard (0.7.0+)

- **Home** shows a "ZimaTools vX available" banner when a newer published release exists, and the **MCP** menu entry gets a dot. The **MCP** page has a "ZimaTools version" card (installed version, "Up to date" / "vX available", release notes link, **Check now**).
- **Update ZimaTools** opens a confirmation (what happens, ~1 min restart, automatic rollback). On confirm the UI calls `POST /api/self-update/apply {version, confirm:true}`, then polls `/health` every 3 s while the service restarts and reads `lastUpdate` again: it shows success (and reloads the page), **rolled back** (the previous version is running again, with the job message) or failed. After 10 min without an answer it asks you to reload.
- HTTP routes (admin session, static token or ZimaOS token, like every sensitive `/api/*` route; `401` otherwise):

  | Route | What it does |
  |---|---|
  | `GET /api/self-update/check` | Same payload as `zimatools.update_check`. The GitHub answer is cached 10 min (anonymous API limit: 60 req/h); `?refresh=1` forces a new read. `lastUpdate` is always fresh. |
  | `POST /api/self-update/apply` | Body `{version, confirm:true}`; `400` without `confirm === true`. Reads `zimatools.raw.sha256` from the release and passes it as `sha256` to the same `applyUpdate()` as `zimatools.update_apply`: it must match `SHA256SUMS`, then the downloaded image. A release without `zimatools.raw.sha256` falls back to `SHA256SUMS` alone. Refusals return `400 {refused:true, error}`. |

  The logic lives in `apps/mcp/src/lib/selfUpdate.ts`; `apps/mcp/src/lib/selfUpdateHttp.ts` only adds the cache, the published-hash lookup and the HTTP mapping.

## From an MCP client

Two tools:

| Tool | Hints | What it does |
|---|---|---|
| `zimatools.update_check` | read-only | Installed version (`/usr/lib/zimatools/VERSION.json`), latest published `module-v*` release, `updateAvailable`, and **`lastUpdate`** (result of the last job). Changes nothing. |
| `zimatools.update_apply` | **destructive** | `version` + `confirm=true` required. Downloads, verifies, backs up, then starts a detached job that installs, restarts, checks `/health` and **rolls back automatically** on failure. Optional: `sha256` (out-of-band hash, must match the release), `force` (reinstall / go back to an older release). |

Typical agent flow: `update_check` → tell the user what would change → **user agrees** → `update_apply {version, confirm:true}`
→ wait ~1 min (MCP is down while the service restarts) → `update_check` and read `lastUpdate.state`.

## What `update_apply` does

In the service (before anything is touched):

1. Refuses unless `confirm === true`, the runtime is the ZimaOS module, `ZIMATOOLS_SELF_UPDATE` is not `0`, no job is already active, and the target is strictly newer than the installed version (`force=true` to override).
2. Lists the repo's GitHub releases; the target must be a **published** (not draft) `module-v<semver>` release with `zimatools.raw` and `SHA256SUMS`.
3. Downloads `SHA256SUMS` and `zimatools.raw` (size capped at 400 MiB, streamed) into `<data>/update/run-<ts>/` and **verifies the SHA-256**. On mismatch: nothing is installed, the run directory is deleted.
4. **Backs up the installed image** (`/var/lib/extensions/zimatools.raw`) to `<data>/update/backups/<ts>-v<from>/zimatools.raw`, and checks the copy's hash.
5. Copies the updater script **out of the sysext image** to the run directory, then launches it with
   `systemd-run --unit=zimatools-update-<ts> --no-block --collect --property=RuntimeMaxSec=900 --setenv=… /bin/sh updater.sh …`.
   It returns immediately (`scheduled: true`).

In the detached job (`module/rootfs/usr/lib/zimatools/zimatools-update.sh`, its own transient systemd unit, so it survives `systemctl restart zimatools`):

1. Re-checks the SHA-256 of the staged image.
2. `zpkg install --force <run>/zimatools.raw` then `systemctl restart zimatools.service`.
3. Waits up to 90 s for `/health` `ok:true` **and** `VERSION.json` = target (and, for targets ≥ 0.2.1, `/health.version` = target).
4. On any failure → **rollback** (below). On success → removes the staged image, writes `success`.

Every step writes `<data>/update/status.json` atomically: `state` = `scheduled | running | rolling_back | success | failed | rolled_back | rollback_failed`, plus `phase`, `from`, `to`, timestamps, `message`, `backup`, `runDir` (the job log is `<runDir>/job.log`). `update_check` returns it as `lastUpdate`; an active job whose status has not moved for 20 min is flagged `stale` and no longer blocks a new update.

## Rollback

> **Lesson from the first real rollback attempt (2026-12-03).** `zpkg install --force …/zimatools-0.1.0.raw` failed with
> *"module not pass validate"*. ZimaOS's app-management log gives the cause:
> `failed to validate raw file … FATAL ERROR: Extract filename usr/lib/extension-release.d/extension-release.zimatools-0.1.0 can't be resolved`.
> **zpkg derives the module name from the file name**, then looks for `extension-release.<name>` inside the image.
> A copy named `zimatools-0.1.0.raw` is therefore rejected, while the byte-identical `zimatools.raw` is accepted.

So every image given to `zpkg` — staged download, backup, re-downloaded release — is **named exactly `zimatools.raw`**, each in its own directory. Rollback order:

1. Reinstall the **local backup** (`…/backups/<ts>-v<from>/zimatools.raw`), restart, and wait for `/health` + the previous version.
2. If that fails, **re-download the previous release** (`module-v<from>`) from GitHub, verify its SHA-256 against that release's `SHA256SUMS`, install it, restart, check again.
3. If both fail the state is `rollback_failed` (never a fake success). The backup stays on disk; manual recovery:
   `sudo mkdir /tmp/r && sudo cp <backup>/zimatools.raw /tmp/r/ && sudo zpkg install --force /tmp/r/zimatools.raw && sudo systemctl restart zimatools`.

Backups and run directories are pruned to the last 3.

## Privileges (design decision)

How the service runs: `zimatools.service` is `User=root` with no sandboxing (needed for `/var/run/docker.sock` and `nvidia-smi`). `zpkg install` and `systemctl restart` need root too.

Options considered:

| Option | Verdict |
|---|---|
| Non-root service + sudoers/polkit rule for `zpkg`/`systemctl` | Rejected: needs files outside the sysext (`/etc`), which the module deliberately avoids; a broad rule is *more* dangerous than what we have. |
| One-shot unit shipped **inside** the module | Rejected: the sysext is unmounted/re-merged during `zpkg install`, so the unit and its script can vanish mid-update. |
| Call ZimaOS's `/v2/mod_management` API instead of the `zpkg` CLI | Not used: needs a ZimaOS user token the service does not have. |
| **Root service starts a transient systemd unit running a fixed script copied out of the image** | **Chosen.** No new privileged daemon, socket, or sudo rule; the job lives outside the service's cgroup and outside the sysext. |

Hardening of the chosen design:

- Nothing from the MCP caller reaches a shell: `execFile` (no shell), the version is validated as strict semver, the repo comes from `ZIMATOOLS_UPDATE_REPO` (default `bobdivx/zimatools`), URLs are built by the service (never taken from the request).
- Destructive annotation + mandatory `confirm=true` + explicit `version`; MCP access itself already requires OAuth / admin token.
- Integrity: SHA-256 from the release's `SHA256SUMS`, checked twice (service and job); optional out-of-band `sha256` argument. **There is no signature**: trust is "whoever can publish a release on the configured GitHub repo".
- Run/backup directories are `0700`, files `0600`, owned by root.
- Kill switch: `ZIMATOOLS_SELF_UPDATE=0` (e.g. in `/etc/systemd/system/zimatools.service.d/`) disables `update_apply`; `update_check` still works.
- Single job at a time (in-process lock + status file), 15-minute hard limit (`RuntimeMaxSec`).

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `ZIMATOOLS_SELF_UPDATE` | enabled | `0` disables `update_apply` |
| `ZIMATOOLS_UPDATE_REPO` | `bobdivx/zimatools` | GitHub repo providing `module-v*` releases |
| `ZIMATOOLS_SYSEXT_PATH` | `/var/lib/extensions/zimatools.raw` | installed image (backup source) |
| `ZIMATOOLS_DATA_DIR` | `/DATA/AppData/zimatools` | holds `update/` (status, runs, backups) |
| `ZIMATOOLS_ROOT` | module root (`/usr/lib/zimatools`) | where `VERSION.json` lives |
| `GITHUB_TOKEN` | – | optional, only raises the GitHub API rate limit for `update_check` |

## Versions

`/health.version` and the MCP `serverInfo.version` now come from `VERSION.json` (module) or `apps/mcp/package.json` instead of a hard-coded `0.1.0` (`apps/mcp/src/lib/version.ts`).
Modules ≤ 0.2.0 still report `0.1.0` there, so for those the job trusts `VERSION.json` only; from **0.2.1** on it also requires `/health.version` to match (`HEALTH_VERSION_FIXED_FROM`).

## Tests

`pnpm test` covers the HTTP routes (`test/self-update-http.test.ts`: auth, confirm, published hash vs `SHA256SUMS`, cache), version parsing/selection (semver, drafts, pre-releases), SHA-256 parsing/verification, the `update_apply` guard rails (confirm, runtime, downgrade, bad SHA leaves nothing behind, `systemd-run` args) and the real job script with fake `zpkg`/`systemctl`/`curl`: success, SHA mismatch, install failure, unhealthy new version, mis-named backup (the 2026-12-03 incident), re-download fallback, `rollback_failed`.
**Not covered by CI:** a real `systemd-run` + `zpkg` + restart cycle on ZimaOS (see the PR description), and the browser flow of the button (no UI tests).
