# system.exec — run commands on the NAS from an AI agent

`system.exec` lets an MCP client (Grok, Cursor, Claude…) run a shell command on the ZimaOS host, optionally as **root**.
Typical use: install a native ZimaOS app (`curl -fsSL https://tools.zimaos.com/install-movies.sh | sudo bash`), read a
systemd journal, check a service.

> ⚠️ ZimaTools is often reachable from the internet. When this tool is on, **anyone holding a valid MCP token can run
> commands as root on your NAS**. It is **off by default**. Turn it on only while you need it, then turn it off.
> The deny list below is a guard rail against known mistakes, **not a sandbox**.

## Tools

| Tool | What it does |
|---|---|
| `system.exec` | `command` (run with `bash -c`), `confirm` (must be `true`), `root` (default `false`), `timeoutSec` (default 120, max 900), `cwd` (absolute), `background` (return a job id at once). |
| `system.exec_status` | With `jobId`: status (`running`, `ok`, `failed`, `timeout`, `lost`), exit code, duration, output. Without: whether the tool is enabled, last jobs. Read-only. |

Agents must only set `confirm: true` after the user agreed to that exact command.
For anything longer than ~60 s, use `background: true` and poll `system.exec_status` (MCP clients time out long calls).

## Turning it on (admin only)

1. Open the ZimaTools dashboard and log in as admin (admin password, or the ZimaOS tile session).
2. **MCP** page → **Commands on the NAS** → **Enable…**, tick "I understand…", then **Enable system.exec**.
3. When you are done: **Disable**.

Why an agent cannot switch it on by itself:

- The setting can only be changed by `PUT /api/system/exec/settings` **with the dashboard admin session cookie**.
  MCP OAuth tokens and the static API token can read it but get **403**. No MCP tool changes it.
- The setting file (`<data>/system-exec/settings.json`, i.e. `/DATA/AppData/zimatools/system-exec/` on the module) is
  **signed** (HMAC) with a key derived from `ZIMATOOLS_ADMIN_PASSWORD`. A file written by hand or by another tool, or a
  changed admin password, means **off** (the dashboard says so). Without an admin password it cannot be enabled at all.
- `ZIMATOOLS_SYSTEM_EXEC=off` in the service environment locks it off whatever the file says.

## Guard rails

- **confirm=true** required on every call.
- **Unprivileged by default**: without `root: true` the command runs as `nobody` (uid 65534). `root: true` is refused
  when ZimaTools itself does not run as root (Docker runtime).
- **Clean environment**: the command gets only `PATH`, `HOME`, `LANG`, `TERM` — never ZimaTools' own variables
  (admin password, tokens).
- **Timeout**: 120 s by default, 900 s max; the whole process group gets SIGTERM, then SIGKILL 5 s later.
- **Bounded output**: 64 KiB per stream (first and last 32 KiB, with a "bytes truncated" marker).
- **Masking** (best effort) in outputs and in the audit log: `Bearer …`, `password=…`/`token=…`/`api_key=…`, URL credentials,
  GitHub/OpenAI/Slack/AWS token formats, private keys, and the values of ZimaTools' secret environment variables.
- **Deny list** (regular expressions, case-insensitive, matched on the command with quotes removed). Defaults:
  - `docker|podman|nerdctl` + `stop|kill|rm|rmi|restart|pause|update|rename|down|commit` + `ollama|popcornn-server`
  - `chmod … /tmp` (on `/tmp` itself; `/tmp/file` is fine)
  - `rm -rf /`, `mkfs`

  Editable from the dashboard (admin session). It is easy to get around on purpose (scripts, variables, `base64`…):
  it stops honest mistakes, not an attacker. A false positive (e.g. `docker logs popcornn-server | grep restart`) is
  refused; rephrase or adjust the list.
- **Audit log**: every call, including refusals and setting changes, is appended to
  `<data>/system-exec/audit.jsonl` (who, when, command, root, cwd, exit code, signal, duration, refusal reason) and shown in
  the dashboard. "Who" is `mcp` for tool calls (the MCP framework does not pass the OAuth client to tools) and
  `admin (dashboard)` for setting changes. The file keeps the last 2,000 lines once it passes 2 MB.
- **Jobs** are kept in `<data>/system-exec/jobs/` (last 50). A job that was running when ZimaTools restarted is reported `lost`
  (the command was killed with the service).

## HTTP API (dashboard)

| Route | Auth |
|---|---|
| `GET /api/system/exec/settings` | admin session or token (read) |
| `PUT /api/system/exec/settings` `{enabled, confirm, denyPatterns}` | **admin session cookie only** |
| `GET /api/system/exec/audit?limit=` | admin session or token |
| `GET /api/system/exec/jobs`, `GET /api/system/exec/jobs/:id` | admin session or token |

There is no HTTP route that runs a command: execution goes through MCP only.

## Example: install ZimaOS Movies

```json
{ "name": "system.exec", "arguments": {
  "command": "curl -fsSL https://tools.zimaos.com/install-movies.sh | bash",
  "root": true, "confirm": true, "background": true, "timeoutSec": 900 } }
```

Then `system.exec_status` with the returned `id` until `status` is `ok`.
