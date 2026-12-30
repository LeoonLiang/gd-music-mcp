#!/usr/bin/env node
// gd-music-mcp：基于 GD 音乐台 API 的 MCP Server
// 免责声明：下载数据来自 GD音乐台(music.gdstudio.xyz)，资源来自网络，仅限个人学习收藏，严禁传播或商用。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as gd from "./gd.js";
import * as netease from "./netease.js";
import { downloadPlaylist, downloadTrack, resolveOutputDir } from "./downloader.js";

const server = new McpServer({ name: "gd-music-mcp", version: "0.1.0" });

const ok = (data) => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});
const fail = (err) => ({
  content: [{ type: "text", text: `错误：${err?.message || err}` }],
  isError: true,
});

const sourceSchema = z
  .enum(gd.SOURCE_IDS)
  .optional()
  .describe("音乐平台，默认 netease。当前可用：netease、joox、bilibili（其余平台上游暂可能不可用）");
const brSchema = z
  .enum(gd.BR_CHOICES)
  .optional()
  .describe("音质：128/192/320 为 mp3；740=16bit 无损、999=24bit 无损，默认 320");

server.registerTool(
  "list_sources",
  {
    title: "列出可用音乐平台",
    description:
      "列出 GD音乐台 支持的音乐平台及当前可用性、音质选项、限频说明与免责声明。数据来自 GD音乐台(music.gdstudio.xyz)，仅限个人学习收藏，严禁传播或商用。",
    inputSchema: {},
  },
  async () =>
    ok({
      attribution: "搜索/直链/歌词/封面数据来自 GD音乐台 (music.gdstudio.xyz)",
      disclaimer:
        "资源均来自网络，仅限本人学习参考，严禁下载、传播或商用；如涉侵权请联系删除。喜欢请支持正版。",
      rateLimit:
        "上游限频：10 秒内 ≤5 次、1 分钟内 ≤10 次请求。本服务内置限频队列与退避重试；批量下载请用 limit/offset 分批调用并重复运行（已存在文件自动跳过）。",
      quality: "br=128/192/320 为 mp3（可写 ID3 标签）；br=740/999 为无损（通常 flac，不写标签）。",
      playlistNote: "歌单解析仅支持网易云音乐公开歌单；其他平台请用 search_songs + download_song / get_song_url。",
      outputDir: resolveOutputDir(),
      sources: gd.SOURCES.map((s) => ({
        id: s.id,
        name: s.name,
        availableNow: s.available,
        playlistSupported: s.playlist,
        note: s.available
          ? "当前可用（GD 官方文档 2026-12-12 标注）"
          : "GD 文档列出，但注明部分音乐源暂未开放，实际可用性以接口返回为准",
      })),
    }),
);

