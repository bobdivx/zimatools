# Draft — ZimaTools as a ZimaOS 2.0 Agent App / Hana skill pack

> **Status: draft, not published.** IceWhale has announced Agent App templates, the Hana assistant and custom widgets for ZimaOS 2.0, but their specs are not public yet (2026-12-03). This document describes how ZimaTools would plug in, based on what is public today (ZimaOS Blue skill format, MCP).

## The idea: "GPU-aware local AI" for every ZimaOS agent

Local agents on a NAS all compete for the same GPU. ZimaTools turns the GPU into a **shared, negotiated resource** and gives agents safe, scoped NAS powers. As an Agent App it would provide:

| Capability | Backed by |
|---|---|
| "Can I use the GPU now?" / reserve / release VRAM | `gpu.status`, `gpu.acquire`, `gpu.release` |
| Background jobs that politely wait for the GPU | lease queue + TTL + SSE events |
| Diagnose and fix containers (logs, restart) | Docker tools |
| Read/search/edit files in allowed folders | file tools via ZimaOS API |
| Live GPU widget on the dashboard | `/api/gpu/status` + `/api/gpu/events` |

## Shape 1 — Skill pack (ZimaOS Blue format, works today)

ZimaOS Blue skills are folders with a `SKILL.md` (YAML front matter: `name`, `description`, `invocation`, `capability_tags`…) and a markdown body. A draft skill lives in [`integrations/zimaos-blue/zimatools/SKILL.md`](../integrations/zimaos-blue/zimatools/SKILL.md); it calls the ZimaTools REST API with `curl`, so it needs nothing beyond a token.

Proposed skills:

- `zimatools_gpu` — status, reserve (with wait), release, queue.
- `zimatools_docker` — list, logs, restart (confirmation required for state changes).
- `zimatools_heavy_job` — wrapper pattern: acquire → run command → release, even on failure.

## Shape 2 — Agent App template (when the spec ships)

A template a user installs from the ZimaOS app center that bundles:

1. the `zimatools` module (dependency) — GPU arbiter, MCP, REST;
2. a pre-configured agent persona: *"NAS operator: keeps media smooth, runs AI jobs when the GPU is free"*;
3. the skill pack above, wired to the local ZimaTools URL and a token generated at install time;
4. default policies: media priority 100, LLM 50, agents 25; never stop containers without confirmation.

## Shape 3 — Dashboard widget

A small widget mirroring the dashboard GPU card: gauge, current holder, queue length, one-tap *release*. Data from `GET /api/gpu/status` and the SSE stream; auth through the ZimaOS session (already supported).

## Open questions for IceWhale

- Will Hana consume **MCP servers** directly? If so, ZimaTools only needs a registry entry pointing to `http://127.0.0.1:8484/mcp`.
- How do Agent Apps declare **dependencies** on a module (zpkg) and get **scoped tokens**?
- Is there a **GPU scheduling** primitive planned in 2.0? If yes, ZimaTools should implement or bridge it rather than compete.
