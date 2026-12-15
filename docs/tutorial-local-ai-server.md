# Turn your ZimaCube into a local AI server

*Share one GPU between Jellyfin/Popcorn, Ollama and your AI agents with ZimaTools + MCP.*

**Time:** ~30 minutes · **Level:** intermediate (SSH, curl) · **Tested on:** ZimaCube, ZimaOS 1.8, NVIDIA RTX A2000 6 GB

---

## What you will build

By the end of this tutorial your NAS will:

1. run **Ollama** (local LLMs) and your **media server** on the *same* NVIDIA card without out-of-memory crashes;
2. give the GPU to **media playback first**, LLMs second, background agents last — automatically;
3. let **Grok, Cursor or Claude** inspect and manage the NAS (containers, files, GPU) through **MCP**.

```
             ┌──────────────── ZimaTools GPU arbiter ────────────────┐
 Popcorn  ──►│ priority 100 · exclusive · preempts everyone          │
 Jellyfin ──►│ (via webhook hook, step 4)                            │──► NVIDIA GPU
 Ollama   ──►│ priority 50  · shares VRAM (e.g. 4 GB lease)          │
 Agents   ──►│ priority 25  · queue, wait, TTL                       │
             └───────────────────────────────────────────────────────┘
```

## Why you need an arbiter

A 6–12 GB consumer/workstation GPU cannot hold a 4K transcode, a 7B model and a Stable Diffusion job at once. Without coordination the last process to allocate memory crashes (or worse, the transcode stutters while you watch a movie). ZimaTools adds a tiny **lease protocol**: before using the GPU, a client asks for it; ZimaTools answers *granted*, *queued* or *preempted* according to priorities and free VRAM.

## Prerequisites

- ZimaOS 1.8+ with an NVIDIA GPU and the NVIDIA driver module enabled (`nvidia-smi` works over SSH).
- SSH access with a sudo-capable user.
- Optional: Ollama (ZimaOS App Store) and Jellyfin or Popcorn.

## Step 1 — Install ZimaTools

```bash
ssh <user>@<nas>
curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash
```

> Until the first public release is published, build `zimatools.raw` from source (README → *Build from source*) and run `sudo ./install.sh --file zimatools.raw`.

Check it:

```bash
curl -s http://127.0.0.1:8484/health
# {"ok":true,"service":"zimatools","runtime":"zimaos-module","publicPort":8484,"dockerMode":"sock",...}
```

Open `http://<nas>:8484` — or click the **ZimaTools** tile on your ZimaOS dashboard. The home page shows your GPU, a live VRAM/load graph, who holds the GPU and who is waiting.

Grab your credentials (root only):

```bash
sudo cat /DATA/AppData/zimatools/secrets.env
# ZIMATOOLS_ADMIN_PASSWORD=...   (dashboard login, OAuth consent)
# ZIMATOOLS_MCP_TOKEN=...        (static Bearer token for scripts and MCP clients)
export TOKEN=<ZIMATOOLS_MCP_TOKEN>
```

## Step 2 — Understand leases

```bash
curl -s http://<nas>:8484/api/gpu/status -H "Authorization: Bearer $TOKEN" | jq
```

| Field | Meaning |
|---|---|
| `client` | Who asks (`popcorn`, `ollama`, `agents`, or any name) |
| `priority` | 0–1000. Defaults: popcorn 100, movies 75 (detected, no hook — [details](gpu-movies.md)), ollama 50, agents 25, others low |
| `vramMiB` | VRAM you need. Omitted → a small shared slice |
| `exclusive` | Whole GPU. Implied for priority ≥ 100 |
| `ttlSeconds` | Lease expiry, so a crashed client never blocks the GPU forever |

Rules: a request is **granted** if it fits next to current holders; otherwise it **preempts** strictly lower-priority holders, or it **waits in the queue** (priority first, then arrival time). Every transition is published on `GET /api/gpu/events` (Server-Sent Events).

Try it:

```bash
# An agent takes 2 GB for 10 minutes
curl -s -X POST http://<nas>:8484/api/gpu/acquire -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"client":"agents","vramMiB":2048,"ttlSeconds":600}'

# Media starts: exclusive, priority 100 → the agent lease is preempted
curl -s -X POST http://<nas>:8484/api/gpu/acquire -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"client":"popcorn"}'

curl -s -X POST http://<nas>:8484/api/gpu/release -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"client":"popcorn"}'
```

Watch the dashboard while you run these: the gauge, holders and queue update live.

## Step 3 — Make Ollama GPU-aware

Ollama does not know about ZimaTools, so wrap the calls that load a model. Two habits make this work well:

1. **Unload models quickly** so VRAM is really freed after the lease: set `OLLAMA_KEEP_ALIVE=5m` (or `0` for strict sharing) in the Ollama app settings.
2. **Hold a lease while you generate.** Example wrapper (`ollama-gpu.sh`):

