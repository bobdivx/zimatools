# File tools (`*_zimaos`)

ZimaTools' file tools read the NAS disk **directly**. They no longer call the ZimaOS files API and no longer
need `ZIMAOS_API_TOKEN`.

## Why

- ZimaOS 1.8 no longer exposes the routes the old tools called (`/v1/files`, `/v1/search`, `/v1/storage`,
  `/v1/folder`: 404 at the gateway; files moved to `/v2_1/files` and `/v3/file`).
- Those routes needed a ZimaOS **session** token, obtained by logging in with the user's password, which expires.
  A static `ZIMAOS_API_TOKEN` could never stay valid.
- The ZimaTools module runs as root on the NAS, so it can read the disk itself, with its own guard rails.

The Docker tools (`*_docker_*_zimaos`) were already on the local Docker socket (`ZIMATOOLS_DOCKER_MODE=sock`);
the unused `/v2/apps` client was removed with `lib/getAxios.ts`.

## Tools

| Tool | Access | Notes |
|---|---|---|
| `list_allowed_directories_zimaos` | read | roots, whether they exist, whether writing is on |
| `get_file_info_zimaos` | read | type, size, permissions, uid/gid, dates, entry count, symlink target |
| `list_directory_zimaos` | read | directories first, `[DIR]` / `[FILE]` / `[LINK]`, 500 entries (max 2000) |
| `read_file_from_zimaos` | read | UTF-8 text, 256 KiB by default, `max_bytes` up to 2 MiB, `offset` to page; binary files are reported, not dumped |
| `search_file_zimaos` | read | name contains the term (case-insensitive); `search_content=true` also searches text files ≤ 1 MiB; `dir_path`; 100 results (max 1000), depth 16, 15 s; symlinks not followed |
| `write_file_zimaos` | **write** | create or overwrite (atomic, permissions kept), `create_dirs`, max 5 MiB |
| `edit_file_zimaos` | **write** | exact `old_text` → `new_text` (unique unless `replace_all`), or full `content` |
| `create_directory_zimaos` | **write** | `mkdir -p`, succeeds if it exists |

Errors come back as JSON: `{"ok": false, "reason": "outside_roots" | "symlink_escape" | "denied" | "write_disabled" | ..., "message": ...}`.

## Confinement

- **Allowed roots**: `/media` and `/DATA` by default. Set `ZIMATOOLS_FS_ROOTS` (`:` or `,` separated, absolute
  paths; `/` is ignored) in `/DATA/AppData/zimatools/zimatools.env` (module) or the container environment (Docker).
- Paths must be absolute. Every path is resolved with `realpath`, following symbolic links, and must stay inside
  a root. `..` and symlinks pointing outside are refused (`symlink_escape`). For a path that does not exist yet,
  the nearest existing parent is resolved. A dangling symlink as the target is refused.
- **Always out of reach**: ZimaTools' own data dir (`ZIMATOOLS_DATA_DIR`, which holds `secrets.env` and OAuth),
  every sibling whose name starts with `zimatools` (old runtime dirs, migration backups that contain secrets),
  and anything listed in `ZIMATOOLS_FS_DENY`. Hidden from listings and searches too.
- **Reading covers everything else under the roots**, including other apps' configuration in `/DATA/AppData`,
  which can contain passwords. Narrow `ZIMATOOLS_FS_ROOTS` (for example `/media` only) or add `ZIMATOOLS_FS_DENY`
  if MCP clients should not see it.

## Writing: off by default, admin only

- `write_file_zimaos`, `edit_file_zimaos` and `create_directory_zimaos` refuse with `write_disabled` until the admin
  turns writing on in the dashboard: **MCP page > Files on the NAS > Enable…** (confirmation checkbox).
- Same mechanism as `system.exec`: the setting (`<data>/fs-tools/settings.json`) is signed with a key derived
  from `ZIMATOOLS_ADMIN_PASSWORD`. A file edited by hand, or a changed admin password, means writing is off.
  The route `PUT /api/fs/settings` accepts only the dashboard admin session: MCP and API Bearer tokens get **403**.
- `ZIMATOOLS_FS_WRITE=off` locks writing off whatever the saved setting says.
- Every write, edit, directory creation, refusal and settings change is appended to `<data>/fs-tools/audit.jsonl`
  (0600, rotated at 2 MiB), shown in the dashboard as the **Write log**. File contents are never logged.

## HTTP API (dashboard)

| Route | Who | |
|---|---|---|
| `GET /api/fs/settings` | any authenticated client | roots, `writeEnabled`, `locked`, `tampered`, `canEdit`, limits |
| `PUT /api/fs/settings` | admin session only | `{"writeEnabled": true, "confirm": true}` / `{"writeEnabled": false}` |
| `GET /api/fs/audit?limit=` | any authenticated client | newest first |

## Docker runtime

The container only sees what you mount. Mount the folders to expose (read-only is enough unless you plan to
enable writing), e.g. `- /media:/media:ro` and `- /DATA:/DATA:ro`; see `docker-compose.yml`.
