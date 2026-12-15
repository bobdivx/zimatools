import { MCPServer } from "mcp-framework";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { startHttpApi } from "./httpApi.js";
import { startConnector } from "./oauth/app.js";
import { APP_VERSION } from "./lib/version.js";
import { rootsInfo } from "./lib/fsTools.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const name = "zimatools";
const version = APP_VERSION;

// Outils fichiers *_zimaos : accès direct au disque, limité aux racines autorisées (lib/fsTools.ts).
// Plus besoin de ZIMAOS_API_TOKEN (les routes /v1/files… n'existent plus sur ZimaOS 1.8).
{
  const roots = rootsInfo();
  const missing = roots.filter((r) => !r.exists).map((r) => r.path);
  console.log(`[zimatools] outils fichiers : racines ${roots.map((r) => r.path).join(", ")}${missing.length ? ` (absentes : ${missing.join(", ")})` : ""}`);
}

const transportMode = (
  process.env.MCP_TRANSPORT || (process.argv.includes("--stdio") ? "stdio" : "http")
).toLowerCase();

const mcpPort = Number(process.env.MCP_PORT || 8765);
const mcpHost = process.env.MCP_HOST || "0.0.0.0";
const mcpEndpoint = process.env.MCP_ENDPOINT || "/mcp";
const internalPort = Number(process.env.MCP_INTERNAL_PORT || 8767);

if (transportMode !== "stdio" && internalPort === mcpPort) {
  console.error("[zimatools] MCP_INTERNAL_PORT doit être différent de MCP_PORT.");
  process.exit(1);
}

const transport =
  transportMode === "stdio"
    ? { type: "stdio" as const }
    : {
        type: "http-stream" as const,
        options: {
          port: internalPort,
          host: "127.0.0.1",
          endpoint: mcpEndpoint,
          responseMode: (process.env.MCP_RESPONSE_MODE as "batch" | "stream") || "stream",
          cors: {
            allowOrigin: process.env.MCP_CORS_ORIGIN || "*",
          },
        },
      };

const server = new MCPServer({
  name,
  version,
  basePath: __dirname,
  transport,
});

const apiPort = Number(process.env.API_PORT || 8766);

async function main() {
  if (transportMode !== "stdio") {
    startHttpApi(apiPort);
    startConnector({
      port: mcpPort,
      host: mcpHost,
      upstreamBase: `http://127.0.0.1:${internalPort}`,
      endpoint: mcpEndpoint,
    });
    console.log(`[zimatools] MCP interne (loopback) : http://127.0.0.1:${internalPort}${mcpEndpoint}`);
    console.log(`[zimatools] REST API : http://0.0.0.0:${apiPort}/api`);
  } else {
    console.error("[zimatools] MCP stdio pret (Cursor local, sans OAuth).");
  }
  await server.start();
}

main().catch((error) => {
  console.error("Erreur lors du demarrage du serveur:", error);
  process.exit(1);
});
