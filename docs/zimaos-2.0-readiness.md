# ZimaOS 2.0 readiness (checked 2026-12-03)

ZimaOS 2.0 was announced on the IceWhale Discord on 2026-12-03: open APIs, a public **zpkg** package spec and build system (Apache 2.0), the **Hana** local-first assistant, **Agent App** templates, an agent-ready CLI and **custom widgets**. This page records what is actually published on GitHub today and how ZimaTools maps to it.

## What IceWhaleTech has published (GitHub, 2026-12-03)

| Item | Status | Source |
|---|---|---|
| zpkg package spec / manifest schema | **Not published** | No repo or doc found in the IceWhaleTech org |
| zpkg build system | **Not published** as such; community modules use plain `mksquashfs` scripts (e.g. ZimaScope `packaging/build-zimaos-raw.sh`) | github.com/IceWhaleTech/ZimaScope |
| Mod-Store index (`mod-v2.json`) | Published (Apache-2.0). Entry = `{name, title, repo}` (latest GitHub release asset `<name>.raw`) or `{name, title, version, url}` | github.com/IceWhaleTech/Mod-Store |
| Release asset convention | Observed: `<name>.raw` + `<name>.raw.sha256` (+ optional `<name>-amd64.raw` / `-arm64.raw`), e.g. chicohaager/cron v0.3.5 | github.com/chicohaager/cron |
| App schemas | Published for **Docker apps** only: ZimaApp v2 compose + `x-casaos` JSON Schemas | github.com/IceWhaleTech/zimaos-schema |
| Widget API | **Not published** | — |
| Hana assistant / Agent App template | **Not published** under these names. Closest public work: **ZimaOS Blue** (MIT, Go agent runtime, v0.11.1 on 2026-12-01) with a skill format (`SKILL.md` + YAML front matter) and an MCP surface | github.com/IceWhaleTech/ZimaOS-Blue |
| ZimaOS OS repo | Release notes up to 1.8.1 (2026-12-02); nothing about 2.0 yet | github.com/IceWhaleTech/ZimaOS |
| Official installers | Movies module installs from `https://tools.zimaos.com/install-movies.sh` into `/DATA/.extensions` with size + SHA-256 checks | tools.zimaos.com |

## What ZimaTools already matches

- **sysext module**: `zimatools.raw` (squashfs, `extension-release.zimatools` with `ID=_any`), installed with `zpkg install`, file name = module name (required by zpkg validation).
- **Release assets**: the CI now publishes `zimatools.raw` + `zimatools.raw.sha256` (same convention as community modules) on `module-v*` tags (draft releases only).
- **Mod-Store entry ready** (not submitted): `{"name":"zimatools","title":"ZimaTools","repo":"bobdivx/zimatools"}` — see `module/PUBLISHING.md`.
- **Dashboard tile**: `usr/share/casaos/modules/zimatools.json` + gateway route `/v2/zimatools`.
- **ZimaOS auth**: users already logged into ZimaOS are accepted (token checked against `/v1/users/current`).
- **One-line installer**: `install.sh` (GitHub release, SHA-256 check, `zpkg install --force`, restart, uninstall).
- **Agent surface**: MCP (Streamable HTTP + OAuth) and a REST API usable by any agent runtime, including ZimaOS Blue skills (draft in `integrations/zimaos-blue/`).

## Gaps to close when the specs land

1. **zpkg manifest**: if 2.0 introduces a manifest file (name, version, permissions, ports, data dirs, icons), generate it from `package.json` in `module/build.sh`.
2. **Install location**: official Movies uses `/DATA/.extensions`; `zpkg` today uses `/var/lib/extensions`. Follow whatever 2.0 standardises.
3. **Permissions model**: ZimaTools runs as root (Docker socket, `nvidia-smi`). If 2.0 defines capabilities, request only `docker`, `gpu`, `files`.
4. **Widget**: port the GPU card (gauge + holder + queue) to the widget API.
5. **Hana / Agent App**: package the skills described in [agent-app.md](agent-app.md) in the official template format.
6. **ARM64** build for ZimaBoard 2 / ZimaBlade.
7. **i18n**: the dashboard UI is French-first; add English strings before a store listing.

Re-check: IceWhaleTech org repos, `Mod-Store/mod-v2.json`, the ZimaOS 2.0 Alpha release notes and the Discord #zimaos-beta-test channel.
