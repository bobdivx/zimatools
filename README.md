<p align="center">
  <img src="docs/images/demo.gif" alt="ZimaTools demo: GPU dashboard, apps, GPU page and MCP server on a ZimaCube" width="860" />
</p>

<h1 align="center">ZimaTools</h1>

<p align="center"><strong>Turn your ZimaOS NAS into a local AI server.</strong><br/>
One GPU, shared fairly between your media server, Ollama and your AI agents — plus an MCP server that lets Grok, Cursor or Claude manage your NAS.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="Apache 2.0" /></a>
  <img src="https://img.shields.io/badge/ZimaOS-1.8%2B-0a84ff" alt="ZimaOS 1.8+" />
  <img src="https://img.shields.io/badge/MCP-39_tools-8b5cf6" alt="39 MCP tools" />
  <img src="https://img.shields.io/badge/package-native_sysext_module-22c55e" alt="native module" />
</p>

<p align="center">
  <a href="https://cursor.com/install-mcp?name=zimatools&config=eyJ1cmwiOiJodHRwOi8vemltYW9zLmxvY2FsOjg0ODQvbWNwIn0="><img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Add to Cursor" height="28" /></a>
  <a href="https://insiders.vscode.dev/redirect/mcp/install?name=zimatools&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22http%3A%2F%2Fzimaos.local%3A8484%2Fmcp%22%7D"><img src="https://img.shields.io/badge/VS_Code-Install_ZimaTools-0098FF?logo=visualstudiocode&logoColor=white" alt="Install in VS Code" height="28" /></a>
  <a href="docs/connectors.md"><img src="https://img.shields.io/badge/Works_with-Grok_·_Claude_·_Codex_·_Cursor-8b5cf6" alt="Works with Grok, Claude, Codex, Cursor" height="28" /></a>
</p>

---

## Why ZimaTools?

A ZimaCube with one NVIDIA card quickly becomes a battlefield: Jellyfin/Popcorn transcodes, Ollama loads a 7B model, an agent starts an image job — and somebody runs out of VRAM. ZimaTools sits next to ZimaOS and fixes that:

- 🎛️ **GPU arbiter** — apps *ask* for the GPU (lease with VRAM, priority and TTL). Media playback wins over LLMs, LLMs win over background agents, and nobody crashes on an out-of-memory error.
- 🤖 **MCP server (41 tools)** — files, Docker containers and app updates with rollback, GPU, disk/RAID health, hardware sensors, config backups, self-update and (off by default, admin-enabled) shell commands, exposed over Streamable HTTP with OAuth. Plug it into Grok, Cursor, Claude Desktop/Code or any MCP client.
- 💽 **NAS health** — SMART and RAID status without waking sleeping disks, space per volume, temperatures, top processes and containers, one-click app updates with automatic rollback, Docker config snapshots. See [`docs/nas-health.md`](docs/nas-health.md).
- 📊 **Dashboard** — live GPU/VRAM gauge and graph, who holds the GPU, who waits, running apps, image-update watchdog, Disks and Hardware pages. Opens as a tile on the ZimaOS dashboard.
- 📦 **Native ZimaOS module** — a single `zimatools.raw` systemd-sysext image (like ZimaOS-Terminal or ZimaScope). No Docker app, survives reboots, self-healing watchdog.

> Running in production on a ZimaCube (ZimaOS 1.8, NVIDIA RTX A2000) since December 2026.

<p align="center">
  <img src="docs/images/dashboard-home.png" alt="Home: GPU at a glance" width="420" />
  <img src="docs/images/dashboard-apps.png" alt="Apps: sorted, with logos" width="420" />
</p>
<p align="center">
  <img src="docs/images/dashboard-home-mobile.png" alt="Mobile home" width="200" />
  <img src="docs/images/dashboard-apps-mobile.png" alt="Mobile apps" width="200" />
  <img src="docs/images/dashboard-mcp.png" alt="MCP server page" width="420" />
</p>
<sub>Real screenshots from a ZimaCube. The UI is in English by default and switches to French (EN/FR toggle or browser language).</sub>

## Install on ZimaOS (one command)

SSH into your NAS, then:

```bash
curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash
```

The script downloads the latest module release, checks its SHA-256, installs it with `zpkg` and starts the service. Then open `http://<your-nas>:8484` (or the **ZimaTools** tile on the ZimaOS dashboard).

