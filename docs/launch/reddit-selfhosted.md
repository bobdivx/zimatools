# Reddit — r/selfhosted (DRAFT, post ~1 week after r/ZimaOS)

**Title:** One GPU, many apps: a tiny lease-based GPU arbiter so Jellyfin, Ollama and AI agents stop fighting over VRAM (open source, MCP)

**Body:**

Home-lab problem: one consumer/workstation GPU, several hungry apps. Jellyfin transcodes, Ollama loads a model, an agent starts an image job → someone gets OOM-killed.

I wrote **ZimaTools** to fix it on my NAS. The core is a small **GPU lease API**:

- `POST /api/gpu/acquire {client, vramMiB, ttlSeconds, wait}` → granted / queued / preempts lower priority
- priorities (media 100 › LLM 50 › agents 25), exclusive mode for transcodes, TTL so a crashed client never blocks the GPU, SSE event stream
- a Jellyfin Webhook recipe (PlaybackStart → acquire, PlaybackStop → release) and a 10-line wrapper for Ollama/Python jobs

On top of that it exposes an **MCP server** (19 tools: GPU, Docker, files) so Claude/Cursor/Grok can answer "is the GPU free?" or restart a stuck container, plus a small dashboard.

It ships as a native module for ZimaOS (my NAS), but the Node app also runs with Docker Compose anywhere `nvidia-smi` and the Docker socket are available.

- Repo (Apache-2.0): https://github.com/bobdivx/zimatools
- Write-up: https://github.com/bobdivx/zimatools/blob/main/docs/tutorial-local-ai-server.md

Curious how others handle GPU sharing (MIG/time-slicing are not an option on most home cards). Feedback and PRs welcome!
