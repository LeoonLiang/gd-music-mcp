# gd-music-mcp

基于 [GD音乐台](https://music.gdstudio.xyz) API 的 MCP Server：在 AI 助手里搜索歌曲、解析网易云歌单、下载歌曲/歌单（mp3 320k，可选无损），并自动内嵌封面、歌词与 ID3 标签。

## ⚠️ 免责声明

- 本项目仅用于个人学习、研究与技术交流，**禁止商用**。
- 搜索、音频直链、歌词、封面数据全部来自第三方服务 **GD音乐台（music.gdstudio.xyz）**，其资源均来自网络，仅限本人学习参考，严禁下载、传播或商用；如涉侵权请联系删除。
- 使用本项目下载的任何内容请仅限个人离线收听，不要传播、分享或用于商业场景；喜欢请支持正版（开通会员 / 购买数字专辑）。
- 继续使用本项目即视为你已阅读并同意上述声明，因使用产生的任何后果由使用者自行承担。

## 功能 & 工具

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `list_sources` | 列出 GD 支持的音乐平台、可用性、限频与免责声明 | 无 |
| `search_songs` | 关键词搜索歌曲（默认网易云） | `keyword`、`source`、`count`、`page` |
| `get_playlist` | 获取网易云公开歌单曲目（网易云公开接口，无需登录） | `playlist`（ID 或链接）、`limit`、`offset` |
| `get_song_url` | 解析歌曲音频直链（带时效） | `id`、`source`、`br` |
| `download_song` | 下载单曲 + 歌词/封面 + ID3 标签 | `id` 或 `keyword`、`source`、`br`、`tag`、`dir` |
| `download_playlist` | 批量下载网易云歌单（可分批、自动跳过已下载） | `playlist`、`limit`、`offset`、`br`、`tag`、`dir` |

## 支持的音乐平台

来自 GD 音乐台官方文档（更新日期 2026-12-12）：

- **当前可用**：`netease`（网易云音乐）、`joox`（JOOX）、`bilibili`（哔哩哔哩）
- 文档同时列出但注明「部分音乐源暂未开放」：`tencent`（QQ音乐）、`kuwo`（酷我）、`tidal`、`qobuz`、`apple`、`ytmusic`、`spotify`（实际以下游接口返回为准）

说明：

- **歌单**：仅网易云支持（`get_playlist` / `download_playlist` 走网易云公开接口，仅公开歌单，私密歌单不支持）。
- **任意单曲**：所有平台都可 `search_songs` → `get_song_url` / `download_song`；`download_song` 也支持直接传 `keyword` 自动取搜索结果第一条。
- **音质**：`br=128/192/320` 为 mp3；`740=16bit 无损`、`999=24bit 无损`（通常返回 flac，不写 ID3 标签）。

## 安装

需要 Node.js ≥ 18（建议 20+）。

```bash
npm install
```

## 注册到 MCP 客户端

以常见的 `mcpServers` 配置为例（把路径换成你机器上的绝对路径）：

```json
{
  "mcpServers": {
    "gd-music-mcp": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/gd-music-mcp/src/server.js"],
      "env": {
        "MUSIC_DOWNLOAD_DIR": "/Users/you/Music/gd-music-downloads"
      }
    }
  }
}
```

环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MUSIC_DOWNLOAD_DIR` | `~/Music/gd-music-downloads` | 默认下载目录（可被工具参数 `dir` 覆盖） |
| `GD_API_BASE` | `https://music-api.gdstudio.xyz/api.php` | GD 音乐台 API 地址 |

## 使用示例

对话里直接对助手说：

- 「搜一下 netease 上的《晴天》，把第一条下下来」
- 「看看这个歌单有哪些歌：https://music.163.com/#/playlist?id=5361247792」
- 「帮我下载歌单 5361247792 的前 10 首」
- 「用 joox 搜一下某首歌并下载」

## 限频与续传

GD 音乐台上游限频：**10 秒内 ≤5 次请求、1 分钟内 ≤10 次请求**（429 频率超额 / 503 繁忙 / 521 过载熔断）。

- 内置滑动窗口限频队列（按 4 次/10 秒、9 次/分钟留余量）与自动退避重试（最多 4 次）。
- 批量下载请用 `limit`/`offset` 分批：默认每次 10 首；重复调用 `download_playlist` 会自动跳过已存在的文件（断点续传），中途失败的单曲下一轮会补齐。
- 解析出的直链带时间戳签名、有时效，服务会在解析后立即下载，无需手动处理。

## 文件输出

```
<输出目录>/
├── 歌手 - 歌名.mp3     # 已写入 ID3：标题/歌手/专辑/年份/内嵌封面/歌词(USLT)
└── 歌手 - 歌名.lrc     # 歌词文件（如有）
```

文件名会自动替换 `\ / : * ? " < > |` 等非法字符；已存在的文件不会重复下载。

## 项目结构

```
gd-music-mcp/
├── src/
│   ├── server.js      # MCP Server 入口，注册工具
│   ├── gd.js          # GD 音乐台客户端（搜索/直链/歌词/封面 + 限频重试）
│   ├── netease.js     # 网易云公开接口（歌单/曲目/歌词）
│   └── downloader.js  # 下载、封面/歌词、ID3 标签写入
├── test/
│   └── smoke.mjs      # MCP stdio 冒烟测试（真实调用工具）
├── package.json
└── README.md
```

## 冒烟测试

```bash
npm install
npm run smoke   # 通过 stdio 连接 server，真实调用各工具并下载 2 首测试歌曲到 /tmp
```

## 致谢

- 数据接口：[GD音乐台（music.gdstudio.xyz）](https://music.gdstudio.xyz)（CC BY-NC 4.0，仅限学习研究）

## License

MIT（代码）。使用本项目的 API 调用能力须同时遵守 GD音乐台 的 CC BY-NC 4.0 条款与免责声明。
