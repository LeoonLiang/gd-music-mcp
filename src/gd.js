// GD 音乐台 API 客户端（https://music-api.gdstudio.xyz/api.php）
// 上游限频：10 秒内 ≤5 次、1 分钟内 ≤10 次；本模块统一排队留余量并做退避重试。
// 接口由 GD Studio 提供（CC BY-NC 4.0），仅限学习研究，禁止商用。

const DEFAULT_BASE = "https://music-api.gdstudio.xyz/api.php";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

export const SOURCES = [
  { id: "netease", name: "网易云音乐", available: true, playlist: true },
  { id: "joox", name: "JOOX", available: true, playlist: false },
  { id: "bilibili", name: "哔哩哔哩", available: true, playlist: false },
  { id: "tencent", name: "QQ音乐", available: false, playlist: false },
  { id: "kuwo", name: "酷我音乐", available: false, playlist: false },
  { id: "tidal", name: "TIDAL", available: false, playlist: false },
  { id: "qobuz", name: "Qobuz", available: false, playlist: false },
  { id: "apple", name: "Apple Music", available: false, playlist: false },
  { id: "ytmusic", name: "YouTube Music", available: false, playlist: false },
  { id: "spotify", name: "Spotify", available: false, playlist: false },
];

export const SOURCE_IDS = SOURCES.map((s) => s.id);
export const BR_CHOICES = ["128", "192", "320", "740", "999"];

export class GdApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "GdApiError";
    this.status = status;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 滑动窗口限频：最多 4 次/10s、9 次/60s（比上游的 5 和 10 各留 1 次余量）
class SlidingWindowLimiter {
  constructor({ max10s = 4, max60s = 9, marginMs = 300 } = {}) {
    this.max10s = max10s;
    this.max60s = max60s;
    this.marginMs = marginMs;
    this.stamps = [];
    this.tail = Promise.resolve();
  }

  schedule(task) {
    const run = this.tail.then(async () => {
      for (;;) {
        const wait = this.waitMs(Date.now());
        if (wait <= 0) break;
        await sleep(wait);
      }
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 60000);
      this.stamps.push(now);
      return task();
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  waitMs(now) {
    const in10 = this.stamps.filter((t) => now - t < 10000);
    let wait = 0;
    if (in10.length >= this.max10s) {
      wait = Math.max(wait, in10[0] + 10000 + this.marginMs - now);
    }
    if (this.stamps.length >= this.max60s) {
      wait = Math.max(wait, this.stamps[0] + 60000 + this.marginMs - now);
    }
    return wait;
  }
}

const limiter = new SlidingWindowLimiter();

function buildUrl(params) {
  const base = process.env.GD_API_BASE || DEFAULT_BASE;
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function request(params) {
  const url = buildUrl(params);
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try {
      res = await limiter.schedule(() =>
        fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } }),
      );
    } catch (err) {
      lastError = err;
      if (attempt < 4) await sleep(2000 * attempt);
      continue;
    }

    const text = await res.text();
    let data;
    let parsed = false;
    try {
      data = JSON.parse(text);
      parsed = true;
    } catch {
      // 上游偶发返回非 JSON（限流页/错误页），视作临时故障
    }

    if (res.ok && parsed) return data;

    lastError = new GdApiError(
      parsed
        ? `GD 音乐台返回错误（HTTP ${res.status}）`
        : `GD 音乐台返回非 JSON 内容（HTTP ${res.status}）`,
      res.status,
    );

    if (attempt < 4) {
      // 429 频率超额 / 503 繁忙 / 521 过载熔断
      await sleep(res.status === 429 ? 15000 : 5000 * attempt);
    }
  }
  throw lastError;
}

export async function search(source, keyword, { count = 10, page = 1 } = {}) {
  const limit = Math.min(Math.max(count, 1), 20);
  const data = await request({
    types: "search",
    source,
    name: keyword,
    count: limit,
    pages: Math.max(page, 1),
  });
  if (!Array.isArray(data)) {
    throw new GdApiError("搜索接口返回格式异常", 200);
  }
  // 部分源（如 joox）会忽略 count 参数返回整页，这里按请求条数截断
  return data.slice(0, limit);
}

export async function getUrl(source, id, br = "320") {
  const data = await request({ types: "url", source, id, br });
  if (!data || !data.url) {
    throw new GdApiError(
      `未获取到音频直链（${source}/${id}）：可能无版权、需会员或该平台暂不可用`,
      200,
    );
  }
  return {
    url: data.url,
    br: data.br ?? Number(br),
    size: data.size ?? null,
  };
}

export async function getLyric(source, id) {
  const data = await request({ types: "lyric", source, id });
  return {
    lyric: data?.lyric || "",
    tlyric: data?.tlyric || "",
  };
}

export async function getPic(source, picId, size = 500) {
  const data = await request({ types: "pic", source, id: picId, size });
  return data?.url || "";
}
