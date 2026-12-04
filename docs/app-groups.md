# App groups

With 50+ containers the app list was unreadable. ZimaTools now **groups containers into apps**: one tile per group, with a container-count badge and an aggregated state; a click opens the sub-apps.

![before](design/app-groups/before-apps-1440.png)
![after](design/app-groups/after-apps-1440.png)

## How containers are grouped

Rules are applied in priority order — the first one that answers wins:

1. **Deployer label.** `devforge.*` / `com.devforge.*` labels (then `coolify.*`) put the container in the **DevForge** (or **Coolify**) group. Its section comes from `devforge.type` / the runner labels: *Deployed apps*, *Databases*, *CI runners*, *Services*. The sub-app name is `devforge.resourceName` (or the runner's repo).
   - `df-<8 hex>-<3 hex>` containers carry **no** deployer label. They are attached to DevForge **by inference** (name pattern **and** the `devforge` network, or a local image named like the container) and named from their Traefik `Host(...)` rule. The detail shows "inferred from the name and the devforge network".
2. **Compose project or ZimaOS/CasaOS app id** (`com.docker.compose.project`, `io.zimaos.app.id`). `big-bear-mosquitto` and `big-bear-pocketid` are two different projects, so they stay two apps (the store prefix is never used to merge).
3. **Common name prefix** (`name-xxx`, `name_xxx`), only for containers without a project and **only when ≥ 2 share it** (`rustdesk-hbbr` + `rustdesk-hbbs`; the 3 `buildx_buildkit_builder-*`).
4. **Otherwise a single app.**

Then a group whose key is `<other group>-something` joins that group (`devforge-sso` → DevForge; unlabeled `devforge`, `devforge-pg`, `devforge-288`). The group icon is the icon of its **main** container (exposed port, `web`/`app`/`server` service, name equal to the group, not a database/proxy).

Aggregated state: `ok` (all running), `partial`, `stopped`.

## Manual overrides

`<data dir>/app-groups.json`:

```json
{
  "groups":     { "devforge": { "name": "My forge" } },
  "containers": { "rustdesk-hbbs": { "group": null }, "qbittorrent": { "group": "ollama-nvidia" }, "musicgpt": { "hidden": true } }
}
```

`group: null` = separate into its own app, `group: "<id>"` = move/merge, `hidden: true` = hide. In the UI: open a group → **Edit** (rename, move, split, hide); a "N containers are hidden · Show them" line appears when needed. Overrides never touch a container.

## API and MCP

| | |
|---|---|
| `GET /api/apps` | unchanged, plus additive `groups`, `hiddenApps` and a per-app `group` (`{id, name, section, label, main}`) |
| `GET /api/apps/groups` | groups + current overrides |
| `PUT /api/apps/groups/overrides` | save overrides (validated, written with 0600) |
| MCP `apps.groups` | read-only; filter with `query`, `members=false` for a short list |
| MCP `list_docker_containers_zimaos` | same text output, plus a `Group:` line per container |

## UI

Grouped / List toggle (remembered), by state or category, filters apply to sub-apps, search also finds sub-apps (the group opens with the matches), the update badge rises to the group, the home dock shows groups. Deep link: `/apps#g=<group id>`, `/apps?q=<search>`.

## Test fixture

`apps/mcp/test/fixtures/docker-containers-zimacube.json` is the real `GET /containers/json?all=true` of the ZimaCube (55 containers), reduced to what grouping needs: **no `Env`, `Cmd` or mounts**; labels matching token/secret/password/key/credential/`cf_mark`/`proxy.config` are masked as `***`; `working_dir` paths dropped; image digests dropped; noisy labels (`org.opencontainers.*`, compose config hashes, traefik middleware/entrypoint/tls details) dropped.
`apps/web/scripts/gen-apps-fixture.mts` regenerates the mock data used for the screenshots (`MOCK_APPS=fixture pnpm --filter @zimatools/web mock`; adds one **synthetic** `popcornn-server`).
