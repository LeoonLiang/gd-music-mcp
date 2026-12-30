// MCP stdio 冒烟测试：通过 SDK 客户端真实调用各工具
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, "..", "src", "server.js");
const outDir = process.env.SMOKE_DIR || "/tmp/gd-music-mcp-smoke";
fs.rmSync(outDir, { recursive: true, force: true });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: { ...process.env, MUSIC_DOWNLOAD_DIR: outDir },
});
const client = new Client({ name: "gd-music-mcp-smoke", version: "0.0.1" });
await client.connect(transport);

const textOf = (res) => (res.content || []).map((c) => c.text || "").join("\n");
async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  console.log(`\n### ${name} ${JSON.stringify(args)}${res.isError ? " [ERROR]" : ""}`);
  console.log(textOf(res).slice(0, 2000));
  if (res.isError) throw new Error(`tool ${name} failed`);
  return JSON.parse(textOf(res));
}

try {
  const tools = await client.listTools();
  console.log("tools:", tools.tools.map((t) => t.name).join(", "));

  await call("list_sources", {});
  await call("get_playlist", { playlist: "5361247792", limit: 3 });
  await call("search_songs", { keyword: "blue", source: "netease", count: 3 });
  await call("get_song_url", { id: "360855" });

  const song = await call("download_song", { id: "360855" });
  console.log(
    "audio exists:",
    fs.existsSync(song.file),
    "| tagged:",
    song.tagged,
    "| cover:",
    song.cover,
    "| lyric:",
    song.lyric,
  );

  const batch = await call("download_playlist", { playlist: "5361247792", offset: 4, limit: 1 });
  console.log("batch summary:", batch.summary, "remaining:", batch.remaining);

  const again = await call("download_playlist", { playlist: "5361247792", offset: 4, limit: 1 });
  console.log("second run (should skip):", again.summary);

  for (const [source, keyword] of [
    ["joox", "晴天"],
    ["bilibili", "晴天"],
  ]) {
    try {
      const r = await call("search_songs", { keyword, source, count: 2 });
      console.log(`${source} probe ok, results:`, r.count);
    } catch (err) {
      console.log(`${source} probe failed:`, err.message);
    }
  }

  console.log("\nSMOKE OK");
} finally {
  await client.close();
}
