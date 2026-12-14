# Crane 扩展路线图（参考 DSH 插件）

> 日期：2026-12-12 · 状态：提案 · 范围：Crane 扩展（MCP stdio，可带 MCP App UI，可独立分发单 exe）
>
> 方法：对照 DeepSeek Harness（DSH）现有插件 / bundle 清单，挑出对 Crane（Windows 桌面、本地优先、
> 云端市场分发）**用户价值高、可用 MCP 扩展落地、与现有能力不重复**的方向。DSH 的 bundle 名见文末附录。

## 现有 Crane 扩展（基线）

| 扩展 | 能力 |
|---|---|
| `crane-notify` | IM 推送（钉钉/飞书/企微/Slack/Telegram/webhook），带设置面板 |
| `crane-desktop-ops` | Windows 桌面自动化（窗口/截图/鼠标键盘/UIA） |
| 引擎内建技能 | `crane-doc-guide`（文档导读） |

缺口：文档处理、终端、定时、检索、音视频、Git/评审、感知反馈等。

## 评估维度

- **价值**：是否解决高频真实需求（尤其已出现的“批量改 docx 体系文件”这类）。
- **可实现性**：纯 Node/Python MCP stdio + 可选 HTML 面板即可，尽量无重原生依赖。
- **分发**：能在云端市场以单条 manifest 发布；必要时可打独立单 exe。
- **不重复**：避免与引擎内建（工具调用/文件/搜索）重叠。

---

## Tier 1（先做，价值/成本比最高）

### 1. Office 文档套件 `crane-office` ★最推荐
- **参考 DSH**：`dsh-office-kit` / `dsh-skill-office` / `dsh-client-ui-sidebar-documentpreview`
- **理由**：用户真实痛点就是“批量改 docx 的 header/footer、多文件体系文件修改”。直接用 python-docx/openpyxl/python-pptx，无需重引擎。
- **工具面**：`docx_read`、`docx_replace_text`、`docx_header_footer`、`docx_batch`（目录批处理）、`xlsx_read/write`、`pptx_read/replace`、`pdf_extract_text`、`doc_preview`（转 HTML/PNG）。
- **UI**：文档预览面板（docx/xlsx/pptx/pdf），显示改动前后 diff、批量进度。
- **落地**：Python 依赖 `python-docx/openpyxl/python-pptx/pypdf`；安装时 `install_deps`。可先做 docx 单点，快速见效。

### 2. 长驻终端 `crane-terminal`
- **参考 DSH**：`dsh-experimental-terminal-bundle`（`dsh-terminal` + `terminal-panel` + `tool-terminal`）
- **理由**：agent 需要跑长命令、看输出、多命令复用同一 shell；Crane 目前只能一次性执行。
- **工具面**：`term_start`、`term_write`、`term_read`、`term_resize`、`term_list`、`term_kill`。
- **UI**：侧栏/面板内嵌终端（xterm.js），可见、可交互。
- **落地**：Node `node-pty`（需预编译二进制）或 PowerShell 子进程封装；注意跨平台。

### 3. 本地检索 / 知识库 `crane-knowledge`
- **参考 DSH**：`dsh-experimental-session-search`（`tool-session-query`）+ Bailian 知识库思路
- **理由**：把历史会话、本机文档变成可检索知识，减少重复解释。
- **工具面**：`kb_index`（目录/文件）、`kb_search`（BM25/向量）、`kb_read`、`session_search`。
- **UI**：检索面板 + 引用高亮。
- **落地**：本地 SQLite + FTS5 起步（纯 Node），后续可选接云端 embedding。

## Tier 2（做成亮点）

### 4. 定时任务 `crane-schedule`
- **参考 DSH**：`dsh-schedule` + `dsh-tool-schedule`（cron 触发 agent 任务，UI 管理）
- **工具面**：`schedule_create/list/edit/delete`（rrule）；到点由扩展唤起会话或直接跑扩展内任务。
- **UI**：任务列表 + 下次触发时间 + 运行记录。