server.registerTool(
  "search_songs",
  {
    title: "搜索歌曲",
    description:
      "按关键词在指定平台搜索歌曲（数据来自 GD音乐台）。返回候选列表（含 id、歌名、歌手、专辑），把 id 传给 download_song / get_song_url 即可下载或解析直链。",
    inputSchema: {
      keyword: z.string().min(1).describe("搜索关键词：歌名、歌手或专辑名"),
      source: sourceSchema,
      count: z.number().int().min(1).max(20).optional().describe("返回条数 1-20，默认 10"),
      page: z.number().int().min(1).max(10).optional().describe("页码，默认 1"),
    },
  },
  async ({ keyword, source = "netease", count = 10, page = 1 }) => {
    try {
      const hits = await gd.search(source, keyword, { count, page });
      return ok({
        source,
        keyword,
        count: hits.length,
        results: hits.map((h, i) => ({
          index: i + 1,
          id: String(h.id),
          name: h.name,
          artist: (h.artist || []).join(", "),
          album: h.album || "",
          source: h.source || source,
        })),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_playlist",
  {
    title: "获取网易云歌单曲目",
    description:
      "获取网易云音乐公开歌单的名称和曲目列表（走网易云公开接口，不需要登录）。返回的曲目 id 可用于 download_playlist / download_song / get_song_url。",
    inputSchema: {
      playlist: z.string().describe("网易云歌单 ID 或歌单链接（music.163.com）"),
      limit: z.number().int().min(1).max(200).optional().describe("最多返回多少首，默认 50"),
      offset: z.number().int().min(0).optional().describe("从第几首开始（0 起），默认 0"),
    },
  },
  async ({ playlist, limit = 50, offset = 0 }) => {
    try {
      const meta = await netease.fetchPlaylist(netease.parsePlaylistId(playlist));
      const ids = meta.trackIds.slice(offset, offset + limit);
      const songs = await netease.fetchSongs(ids);
      const byId = new Map(songs.map((s) => [s.id, s]));
      const tracks = ids
        .map((id) => byId.get(id))
        .filter(Boolean)
        .map((s, i) => ({
          index: offset + i + 1,
          id: s.id,
          name: s.name,
          artist: s.artist,
          album: s.album,
          year: s.year,
          durationSec: s.durationMs ? Math.round(s.durationMs / 1000) : null,
        }));
      return ok({
        playlist: { id: meta.id, name: meta.name, trackCount: meta.trackCount },
        offset,
        returned: tracks.length,
        tracks,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_song_url",
  {
    title: "解析歌曲直链",
    description:
      "通过 GD音乐台 解析歌曲的音频直链（带时效，通常指向平台 CDN）。支持多平台；id 可来自 search_songs 或网易云歌曲 ID。",
    inputSchema: {
      id: z.string().describe("曲目 ID（search_songs 返回的 id，或网易云歌曲 ID）"),
      source: sourceSchema,
      br: brSchema,
    },
  },
  async ({ id, source = "netease", br = "320" }) => {
    try {
      const info = await gd.getUrl(source, id, br);
      return ok({
        source,
        id: String(id),
        ...info,
        note: "直链带时效，请尽快使用；数据来自 GD音乐台，仅限个人学习收藏",
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "download_song",
  {
    title: "下载单曲",
    description:
      "下载一首歌到本地：解析直链 → 下载音频 → 获取歌词/封面 → 写入 ID3 标签（歌名/歌手/专辑/年份/封面/歌词，仅 mp3）。二选一传 id（精确）或 keyword（搜索并取其第一条结果）。数据来源 GD音乐台，仅限个人离线收藏，严禁传播或商用。",
    inputSchema: {
      id: z.string().optional().describe("曲目 ID；与 keyword 二选一"),
      keyword: z.string().optional().describe("按关键词搜索并下载第一条结果；与 id 二选一"),
      source: sourceSchema,
      br: brSchema,
      tag: z.boolean().optional().describe("是否写入 ID3 标签（封面/歌词/年份），默认 true，仅 mp3 生效"),
      dir: z.string().optional().describe("保存目录；默认 $MUSIC_DOWNLOAD_DIR 或 ~/Music/gd-music-downloads"),
    },
  },
  async ({ id, keyword, source = "netease", br = "320", tag = true, dir }) => {
    try {
      if (!id && !keyword) throw new Error("请提供 id 或 keyword 之一");
      let track;
      let matched = null;
      let candidates = null;

      if (keyword) {
        const hits = await gd.search(source, keyword, { count: 5, page: 1 });
        if (!hits.length) throw new Error(`在 ${source} 平台没有搜到「${keyword}」`);
        const top = hits[0];
        candidates = hits.map((h) => ({
          id: String(h.id),
          name: h.name,
          artist: (h.artist || []).join(", "),
        }));
        matched = candidates[0];
        track = {
          id: String(top.id),
          source: top.source || source,
          name: top.name,
          artist: matched.artist,
          album: top.album || "",
          lyricId: String(top.lyric_id || top.id),
        };
      } else {
        track = { id: String(id), source, lyricId: String(id) };
      }

      // 网易云曲目：走网易云公开接口补全元数据（不占 GD 限频）
      if (track.source === "netease") {
        try {
          const [info] = await netease.fetchSongs([track.id]);
          if (info) {
            track.name = track.name || info.name;
            track.artist = track.artist || info.artist;
            track.album = track.album || info.album;
            track.year = track.year ?? info.year;
            track.coverUrl = info.cover ? `${info.cover}?param=500y500` : track.coverUrl;
          }
        } catch {
          // 元数据补全失败不阻塞下载
        }
      }
      track.name = track.name || `track-${track.id}`;
      track.artist = track.artist || "";
      track.album = track.album || "";

      const result = await downloadTrack(track, { source: track.source, br, tag, dir });
      return ok({ matched: matched || { id: track.id, name: track.name, artist: track.artist }, candidates, ...result });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "download_playlist",
  {
    title: "下载网易云歌单",
    description:
      "批量下载网易云公开歌单：逐首解析直链并下载 mp3，附歌词/封面并写入 ID3 标签。受上游限频约束，默认每次下 10 首（limit），用 offset 分批继续或重复调用（已下载的自动跳过）。数据来源 GD音乐台，仅限个人离线收藏，严禁传播或商用。",
    inputSchema: {
      playlist: z.string().describe("网易云歌单 ID 或歌单链接（music.163.com）"),
      limit: z.number().int().min(1).max(100).optional().describe("本次最多下载多少首，默认 10"),
      offset: z.number().int().min(0).optional().describe("从第几首开始（0 起），默认 0；分批下载用"),
      br: brSchema,
      tag: z.boolean().optional().describe("是否写入 ID3 标签，默认 true，仅 mp3 生效"),
      dir: z.string().optional().describe("保存目录；默认 $MUSIC_DOWNLOAD_DIR 或 ~/Music/gd-music-downloads"),
    },
  },
  async ({ playlist, limit = 10, offset = 0, br = "320", tag = true, dir }) => {
    try {
      const summary = await downloadPlaylist({ playlist, limit, offset, br, tag, dir });
      return ok({
        ...summary,
        hint:
          summary.remaining > 0
            ? `还有 ${summary.remaining} 首未处理，可用 offset=${offset + summary.requested} 继续，或稍后重复调用（已存在的文件会自动跳过）。`
            : "歌单已全部处理完。",
      });
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(
  `[gd-music-mcp] ready (output: ${resolveOutputDir()}) | 数据源 GD音乐台(music.gdstudio.xyz)，仅限个人学习收藏，严禁传播或商用`,
);
