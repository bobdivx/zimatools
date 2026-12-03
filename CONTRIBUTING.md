# Contributing to ZimaTools

Thanks for helping! ZimaTools is a small community project for ZimaOS users who want a GPU-aware, AI-ready NAS.

## Ways to help

- **Test on your hardware** (ZimaCube, ZimaBoard, ZimaBlade, other NVIDIA/Intel GPUs) and report the result in an issue.
- **Report bugs** with the bug template (ZimaOS version, GPU, `journalctl -u zimatools.service -n 100`).
- **Suggest features** — especially integrations with ZimaOS 2.0 (widgets, Hana, Agent Apps).
- **Improve docs and translations** (README, tutorial, UI strings).
- **Send code** (see below).

## Development setup

```bash
corepack enable
pnpm install
pnpm -r build
pnpm test                 # unit tests (apps/mcp)
module/build.sh           # build zimatools.raw (needs squashfs-tools, xz-utils)
module/test/smoke.sh      # end-to-end smoke test without ZimaOS
```

UI work without a NAS: `pnpm dev:mcp` (or the mock API) + `pnpm dev:web`.

## Pull requests

1. Fork, then create a branch from `main` (`feat/…`, `fix/…`, `docs/…`).
2. Keep PRs focused; add or update tests when you change behaviour.
3. `pnpm -r build`, `pnpm test` and `module/test/smoke.sh` must pass.
4. Describe how you tested (on a real ZimaOS or not).
5. Never commit secrets (`.env`, tokens, passwords). Use placeholders in docs.

## Safety rules for tools

ZimaTools can touch files and containers on a real NAS. New MCP tools must:

- be read-only by default, or clearly named when they change state;
- respect the allowed-directories list for file access;
- never print secrets in logs or tool output.

## Code of conduct

Be kind and constructive. Harassment or discrimination is not tolerated.

## License

By contributing you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
