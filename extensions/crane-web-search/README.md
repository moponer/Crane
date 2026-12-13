# crane-web-search

Crane 的联网搜索扩展：**无需 API key 即可搜索网页**，另带网页正文抓取。零第三方依赖（除 MCP SDK）。

## 为什么有它

Crane 的引擎只内置 shell / 文件读写 / 编辑，**没有联网搜索**。本扩展补上这块：

- `web_search`：搜索网页，返回标题、链接、摘要
- `web_fetch`：抓取一个页面并转成可读文本（近似 markdown）

## 引擎

| 引擎 | 是否需要 key | 说明 |
|---|---|---|
| **bing** | 不需要 | 走 `format=rss` 输出，结构稳定，**默认首选** |
| **duckduckgo** | 不需要 | html 端点，可能触发反爬（会明确报错并提示换引擎） |
| **brave** | 需要 `CRANE_BRAVE_API_KEY` | 质量与稳定性最好 |
| **serper** | 需要 `CRANE_SERPER_API_KEY` | Google 结果 |

默认顺序 `bing → duckduckgo`，可用环境变量覆盖：

```bash
CRANE_WEB_SEARCH_ENGINE=bing      # 或 duckduckgo / brave / serper
CRANE_BRAVE_API_KEY=...           # 可选
CRANE_SERPER_API_KEY=...          # 可选
```

## 工具

| 工具 | 参数 | 作用 |
|---|---|---|
| `web_search` | `query`、`count`（1–20）、`engine`（auto/bing/duckduckgo/brave/serper） | 搜索并返回结果数组 |
| `web_fetch` | `url`、`maxChars`（500–50000） | 抓正文，返回 `{url,title,chars,truncated,text}` |
| `web_search_engines` | — | 列出引擎、是否免费、是否已配 key |
| `web_search_test` | `engine` | 面板用：连通性测试（模型不可见） |

## 面板

「更多 → 应用」里打开「联网搜索」：

1. 输入关键词回车即可搜索，可切换引擎；
2. 顶部显示各引擎状态（绿色=可用，红色=需要 key）；
3. 每条结果可点「抓取正文」，在下方查看正文。

## 安全

- `web_fetch` **只允许 http/https**，并拒绝 `localhost`、`127.0.0.1`、`10.x`、`192.168.x`、`172.16-31.x`、`169.254.x`、`::1`、`.local`、`.internal` —— 防止提示注入把请求打到内网或云元数据服务。
- 单页最大 5MB，超时 20s，正文默认截断 8000 字符。
- 搜索走公开端点，不携带任何本地凭据。

## 已知边界

- 免费引擎靠解析公开端点，**页面结构变化可能失效**；失败时会明确报错并提示换引擎或配 key。
- DuckDuckGo 对数据中心 IP 常触发反爬（返回 202 异常页），此时自动回退 bing。
- 不做 JS 渲染：纯前端渲染的页面只能抓到骨架，正文可能为空。

## 开发

```bash
cd extensions/crane-web-search
npm install
node --test test/*.test.mjs                    # 解析/防护测试（离线）
CRANE_WEB_SEARCH_LIVE=0 node --test test/*.test.mjs   # 跳过联网用例
node src/server.mjs                            # 以 MCP stdio 启动
```

测试样本 `test/fixtures/bing-rss.xml` 是真实 Bing 响应的裁剪版，用于锁定解析逻辑。
