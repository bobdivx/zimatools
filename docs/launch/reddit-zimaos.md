# Reddit — r/ZimaOS (DRAFT)

**Title:** I built a native ZimaOS module that shares one GPU between Jellyfin, Ollama and AI agents (+ MCP server for Grok/Cursor/Claude)

**Body:**

Hi all! My ZimaCube has a single RTX A2000 (6 GB) and I kept hitting out-of-memory errors when a movie transcode, Ollama and my agents all wanted the GPU at once. So I built **ZimaTools**:

- **GPU arbiter** — apps ask for a GPU lease (VRAM, priority, TTL). Media playback wins (exclusive), LLMs come second, background agents queue. No more OOM crashes mid-movie.
- **MCP server, 19 tools** — Docker containers, files and GPU, so Grok / Cursor / Claude can check "who's using the GPU?", read container logs, restart a stuck app…
- **Dashboard** — live VRAM gauge and graph, holders/queue, apps. Opens as a tile on the ZimaOS dashboard.
- **Native module** — a single `zimatools.raw` sysext installed with `zpkg` (no Docker app), survives reboots, has a watchdog.

Install (SSH on the NAS):

```
curl -fsSL https://raw.githubusercontent.com/bobdivx/zimatools/main/install.sh | sudo bash
```

Tutorial: https://github.com/bobdivx/zimatools/blob/main/docs/tutorial-local-ai-server.md
Repo (Apache-2.0): https://github.com/bobdivx/zimatools

It's running in production on my ZimaCube. I'd really like test reports on other hardware (ZimaBoard 2, Intel iGPU, bigger NVIDIA cards) — there's an issue template for that. Feedback welcome, and I'm planning a ZimaOS 2.0 widget + Agent App version once the specs are out.

[screenshot: docs/screenshots/dashboard-home.png]