### 5. Git / 变更请求面板 `crane-git`
- **参考 DSH**：`dsh-experimental-forge`（forge-github / forge-session / forge-panel）+ `worktree`
- **工具面**：`git_status/diff/log`、`worktree_create/remove`、`pr_create`、`review_comments`。
- **UI**：变更请求面板（diff + 评论），GitHub PR 集成。
- **落地**：调用本机 `git`；GitHub 用 token（凭据走安全存储，不进上下文）。

### 6. 语音输入 + 朗读 `crane-voice`
- **参考 DSH**：`dsh-experimental-voice-input-bundle`（SenseVoice 本地 STT）、TTS 相关
- **工具面**：`stt_transcribe`、`tts_speak`；前端加麦克风按钮/朗读按钮。
- **落地**：本地 SenseVoice（首次下载运行时）或系统 TTS；注意体积。

### 7. 网页搜索/抓取 `crane-web`
- **参考 DSH**：`dsh-web` / `web-search-deepseek` / `web-fetch-http`
- **理由**：若引擎未内置或用户想自选搜索源（Bing/Serper/Tavily）。
- **工具面**：`web_search`、`web_fetch`（转 markdown）。

## Tier 3（增强/锦上添花）

### 8. 桌面自动化增强 `crane-desktop-ops`（升级现有）
- **参考 DSH**：`dsh-cua-bundle`（Computer Use）+ 现有 UIA
- **增量**：截图 + OCR/元素锚点、录制回放、更稳的点击定位。

### 9. 回答反馈 `crane-feedback`
- **参考 DSH**：`dsh-message-feedback` / `ui-message-feedback`
- **能力**：回答点赞/点踩 + 备注，汇总到云端，喂给质量改进。成本低。

### 10. 工具授权 LLM 审查 `crane-guard`
- **参考 DSH**：`dsh-experimental-auto-review`（逐工具 LLM 授权审查）
- **能力**：给 Crane 权限“自动”档加一层 LLM 审查，降低危险命令误放行。

### 11. 市场发现页 + 个性化推荐
- **参考 DSH**：`dsh-experimental-plugin-market`（Discover）+ `dsh-personalized-recommendations`
- **能力**：Crane 云端市场已有索引，补“发现/推荐”UI 与一键安装。

### 12. 会话统计 / 回合大纲
- **参考 DSH**：`dsh-session-stats` / `dsh-session-turn-outline`
- **能力**：token/成本/回合概览、长会话大纲导航。

---

## 建议的 MVP 顺序

1. **crane-office**（docx 批量改 + 预览）——直接命中当前需求，最快见效。
2. **crane-terminal**（长驻终端）——agent 通用能力，使用面广。
3. **crane-schedule**（定时任务）——差异化亮点，UI 好做。
4. 其余按反馈迭代。

## 与市场/审核衔接

- 每个扩展产出 `marketplace/extensions/<id>.json` 清单（含 `install.files` 的 sha256 指针）。
- 走 `scripts/publish-marketplace-seed.ps1` 一键发布到云端市场；第三方扩展仍走“投稿→管理员审核”。
- 需要独立分发的（如 office 需 Python 运行时）可用 `scripts/build-app-bundle.mjs` 打单 exe。

## 附录：DSH 相关插件 / bundle（参考来源）

- 文档/Office：`dsh-office-kit`、`dsh-skill-office`、`dsh-client-ui-sidebar-documentpreview`
- 终端：`dsh-experimental-terminal-bundle`（`dsh-terminal`/`dsh-terminal-panel`/`dsh-tool-terminal`）
- 检索：`dsh-experimental-session-search`、`dsh-session-query-sqlite`、`dsh-tool-session-query`
- 定时：`dsh-schedule`、`dsh-tool-schedule`
- Git/评审：`dsh-experimental-forge*`、`dsh-experimental-tool-worktree`
- 语音：`dsh-experimental-voice-input-bundle`（SenseVoice）、TTS
- 网页：`dsh-web`、`dsh-web-search-deepseek`、`dsh-web-fetch-http`
- 反馈/推荐：`dsh-message-feedback`、`dsh-experimental-plugin-market`、`dsh-personalized-recommendations`
- 安全：`dsh-experimental-auto-review`
- 计算机使用：`dsh-cua-bundle`
- 统计：`dsh-session-stats`、`dsh-session-turn-outline`
