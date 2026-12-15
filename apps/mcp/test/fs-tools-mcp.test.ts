import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zima-fs-mcp-")));
const media = path.join(base, "media");
fs.mkdirSync(path.join(media, "Documents"), { recursive: true });
fs.writeFileSync(path.join(media, "Documents", "a.txt"), "alpha");
process.env.ZIMATOOLS_FS_ROOTS = media;
process.env.ZIMATOOLS_DATA_DIR = path.join(base, "data");
process.env.ZIMATOOLS_ADMIN_PASSWORD = "mcp-fs-admin";
delete process.env.ZIMAOS_API_TOKEN;
delete process.env.ZIMATOOLS_FS_WRITE;

const tool = async (file: string) => new (await import("../src/tools/" + file + ".js")).default();

describe("*_zimaos file tools over MCP (no ZIMAOS_API_TOKEN)", () => {
  it("get_file_info / list_directory / read / search / allowed dirs work without a ZimaOS token", async () => {
    const info = JSON.parse(await (await tool("GetfileinfoTool")).execute({ path: media + "/Documents" }));
    assert.equal(info.isDir, true);
    assert.equal(info.entries, 1);
    const ls: string = await (await tool("ListDirectory")).execute({ dir_path: media + "/Documents" });
    assert.match(ls, /\[FILE\] a\.txt/);
    assert.equal(await (await tool("ReadFile")).execute({ file_path: media + "/Documents/a.txt" }), "alpha");
    assert.match(await (await tool("SearchFile")).execute({ content_or_filename: "A.TXT" }), /a\.txt/);
    const allowed = JSON.parse(await (await tool("ListAllowedDirectoriesTool")).execute({}));
    assert.deepEqual(allowed.roots, [{ path: media, exists: true }]);
    assert.equal(allowed.write, false);
    const out = JSON.parse(await (await tool("GetfileinfoTool")).execute({ path: "/etc/passwd" }));
    assert.equal(out.reason, "outside_roots");
  });

  it("write tools refuse while writing is disabled", async () => {
    for (const [file, input] of [
      ["WriteFileTool", { path: media + "/Documents/b.txt", content: "x" }],
      ["EditFileTool", { path: media + "/Documents/a.txt", content: "x" }],
      ["CreatedirectoryTool", { path: media + "/Documents/new" }],
    ] as const) {
      const out = JSON.parse(await (await tool(file)).execute(input as any));
      assert.equal(out.ok, false);
      assert.equal(out.reason, "write_disabled");
    }
    assert.equal(fs.readFileSync(media + "/Documents/a.txt", "utf8"), "alpha");
    assert.equal(fs.existsSync(media + "/Documents/b.txt"), false);
  });
});
