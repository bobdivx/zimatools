# Connect ZimaTools to your AI client

ZimaTools exposes its 41 tools (files, Docker, app updates, config backups, disks, hardware, GPU, self-update) as a standard [MCP](https://modelcontextprotocol.io) server over **Streamable HTTP** at `/mcp`. Every client below uses the same endpoint; only the way you register it differs.

> ZimaTools runs on **your** NAS, so there is no shared cloud URL. Replace the placeholders everywhere:
>
> | Placeholder | Meaning | Example |
> |---|---|---|
> | `<LAN_URL>` | Address on your home network | `http://zimaos.local:8484/mcp` |
> | `<PUBLIC_URL>` | HTTPS address you expose yourself (Cloudflare Tunnel, reverse proxy…), same value as `PUBLIC_BASE_URL` + `/mcp` | `https://zimatools.example.com/mcp` |
> | `<TOKEN>` | Static token `ZIMATOOLS_MCP_TOKEN` from `/DATA/AppData/zimatools/secrets.env` | — |

## Which authentication?

| Situation | Use |
|---|---|
| Cloud clients (Grok, claude.ai, Claude mobile) | **OAuth 2.1** on `<PUBLIC_URL>`. The client must reach your NAS from the internet. |
| Desktop / CLI clients on the same network | **Static Bearer token** on `<LAN_URL>`, or OAuth on `<PUBLIC_URL>`. |

OAuth details: dynamic client registration (RFC 7591), client ID metadata documents, PKCE `S256` mandatory, scope `zimatools`. You approve each client once with the ZimaTools admin password; revoke it any time on `/oauth/apps`. Discovery documents are served at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. An unauthenticated request to `/mcp` answers `401` with a `WWW-Authenticate: Bearer resource_metadata=…` header, as the MCP authorization spec requires.

Never put the token in a shared link or a committed file. Use an environment variable where the client supports it (examples below).

---

## Grok (grok.com) and Grok Bot

1. Open [grok.com/connectors](https://grok.com/connectors) → **New Connector** → **Custom**.
2. Enter `<PUBLIC_URL>`. Leave client ID and secret empty.
3. On the ZimaTools consent page, enter the admin password and approve.

Grok must reach the URL over the public internet; see [Custom MCP server tunneling](https://docs.x.ai/grok/connectors/custom-mcp-tunneling) if your NAS is not exposed. Grok presents the client ID `https://grok.com`, which ZimaTools accepts without prior registration.
Sources: [Grok connectors](https://docs.x.ai/grok/connectors), [Grok Bot MCP support](https://docs.grok.com/grok-bot/mcp).

## Grok Build (CLI)

```bash
# OAuth (opens a browser on first use)
grok mcp add --transport http zimatools <PUBLIC_URL>

# LAN with a static token (the value stays in your environment)
export ZIMATOOLS_MCP_TOKEN=<TOKEN>
grok mcp add --transport http zimatools <LAN_URL> --header "Authorization: Bearer \${ZIMATOOLS_MCP_TOKEN}"

grok mcp doctor zimatools
```

Equivalent `~/.grok/config.toml` (or `.grok/config.toml` in a project):

```toml
[mcp_servers.zimatools]
url = "<LAN_URL>"
headers = { "Authorization" = "Bearer ${ZIMATOOLS_MCP_TOKEN}" }
```

Source: [Grok Build MCP servers](https://docs.x.ai/build/features/mcp-servers).

## Claude Code

```bash
# OAuth: add, then run /mcp inside Claude Code and choose "Authenticate"
claude mcp add --transport http zimatools <PUBLIC_URL>

# LAN with a static token
claude mcp add --transport http zimatools <LAN_URL> \
  --header "Authorization: Bearer <TOKEN>"
```

## Claude Desktop

Remote servers are added in **Settings → Connectors → Add custom connector** (URL `<PUBLIC_URL>`, same as claude.ai below). For a LAN-only NAS, bridge with [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "zimatools": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "<LAN_URL>", "--header", "Authorization: Bearer ${ZIMATOOLS_MCP_TOKEN}"],
      "env": { "ZIMATOOLS_MCP_TOKEN": "<TOKEN>" }
    }
  }
}
```

## claude.ai (custom connector)

**Settings → Connectors → Add custom connector** → name `ZimaTools`, URL `<PUBLIC_URL>` → connect → approve with the admin password. Claude calls your server from Anthropic's published IP range (`160.79.104.0/21`); allow it if your tunnel restricts sources. Source: [Authentication for connectors](https://claude.com/docs/connectors/building/authentication).

## Cursor

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=zimatools&config=eyJ1cmwiOiJodHRwOi8vemltYW9zLmxvY2FsOjg0ODQvbWNwIn0=)

The button installs `http://zimaos.local:8484/mcp`; edit the URL afterwards if your NAS has another name. Or paste into `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "zimatools": {
      "url": "<LAN_URL>",
      "headers": { "Authorization": "Bearer ${env:ZIMATOOLS_MCP_TOKEN}" }
    }
  }
}
```

Generate a link for your own URL (the config is Base64 of the JSON, no secret inside):

```bash
CFG=$(printf '%s' '{"url":"<LAN_URL>"}' | base64 -w0)
echo "cursor://anysphere.cursor-deeplink/mcp/install?name=zimatools&config=$CFG"
```

Source: [Cursor MCP install links](https://cursor.com/docs/mcp/install-links).

## VS Code

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_ZimaTools-0098FF?logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=zimatools&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22http%3A%2F%2Fzimaos.local%3A8484%2Fmcp%22%7D)

`.vscode/mcp.json` (or **MCP: Open User Configuration**), with the token asked once and kept out of the file:

```json
{
  "inputs": [
    { "type": "promptString", "id": "zimatools-token", "description": "ZimaTools MCP token", "password": true }
  ],
  "servers": {
    "zimatools": {
      "type": "http",
      "url": "<LAN_URL>",
      "headers": { "Authorization": "Bearer ${input:zimatools-token}" }
    }
  }
}
```

From a terminal: `code --add-mcp '{"name":"zimatools","type":"http","url":"<LAN_URL>"}'`.
Sources: [VS Code MCP servers](https://aka.ms/vscode-add-mcp), [install URL](https://code.visualstudio.com/api/extension-guides/ai/mcp).

## OpenAI Codex (CLI / IDE)

```bash
export ZIMATOOLS_MCP_TOKEN=<TOKEN>
codex mcp add zimatools --url <LAN_URL> --bearer-token-env-var ZIMATOOLS_MCP_TOKEN

