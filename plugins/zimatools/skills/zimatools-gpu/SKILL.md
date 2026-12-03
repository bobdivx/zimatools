---
name: zimatools-gpu
description: Check, reserve and release the NAS GPU through ZimaTools before running heavy AI jobs (LLM, image, audio). Use when the user asks whether the GPU is free, wants to run a GPU job, or a task needs VRAM.
---

# ZimaTools GPU etiquette

The NAS GPU is shared with media playback and other agents. Media playback has priority; wait in the queue instead of forcing.

1. Call `gpu.status` to see free VRAM, current holders and the queue.
2. If the job needs VRAM, call `gpu.acquire` with your client name, the VRAM you need and a TTL. If it is queued, poll `gpu.queue_list` rather than retrying.
3. Run the job.
4. Always call `gpu.release` for your own lease when done. Never release other clients' leases.

For files and containers use the read-only tools first (`list_directory_zimaos`, `list_docker_containers_zimaos`, `get_docker_container_logs_zimaos`) and ask the user before writing files or stopping or restarting a container.