Releases are published on [GitHub](https://github.com/bobdivx/zimatools/releases/latest) (`module-v*`, with `zimatools.raw` and its SHA-256). To install an image you built yourself (see [Build from source](#build-from-source)): `sudo ./install.sh --file module/artifacts/zimatools.raw`.

| What | Where |
|---|---|
| Dashboard | `http://<nas>:8484` |
| MCP endpoint | `http://<nas>:8484/mcp` |
| ZimaOS gateway route | `http://<nas>:90/v2/zimatools` (port of your ZimaOS gateway) |
| Admin password and static MCP token | `/DATA/AppData/zimatools/secrets.env` (generated on first start, root only) |
| Optional settings | `/DATA/AppData/zimatools/zimatools.env` (e.g. `PUBLIC_BASE_URL=https://zimatools.example.com`) |
| Uninstall (keeps data) | `curl -fsSL …/install.sh \| sudo bash -s -- --uninstall` |

### Update ZimaTools

- **From the dashboard (0.7.0 and later):** when a new release is out, the Home page shows a "ZimaTools vX available" banner (and a dot on **MCP** in the menu). Click **Update ZimaTools** and confirm. ZimaTools downloads the release, checks its SHA-256, backs up the installed version, restarts (about 1 min, the NAS and your apps keep running) and rolls back automatically if the new version does not start. The **MCP** page shows the installed version and a **Check now** button.
- **From 0.6.1 or older:** the button does not exist yet, so run the install command once more over SSH. It installs the latest release over the current one, keeps your data and only restarts the ZimaTools service:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash
  ```

- **From an AI client:** `zimatools.update_check` then `zimatools.update_apply` (see [`docs/self-update.md`](docs/self-update.md)).

Prefer Docker / CasaOS? The original compose install still works: see [docs/docker-install.md](docs/docker-install.md).

## Connect your AI (MCP)

One-click and copy-paste setup for **Grok / Grok Bot, Grok Build, Claude (Code, Desktop, claude.ai), Cursor, VS Code, Codex** and any MCP client: **[docs/connectors.md](docs/connectors.md)**. The badges above install the default LAN address `http://zimaos.local:8484/mcp`; change it in the client if your NAS has another name.

ZimaTools speaks MCP over **Streamable HTTP** at `/mcp`. Two ways to authenticate:

- **OAuth 2.1** (dynamic client registration) — for Grok and other remote connectors. Requires a public HTTPS URL (Cloudflare Tunnel, reverse proxy…) set as `PUBLIC_BASE_URL`.
- **Static Bearer token** — `ZIMATOOLS_MCP_TOKEN` from `secrets.env`, ideal on your LAN.

**Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "zimatools": {
      "url": "http://<nas>:8484/mcp",
      "headers": { "Authorization": "Bearer <ZIMATOOLS_MCP_TOKEN>" }
    }
  }
}
```

**Claude Code**:

```bash
claude mcp add --transport http zimatools http://<nas>:8484/mcp \
  --header "Authorization: Bearer <ZIMATOOLS_MCP_TOKEN>"
```

**Claude Desktop / any stdio-only client** — bridge with `mcp-remote`:

```json
{ "mcpServers": { "zimatools": { "command": "npx", "args": ["-y", "mcp-remote", "http://<nas>:8484/mcp", "--header", "Authorization: Bearer <ZIMATOOLS_MCP_TOKEN>"] } } }
```

**Grok** — add a custom connector with the URL `https://<your-public-host>/mcp`; Grok registers itself through OAuth and you approve it with the ZimaTools admin password.

`GET /mcp` in a browser shows a setup page with copy-paste snippets.

### The 41 tools

| Area | Tools |
|---|---|
| GPU | `gpu.status`, `gpu.acquire`, `gpu.release`, `gpu.queue_list`, `gpu.set_priority` |
| Docker | `list_docker_containers_zimaos`, `get_docker_container_info_zimaos`, `get_docker_container_logs_zimaos`, `start_…`, `stop_…`, `restart_docker_container_zimaos` |
| App groups | `apps.groups` (read-only) — containers grouped into apps, see [`docs/app-groups.md`](docs/app-groups.md) |
| App updates | `apps.update_check` (read-only), `apps.update_apply` (destructive, `confirm=true`, automatic rollback) |
| Config backup | `docker_config.backup`, `docker_config.list_backups` (read-only), `docker_config.restore` (dry-run by default, `confirm=true` to apply) |
| Disks | `disks.health`, `disks.smart`, `disks.raid`, `disks.power_state`, `disks.usage`, `disks.alerts` (all read-only) |
| Ghost volumes | `storage.stale_volumes` (read-only), `storage.stale_volume_remove` (preview, then `confirm=true` after a backup; restorable) — see [docs/stale-volumes.md](docs/stale-volumes.md) |
| Hardware | `hardware.info`, `hardware.sensors`, `hardware.top_processes`, `hardware.top_containers` (all read-only) |
| Self-update | `zimatools.update_check` (read-only), `zimatools.update_apply` (destructive, needs `confirm=true`) — also available as the **Update ZimaTools** button in the dashboard; see [`docs/self-update.md`](docs/self-update.md) |
| Commands | `system.exec` (destructive; **off by default**, only the admin can enable it from the dashboard; `confirm=true`, optional root, timeout, deny list, audit log), `system.exec_status` (read-only) — see [`docs/system-exec.md`](docs/system-exec.md) |
| Files | `list_allowed_directories_zimaos`, `list_directory_zimaos`, `read_file_from_zimaos`, `search_file_zimaos`, `get_file_info_zimaos` (read-only); `write_file_zimaos`, `edit_file_zimaos`, `create_directory_zimaos` (**off by default**, admin enables writing from the dashboard) — see [`docs/fs-tools.md`](docs/fs-tools.md) |

