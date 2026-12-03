import { useState } from "preact/hooks";
import { CopyButton } from "./ui";

/**
 * Copy-paste connection snippets for every MCP client we document (see docs/connectors.md).
 * Isolated on purpose: it only needs the MCP URL and the optional public base URL.
 */
type ClientId = "grok" | "grokbuild" | "claude" | "cursor" | "vscode" | "codex";

const CLIENTS: { id: ClientId; label: string }[] = [
  { id: "grok", label: "Grok" },
  { id: "grokbuild", label: "Grok Build" },
  { id: "claude", label: "Claude" },
  { id: "cursor", label: "Cursor" },
  { id: "vscode", label: "VS Code" },
  { id: "codex", label: "Codex" },
];

function b64(s: string) {
  return btoa(unescape(encodeURIComponent(s)));
}

export default function ConnectClients({ mcpUrl, publicBaseUrl }: { mcpUrl: string; publicBaseUrl?: string | null }) {
  const [id, setId] = useState<ClientId>("grok");
  const lan = mcpUrl || "http://<nas>:8484/mcp";
  const pub = publicBaseUrl ? `${publicBaseUrl.replace(/\/$/, "")}/mcp` : "https://<your-public-host>/mcp";

  const cursorLink = `cursor://anysphere.cursor-deeplink/mcp/install?name=zimatools&config=${encodeURIComponent(
    b64(JSON.stringify({ url: lan })),
  )}`;
  const vscodeLink = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "zimatools", type: "http", url: lan }))}`;

  const snippets: Record<ClientId, { steps: string; code?: string; lang?: string; link?: { href: string; label: string } }> = {
    grok: {
      steps: `grok.com/connectors → New Connector → Custom. URL: ${pub}. Leave client ID and secret empty, then approve with the admin password. Grok must reach this URL from the internet.`,
      code: pub,
    },
    grokbuild: {
      steps: "Run in a terminal. OAuth opens a browser on first use; on the LAN use the static token from your environment.",
      code: `grok mcp add --transport http zimatools ${pub}\n# or on the LAN\ngrok mcp add --transport http zimatools ${lan} --header "Authorization: Bearer \${ZIMATOOLS_MCP_TOKEN}"\ngrok mcp doctor zimatools`,
    },
    claude: {
      steps: "Claude Code: add, then run /mcp and authenticate. claude.ai and Claude Desktop: Settings → Connectors → Add custom connector with the public URL.",
      code: `claude mcp add --transport http zimatools ${pub}\n# or on the LAN\nclaude mcp add --transport http zimatools ${lan} --header "Authorization: Bearer <TOKEN>"`,
    },
    cursor: {
      steps: "One click, or paste into ~/.cursor/mcp.json. Set ZIMATOOLS_MCP_TOKEN in your environment for the LAN token.",
      code: JSON.stringify(
        { mcpServers: { zimatools: { url: lan, headers: { Authorization: "Bearer ${env:ZIMATOOLS_MCP_TOKEN}" } } } },
        null,
        2,
      ),
      link: { href: cursorLink, label: "Add to Cursor" },
    },
    vscode: {
      steps: "One click, or add to .vscode/mcp.json. VS Code asks for the token once.",
      code: JSON.stringify(
        {
          inputs: [{ type: "promptString", id: "zimatools-token", description: "ZimaTools MCP token", password: true }],
          servers: { zimatools: { type: "http", url: lan, headers: { Authorization: "Bearer ${input:zimatools-token}" } } },
        },
        null,
        2,
      ),
      link: { href: vscodeLink, label: "Install in VS Code" },
    },
    codex: {
      steps: "Run in a terminal, or add the TOML block to ~/.codex/config.toml.",
      code: `export ZIMATOOLS_MCP_TOKEN=<TOKEN>\ncodex mcp add zimatools --url ${lan} --bearer-token-env-var ZIMATOOLS_MCP_TOKEN\n\n# ~/.codex/config.toml\n[mcp_servers.zimatools]\nurl = "${lan}"\nbearer_token_env_var = "ZIMATOOLS_MCP_TOKEN"`,
    },
  };
  const cur = snippets[id];

  return (
    <section class="card-z reveal" style={{ "--i": "2" } as any}>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">Connect your AI client</h2>
        <div class="segmented" role="tablist" aria-label="MCP client">
          {CLIENTS.map((c) => (
            <button key={c.id} type="button" role="tab" aria-selected={id === c.id} onClick={() => setId(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <div class="mt-5 fade-in" key={id}>
        <p class="text-sm muted">{cur.steps}</p>
        {cur.link && (
          <p class="mt-3">
            <a class="btn btn-primary btn-sm" href={cur.link.href}>
              {cur.link.label}
            </a>
          </p>
        )}
        {cur.code && (
          <>
            <div class="flex justify-end mt-4 mb-1.5">
              <CopyButton text={cur.code} label="Copy" class="btn-ghost btn-xs" />
            </div>
            <pre class="code-block">{cur.code}</pre>
          </>
        )}
        <p class="text-xs muted mt-3">
          All clients: see <a class="link" href="https://github.com/bobdivx/zimatools/blob/main/docs/connectors.md">docs/connectors.md</a>.
        </p>
      </div>
    </section>
  );
}