# or OAuth
codex mcp add zimatools --url <PUBLIC_URL>
codex mcp login zimatools
```

Equivalent `~/.codex/config.toml`:

```toml
[mcp_servers.zimatools]
url = "<LAN_URL>"
bearer_token_env_var = "ZIMATOOLS_MCP_TOKEN"
```

Source: [Codex configuration](https://github.com/openai/codex/blob/main/docs/config.md).

## Any other MCP client

- Transport: **Streamable HTTP**, endpoint `/mcp`.
- Auth: `Authorization: Bearer <TOKEN>` or OAuth 2.1 with PKCE (discovery via the well-known documents above).
- Stdio-only client: `npx -y mcp-remote <LAN_URL> --header "Authorization: Bearer <TOKEN>"`.
- Check the server with the MCP Inspector: `npx @modelcontextprotocol/inspector`.

---

## Directories and registries

| Where | What is in this repo |
|---|---|
| [MCP Registry](https://registry.modelcontextprotocol.io) | [`server.json`](../server.json) (remote, URL template variable for your own host). Validate with `mcp-publisher validate`. |
| Cursor / Grok Bot plugin marketplace | [`plugins/zimatools`](../plugins/zimatools) plus [`.cursor-plugin/marketplace.json`](../.cursor-plugin/marketplace.json). |
| Claude connectors directory | Tool `title` and `readOnlyHint` / `destructiveHint` annotations are set on all 41 tools; privacy policy in [`docs/privacy.md`](privacy.md). |

Because every instance has its own address, these listings describe how to connect; they do not point at a shared server.
