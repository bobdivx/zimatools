# ZimaOS Movies and the GPU arbiter

ZimaOS **Movies** is IceWhale's native media app (systemd unit `zimaos-movies.service`, installed as the sysext
`/DATA/.extensions/zimaos-movies.raw` by `install-movies.sh`). It transcodes with the GPU (NVENC/NVDEC) but it
**has no acquire/release hook**, so it can't ask the arbiter for the card like Popcorn or Ollama do.

ZimaTools therefore **detects** it and lets the others give way.

## Priority order

`popcorn` **100** › `movies` **75** › `ollama` **50** › `agents` **25**

Movies is interactive playback (someone is watching), so it ranks under Popcorn (which reserves the whole card) and
above Ollama and the DevForge agents. Change it with `gpu.set_priority` (`client: "movies"`).

## How Movies is detected (read-only)

Every status refresh the arbiter runs `nvidia-smi --query-compute-apps=pid,process_name,used_memory`, reads
`/proc/<pid>/cgroup` of each process and groups them:

| cgroup | client |
|---|---|
| `…/zimaos-movies.service[/…]` (Movies and its ffmpeg children) | `movies` |
| Docker container `popcorn*` / `ollama` / `devforge*` | `popcorn` / `ollama` / `agents` |
| other container, other systemd unit, bare process | its own name |

Nothing is stopped, restarted or modified. Without `nvidia-smi` the list is simply empty.

## What the arbiter does with it

While Movies uses the GPU and holds no lease of its own:

- **Shared requests** from a lower priority (Ollama, agents…) only get the VRAM that is *free minus a headroom*
  (768 MiB per detected higher-priority consumer, `ZIMATOOLS_GPU_YIELD_HEADROOM_MIB`). Otherwise they are **queued**.
- **Exclusive requests** (whole card) from a lower priority are **queued** until Movies is done.
- An **exclusive lease already held** by a lower priority is sent back to the queue (a `preempted` event with
  `reason: "external"` is streamed on `/api/gpu/events`, so the client can release). Shared leases are kept.
- While anything is queued, the arbiter re-checks every 3 s; when Movies stops, the queue moves on by itself.
- **Popcorn is never delayed**: it keeps priority 100. ZimaTools cannot (and will not) stop Movies, so Popcorn
  and Movies can briefly overlap on the card.

Set `ZIMATOOLS_GPU_YIELD_TO` (comma list, default `movies`) to choose which detected clients lower priorities yield
to; set it to an unused name (e.g. `none`) or lower Movies below the others with `gpu.set_priority` to turn the behaviour off.
If a future Movies version calls `gpu.acquire` with client `movies`, its lease is used instead and nothing is counted twice.

## Where to see it

- `gpu.status`, `gpu.queue_list`, `GET /api/gpu/status`: `detected[]` (`client`, `vramMiB`, `priority`, `reserved`,
  `yieldedTo`, `pids`, `source`), `yieldTo`, `yieldHeadroomMiB`.
- Dashboard, **GPU** page and Home card: a "detected, no reservation" row for Movies with the VRAM it uses.

## Installing Movies

```bash
curl -fsSL https://tools.zimaos.com/install-movies.sh | sudo bash
```

The script (ZimaOS ≥ 1.6.2, x86-64, root) downloads `zimaos-movies.raw` from `movies.zimaos.com`, checks size and
SHA-256, installs it in `/DATA/.extensions`, runs `systemd-sysext refresh`, enables and starts
`zimaos-movies.service`, and rolls back on failure. It picks a "system FFmpeg" build when the host supports it.
