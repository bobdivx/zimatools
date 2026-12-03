import { test } from "node:test";
import assert from "node:assert/strict";
import { MCP_CATEGORIES, mcpCategories } from "../src/lib/mcpCatalog.js";
import { loadRealTools } from "../src/lib/toolRegistry.js";

test("catalogue UI = outils réellement chargés par le serveur MCP", async () => {
  const real = (await loadRealTools()).map((t) => t.name).sort();
  const catalog = (await mcpCategories()).flatMap((c) => c.tools.map((t) => t.name)).sort();
  assert.deepEqual(catalog, real);
  assert.equal(real.length, 19);
  assert.equal(real.includes("MoveFiles"), false);
  assert.ok((await mcpCategories()).every((c) => c.tools.every((t) => t.enabled)));
});

test("les métadonnées statiques ne référencent que des outils qui existent", async () => {
  const real = new Set((await loadRealTools()).map((t) => t.name));
  for (const cat of MCP_CATEGORIES) for (const tool of cat.tools) assert.ok(real.has(tool.name), `${tool.name} n'est pas un outil chargé`);
});
