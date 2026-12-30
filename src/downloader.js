// 下载 + 元数据处理：音频流式落盘、封面/歌词获取、ID3 标签写入
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import NodeID3 from "node-id3";
import * as gd from "./gd.js";
import * as netease from "./netease.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function resolveOutputDir(dir) {
  const raw = dir || process.env.MUSIC_DOWNLOAD_DIR || path.join(os.homedir(), "Music", "gd-music-downloads");
  const expanded = raw.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.resolve(expanded);
}

export function sanitizeFileName(name) {
  const cleaned = String(name ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  return (cleaned || "untitled").slice(0, 120);
}

function audioExtFromUrl(url) {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    for (const ext of [".flac", ".m4a", ".wav", ".ogg"]) {
      if (pathname.endsWith(ext)) return ext;
    }
  } catch {
    // ignore
  }
  return ".mp3";
}

function detectImageMime(buf) {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  return "image/jpeg";
}

async function fetchBuffer(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function downloadFile(url, dest, { retries = 3 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const tmp = `${dest}.part`;
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
      const { size } = await fsp.stat(tmp);
      if (size < 1024) throw new Error(`文件过小（${size} 字节），可能不是有效音频`);
      await fsp.rename(tmp, dest);
      return size;
    } catch (err) {
      lastError = err;
      await fsp.rm(tmp, { force: true }).catch(() => {});
      if (attempt < retries) await sleep(1500 * attempt);
    }
  }
  throw lastError;
}

function writeTags(filePath, meta) {
  const tags = {};
  if (meta.title) tags.title = meta.title;
  if (meta.artist) tags.artist = meta.artist;
  if (meta.album) tags.album = meta.album;
  if (meta.year) tags.year = String(meta.year);
  if (meta.coverBuffer) {
    tags.image = {
      mime: detectImageMime(meta.coverBuffer),
      type: { id: 3, name: "front cover" },
      description: "cover",
      imageBuffer: meta.coverBuffer,
    };
  }
  if (meta.lyric) {
    tags.unsynchronisedLyrics = { language: "chi", text: meta.lyric };
  }
  if (!Object.keys(tags).length) return false;
  const result = NodeID3.update(tags, filePath);
  if (result !== true) {
    throw new Error(`ID3 写入失败：${result?.message || result}`);
  }
  return true;
}

function findExisting(outDir, baseName) {
  for (const ext of [".mp3", ".flac", ".m4a", ".wav"]) {
    const candidate = path.join(outDir, baseName + ext);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * 下载单曲。
 * track: { id, source, name, artist, album, year, coverUrl?, picId?, lyricId? }
 */
export async function downloadTrack(track, { source = "netease", br = "320", tag = true, dir } = {}) {
  const src = track.source || source;
  const outDir = resolveOutputDir(dir);
  await fsp.mkdir(outDir, { recursive: true });

  const baseName = sanitizeFileName(`${track.artist || "未知艺人"} - ${track.name || track.id}`);
  const existing = findExisting(outDir, baseName);
  if (existing) {
    return { status: "skipped", file: existing, reason: "文件已存在" };
  }

  const link = await gd.getUrl(src, track.id, br);
  const ext = audioExtFromUrl(link.url);
  const audioPath = path.join(outDir, baseName + ext);
  const bytes = await downloadFile(link.url, audioPath);

  let lyric = "";
  try {
    if (src === "netease") lyric = await netease.fetchLyric(track.id);
    if (!lyric) lyric = (await gd.getLyric(src, track.lyricId || track.id)).lyric;
  } catch {
    // 歌词失败不影响音频下载
  }

  let coverBuffer = null;
  try {
    let coverUrl = track.coverUrl || "";
    if (!coverUrl && track.picId) coverUrl = await gd.getPic(src, track.picId, 500);
    if (coverUrl) {
      coverUrl = coverUrl.replace(/^http:/, "https:");
      coverBuffer = await fetchBuffer(coverUrl);
    }
  } catch {
    // 封面失败不影响音频下载
  }

  if (lyric) {
    await fsp.writeFile(path.join(outDir, baseName + ".lrc"), lyric, "utf8");
  }

  let tagged = false;
  if (tag && ext === ".mp3") {
    try {
      tagged = writeTags(audioPath, {
        title: track.name,
        artist: track.artist,
        album: track.album,
        year: track.year,
        lyric,
        coverBuffer,
      });
    } catch {
      tagged = false;
    }
  }

  return {
    status: "downloaded",
    file: audioPath,
    bytes,
    br: link.br,
    cover: Boolean(coverBuffer),
    lyric: Boolean(lyric),
    tagged,
  };
}

/**
 * 批量下载网易云歌单（分页，重复运行自动跳过已下载文件）。
 */
export async function downloadPlaylist({ playlist, limit = 10, offset = 0, br = "320", tag = true, dir }) {
  const playlistId = netease.parsePlaylistId(playlist);
  const meta = await netease.fetchPlaylist(playlistId);
  const ids = meta.trackIds.slice(offset, offset + limit);
  const songs = await netease.fetchSongs(ids);
  const byId = new Map(songs.map((s) => [s.id, s]));
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);

  const results = [];
  for (const song of ordered) {
    const track = {
      id: song.id,
      source: "netease",
      name: song.name,
      artist: song.artist,
      album: song.album,
      year: song.year,
      coverUrl: song.cover ? `${song.cover}?param=500y500` : null,
    };
    try {
      const result = await downloadTrack(track, { br, tag, dir });
      results.push({ id: song.id, name: song.name, artist: song.artist, ...result });
    } catch (err) {
      results.push({
        id: song.id,
        name: song.name,
        artist: song.artist,
        status: "failed",
        reason: err?.message || String(err),
      });
    }
  }

  const summary = { downloaded: 0, skipped: 0, failed: 0 };
  for (const r of results) summary[r.status] = (summary[r.status] || 0) + 1;

  return {
    playlist: { id: meta.id, name: meta.name, trackCount: meta.trackCount },
    offset,
    requested: ordered.length,
    summary,
    results,
    remaining: Math.max(meta.trackCount - (offset + ids.length), 0),
  };
}
