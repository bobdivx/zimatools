---
name: zimatools_gpu
version: "0.1.0"
description: "Check, reserve and release the NAS GPU through ZimaTools before running heavy AI jobs (LLM, image, audio). Use when the user asks whether the GPU is free, wants to run a GPU job, or when a task needs VRAM. Media playback has priority; wait in the queue instead of forcing."
invocation: "blue zimatools_gpu action=status"
examples:
  - "Is the GPU free right now?"
  - "Reserve 4 GB of VRAM for 30 minutes, run the job, then release it."
capability_tags:
  - gpu
  - nas
  - zimaos
interaction_mode: stateless
card_support: none
---

# ZimaTools GPU skill (DRAFT — not published)

> Front-matter fields copied from ZimaOS Blue built-in skills (e.g. `assets/skills/web_query`). Not yet validated against Blue's skill loader.

## Setup

- `ZIMATOOLS_URL` — e.g. `http://127.0.0.1:8484`
- `ZIMATOOLS_TOKEN` — `ZIMATOOLS_MCP_TOKEN` from `/DATA/AppData/zimatools/secrets.env`

## Task routing

| User intent | Action |
|---|---|
| Is the GPU free / who uses it | `GET /api/gpu/status` |
| Run a GPU job | `POST /api/gpu/acquire` with `{"client":"agents","vramMiB":N,"ttlSeconds":T,"wait":true}`, run, then `POST /api/gpu/release` |
| See the queue | `GET /api/gpu/queue` |
| Free the GPU | `POST /api/gpu/release` with `{"client":"agents"}` |

## Rules

- Always release in a `finally`/`trap`, even if the job fails.
- If the answer is `queued` or `timeout`, tell the user and retry later; never preempt media.
- Never change priorities unless the user explicitly asks.

## Commands

```bash
H="Authorization: Bearer $ZIMATOOLS_TOKEN"
curl -s "$ZIMATOOLS_URL/api/gpu/status" -H "$H"
curl -s -X POST "$ZIMATOOLS_URL/api/gpu/acquire" -H "$H" -H 'Content-Type: application/json' \
  -d '{"client":"agents","vramMiB":4096,"ttlSeconds":1800,"wait":true,"timeoutMs":120000}'
curl -s -X POST "$ZIMATOOLS_URL/api/gpu/release" -H "$H" -H 'Content-Type: application/json' -d '{"client":"agents"}'
```