```bash
#!/usr/bin/env bash
# usage: ollama-gpu.sh <model> "<prompt>"
set -euo pipefail
NAS=http://<nas>:8484; AUTH="Authorization: Bearer $TOKEN"
# wait up to 2 min for 4 GB of VRAM
curl -sf -X POST $NAS/api/gpu/acquire -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"client":"ollama","vramMiB":4096,"ttlSeconds":900,"wait":true,"timeoutMs":120000}' >/dev/null
trap 'curl -s -X POST $NAS/api/gpu/release -H "$AUTH" -H "Content-Type: application/json" -d "{\"client\":\"ollama\"}" >/dev/null' EXIT
curl -s http://<nas>:11434/api/generate -d "{\"model\":\"$1\",\"prompt\":\"$2\",\"stream\":false}" | jq -r .response
```

Python agents can do the same with a context manager:

```python
import contextlib, os, requests
NAS, H = "http://<nas>:8484", {"Authorization": f"Bearer {os.environ['TOKEN']}"}

@contextlib.contextmanager
def gpu(client="agents", vram=2048, ttl=600):
    r = requests.post(f"{NAS}/api/gpu/acquire", headers=H, timeout=130,
                      json={"client": client, "vramMiB": vram, "ttlSeconds": ttl, "wait": True})
    r.raise_for_status()
    try:
        yield r.json()
    finally:
        requests.post(f"{NAS}/api/gpu/release", headers=H, json={"client": client})

with gpu("ollama", vram=4096):
    ...  # call Ollama / ComfyUI / whisper here
```

## Step 4 — Give media playback priority

Any media server that can fire an HTTP request when playback starts and stops can take the GPU first. The built-in client name `popcorn` already has priority 100 (exclusive), so a media app only has to acquire a lease as `popcorn` at the start of a GPU transcode and release it at the end.

**Jellyfin** has no built-in hook, but the official **Webhook** plugin can call ZimaTools:

1. Jellyfin → Dashboard → Plugins → Catalog → install **Webhook**, restart.
2. Add a *Generic Destination* for **Playback Start** → `POST http://<nas>:8484/api/gpu/acquire`, header `Authorization: Bearer <token>`, body `{"client":"popcorn","ttlSeconds":14400}`.
3. Add another for **Playback Stop** → `POST http://<nas>:8484/api/gpu/release`, body `{"client":"popcorn"}`.

(Use your own client name such as `jellyfin` and give it priority 100 with `POST /api/gpu/priority {"client":"jellyfin","priority":100}` if you prefer.) When a movie starts, LLM and agent leases are preempted and a `preempted` event is published; your wrappers should stop or retry later.

## Step 5 — Connect your AI assistant over MCP

ZimaTools exposes 41 tools at `http://<nas>:8484/mcp` (Streamable HTTP).

**Cursor** — `~/.cursor/mcp.json`:

```json
{ "mcpServers": { "zimatools": { "url": "http://<nas>:8484/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

**Claude Code** — `claude mcp add --transport http zimatools http://<nas>:8484/mcp --header "Authorization: Bearer <token>"`

**Grok (remote connector)** — needs HTTPS: expose port 8484 through a Cloudflare Tunnel (or any reverse proxy), set `PUBLIC_BASE_URL=https://zimatools.example.com` in `/DATA/AppData/zimatools/zimatools.env`, restart (`sudo systemctl restart zimatools`), then add the connector URL `https://zimatools.example.com/mcp`. Grok registers via OAuth and you approve with the admin password.

Now ask your assistant things like:

- *"Is the GPU free? Who is using it?"* → `gpu.status`
- *"Reserve 4 GB of VRAM for a 30-minute image job, then release it."* → `gpu.acquire` / `gpu.release`
- *"Ollama seems stuck — show me its last 100 log lines and restart it."* → `get_docker_container_logs_zimaos`, `restart_docker_container_zimaos`
- *"Find the docker-compose files under /DATA/AppData that mention 'cuda'."* → `search_file_zimaos` (`search_content=true`; reads the disk directly, no token)

Your agent becomes a good GPU citizen: it can check the queue before starting heavy work, and it is preempted cleanly when someone presses *Play*.

## Step 6 — Tune and monitor

- Change priorities live: `gpu.set_priority` or `POST /api/gpu/priority`.
- Watch events: `curl -N http://<nas>:8484/api/gpu/events -H "Authorization: Bearer $TOKEN"`.
- The dashboard's GPU page shows holders, queue, history and per-app *Request* buttons.
- The module restarts itself if it dies (systemd + watchdog timer) and comes back after a reboot.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `gpu.status` says *stub* / no GPU | `nvidia-smi` missing on the host: enable the NVIDIA driver module in ZimaOS, or set `NVIDIA_SMI_PATH` in `zimatools.env` |
| 401 on `/api` or `/mcp` | Wrong token; read `secrets.env` again |
| Port 8484 already used | Set `ZIMATOOLS_PORT=18484` in `zimatools.env`, restart |
| OAuth fails for Grok | `PUBLIC_BASE_URL` must be your public HTTPS origin |
| Logs | `journalctl -u zimatools.service -n 100 --no-pager` |

## Uninstall

```bash
curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash -s -- --uninstall
```

Data in `/DATA/AppData/zimatools` is kept.

---

*Questions or results on other hardware? Open an issue on [GitHub](https://github.com/bobdivx/zimatools/issues) or reply in the ZimaOS Discord #makes-dev-showcase thread.*