File tools read the NAS disk directly, confined to allowed roots (default `/media` and `/DATA`), with no ZimaOS token; writing is **off by default** and only the admin can enable it from the dashboard — see [`docs/fs-tools.md`](docs/fs-tools.md). Docker tools use the local Docker socket. Disk, RAID, hardware, update and backup tools are documented in [`docs/nas-health.md`](docs/nas-health.md).

## The GPU arbiter in 60 seconds

<p align="center"><img src="docs/images/dashboard-gpu.png" alt="GPU page" width="640" /></p>

- A client **acquires a lease**: `client`, optional `vramMiB`, `ttlSeconds`, `exclusive`.
- Default priorities: `popcorn` (media) **100** › `movies` **75** › `ollama` **50** › `agents` **25** — change them at runtime with `gpu.set_priority` or `POST /api/gpu/priority`.
- **ZimaOS Movies** has no acquire/release hook: ZimaTools *detects* it through `nvidia-smi` and the lower priorities leave it VRAM and wait ([details](docs/gpu-movies.md)).
- Priority ≥ 100 is **exclusive** (whole GPU). Lower priorities share VRAM as long as it fits.
- A higher-priority request **preempts** lower leases; the others wait in a **queue** (ordered by priority, then arrival).
- Leases expire (TTL), can be released explicitly, and every change is streamed as Server-Sent Events.
- No NVIDIA card? The arbiter still works with a virtual capacity, so you can test anywhere.

```bash
# Ask for 4 GB of VRAM for Ollama, wait up to 2 minutes if the GPU is busy
curl -s -X POST http://<nas>:8484/api/gpu/acquire \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"client":"ollama","vramMiB":4096,"ttlSeconds":3600,"wait":true}'

curl -s -X POST http://<nas>:8484/api/gpu/release \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"client":"ollama"}'

curl -N http://<nas>:8484/api/gpu/events -H "Authorization: Bearer $TOKEN"   # live events
```

A full walkthrough (Jellyfin/Popcorn + Ollama + agents on one card) is in the tutorial:
**[Turn your ZimaCube into a local AI server](docs/tutorial-local-ai-server.md)**.

## Roadmap to ZimaOS 2.0

ZimaOS 2.0 announces open APIs, a public zpkg spec and build system, the Hana local-first assistant, Agent App templates and custom widgets. ZimaTools is built to follow:

- [x] Native sysext module installed with `zpkg`, gateway route, dashboard tile, boot watchdog
- [x] ZimaOS session login (ZimaOS user token validated against the system API)
- [x] One-line installer and release pipeline (`module-v*` tags)
- [ ] Align the manifest/packaging with the official **zpkg spec** as soon as it is published ([readiness notes](docs/zimaos-2.0-readiness.md))
- [ ] **GPU widget** for the ZimaOS dashboard (custom widgets API)
- [ ] **Agent App / Hana template**: "GPU-aware local AI" skills on top of the MCP tools ([draft](docs/agent-app.md))
- [ ] Listing in the ZimaOS **Mod-Store**
- [ ] ARM64 build

## Build from source

Requirements: Node.js 22, pnpm 10 (`corepack enable`), `squashfs-tools`, `xz-utils`.

```bash
git clone https://github.com/bobdivx/zimatools.git && cd zimatools
pnpm install && pnpm -r build
module/build.sh            # -> module/artifacts/zimatools.raw (+ .sha256)
module/test/smoke.sh       # end-to-end smoke test without ZimaOS
pnpm test                  # unit tests
```

Local development (UI with a mock API): `pnpm dev:mcp` and `pnpm dev:web`. Module internals: [module/README.md](module/README.md).

## Architecture

One Node.js process (Node 22 embedded in the image):

```
:8484  web UI + reverse proxy ──► /api  → REST (Hono)        127.0.0.1:8766
                               └─► /mcp  → MCP OAuth gateway  127.0.0.1:8765 → MCP server 127.0.0.1:8767
GPU arbiter ── nvidia-smi        Docker ── /var/run/docker.sock        Files ── ZimaOS API
```

```
apps/mcp/   MCP server, REST API, GPU arbiter, OAuth
apps/web/   Astro + Preact + Tailwind dashboard
module/     ZimaOS sysext packaging (build, systemd units, tile, watchdog, smoke test)
docs/       tutorial, Docker install, ZimaOS 2.0 notes
```

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Tested on your hardware (other GPUs, ZimaBoard, ZimaBlade)? Please open an issue with the result.

## Credits & license

Started from IceWhale's [ZimaOS-MCP](https://github.com/IceWhaleTech/ZimaOS-MCP) prototype (history preserved). Licensed under the [Apache License 2.0](LICENSE) — see [NOTICE](NOTICE).
