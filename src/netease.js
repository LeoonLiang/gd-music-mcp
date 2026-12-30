// 网易云音乐公开 Web 接口（无需登录，仅支持公开歌单）
const API_BASE = "https://music.163.com";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const HEADERS = { "User-Agent": UA, Referer: `${API_BASE}/`, Accept: "application/json" };

export function parsePlaylistId(input) {
  const text = String(input ?? "").trim();
  for (const pattern of [/[?&#]id=(\d+)/, /playlist\/(\d+)/, /^(\d+)$/]) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  throw new Error(`无法识别歌单「${text}」：请传入歌单 ID 或 music.163.com 歌单链接`);
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`网易云接口 HTTP ${res.status}: ${url}`);
  return res.json();
}

export async function fetchPlaylist(playlistId) {
  const data = await getJson(
    `${API_BASE}/api/v6/playlist/detail?id=${encodeURIComponent(playlistId)}`,
  );
  const playlist = data?.playlist;
  if (data?.code !== 200 || !playlist) {
    throw new Error(
      `获取歌单失败（code=${data?.code ?? "?"}）：请确认歌单 ID 正确且为公开歌单（私密歌单需要登录态，本服务不支持）`,
    );
  }
  const trackIds = (playlist.trackIds || []).map((t) => String(t.id));
  return {
    id: String(playlist.id ?? playlistId),
    name: playlist.name ?? "",
    trackCount: playlist.trackCount ?? trackIds.length,
    cover: playlist.coverImgUrl || null,
    trackIds,
  };
}

export async function fetchSongs(ids) {
  const out = [];
  const chunkSize = 200;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    // 与网页端一致：ids=[1,2,3] 字面量（仅编码方括号，逗号保持原样）
    const param = `%5B${chunk.join(",")}%5D`;
    const data = await getJson(`${API_BASE}/api/song/detail/?ids=${param}`);
    for (const song of data?.songs || []) {
      const artists = (song.artists || []).map((a) => a.name).filter(Boolean);
      const publishTime = song.album?.publishTime;
      const year =
        publishTime && Number.isFinite(new Date(publishTime).getFullYear())
          ? new Date(publishTime).getFullYear()
          : null;
      out.push({
        id: String(song.id),
        name: song.name ?? "",
        artists,
        artist: artists.join(", "),
        album: song.album?.name ?? "",
        cover: song.album?.picUrl || song.album?.blurPicUrl || null,
        year,
        durationMs: song.duration ?? null,
      });
    }
  }
  return out;
}

export async function fetchLyric(songId) {
  const data = await getJson(
    `${API_BASE}/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&kv=1&tv=-1`,
  );
  return data?.lrc?.lyric || "";
}
