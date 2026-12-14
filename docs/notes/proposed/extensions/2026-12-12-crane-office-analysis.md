# Crane 扩展深度分析：Office 文档套件（crane-office）

> 日期：2026-12-12 · 状态：**分析（未实现）** · 目标：先确认范围与技术路线，再动手。

## 0. 结论先行

- **最值得先做**：docx 批量处理（改 header/footer、正文字符串替换、跨文件批处理 + 预览）。
- **技术栈建议走纯 Node**（`jszip` + XML 直接操作 + `docx-preview` 预览），**不引入 Python 运行时**——这样扩展本身是自包含 npm 包，能进云端市场、也能打独立单 exe，部署面最小。
- MVP 只做「安全、可预测、保留原格式」的文本级操作，不做 Word 排版级重排。
- 有几个**必须先想清楚的风险点**（run 级拆分、多 section/奇偶首页 header、域代码/图片、跨 run 替换、并发与备份），见 §6。

---

## 1. 用户场景（来自真实反馈）

- 编辑 `上海RSQAS体系文件` 一类**多文件、成套的 docx**：批量改标题/编号/页眉页脚/落款等。
- 用户自己此前尝试的结论：「`Part` 对象没有直接 `_element`，改用**解压 docx（本质是 zip）直接改 `header*.xml` / `footer*.xml`**，最简单可靠。」
- 说明**核心诉求 = 直接、可控地改 XML 文本，而不是重排文档**。这与我们的技术路线一致。

## 2. 能力范围（建议的工具面）

MCP 工具（stdio），按 MVP → 增强分层：

### MVP（先做）
| 工具 | 作用 |
|---|---|
| `docx_inspect` | 读出 docx 结构：段落、样式名、sections、header/footer 种类（default/first/even）、是否含图片/域 |
| `docx_read_text` | 导出正文 + 各 header/footer 的纯文本（带定位标签） |
| `docx_replace` | 在**正文 / 指定 header-footer / 全部**做字符串替换；支持正则；跨 run 安全；`dry_run` 返回命中数 |
| `docx_set_header_footer` | 设置/替换某 section 的 header/footer 文本（保留样式，替换文本 run） |
| `docx_batch` | 对一个目录批量执行一次替换/设置，返回每文件改动数 + 失败清单；改前自动备份 |
| `docx_preview` | 返回单文件预览（见 §4 预览方案） |

### 增强（后续）
`xlsx_read/write`、`pptx_read/replace`、`pdf_extract_text`、`docx_insert_table`、`docx_mail_merge`（模板 + 数据表）、`docx_compare`（两版 diff）。

## 3. 技术路线对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **A. 纯 Node：`jszip` 解压 + 直接改 `word/document.xml` / `header*.xml` / `footer*.xml`** | 自包含、无外部运行时、可控、与用户思路一致；对 header/footer 文本最稳 | 需自己处理 run 拆分、XML 命名空间、保留其余部件 | **推荐（主路线）** |
| B. Python `python-docx` | API 友好、社区大 | 需 Python 运行时 → 打包/分发重；header/footer 支持有限，深层仍要 lxml | 备选，不首选 |
| C. 现成商业库（Aspose 等） | 功能全 | 收费/体积/授权 | 否 |
| D. `docxtemplater`/`pizzip` | 模板填充强 | 面向“占位符模板”，非自由替换；非开源全功能 | 特定场景可借 |

**预览**：
- 客户端 UI 用 `docx-preview`（浏览器端把 docx 渲染成 HTML）——保真度高、无需服务端转换，适合 MCP App 面板。**待验证**其对本项目 docx 的兼容性。
- 备选：`mammoth`（docx→HTML，偏“语义化”，保真一般，但轻）。

## 4. UI（MCP App 面板，须带 `data-crane-titlebar`）

- **首页**：拖入/选择目录 → 列出 docx（名称、section 数、含 header/footer 情况）→ 填“查找/替换”或“设置页眉页脚” → 预览命中 → 批量执行 → 进度 + 结果表（成功/跳过/失败原因）。
- **单文件预览**：`docx-preview` 渲染 + 高亮改动处。
- **安全默认**：改前把原文件备份到 `<file>.bak`（或 `_backup/` 目录），并在 UI 明示路径；支持“仅预览不写”。

## 5. 分发 / 打包

- **市场分发**：`marketplace/extensions/crane-office.json`，`install.cmd=node`，`install.files` 含 `src/server.mjs`、`ui/settings.html`、`package.json`、`README.md`；`has_ui=true`，`ui.resources` 指向面板 HTML。走 `scripts/publish-marketplace-seed.ps1` 发布。
- **依赖**：`jszip`（纯 JS）、`fast-xml-parser`（或 `@xmldom/xmldom` + 手写）、`docx-preview`（UI 端）。均纯 JS，`install_deps` 即可。
- **单 exe（可选）**：需要给非技术用户时可 `scripts/build-app-bundle.mjs` 打包（Node 运行时内嵌）。

## 6. 关键风险与技术难点（必须先解决）

1. **run 级文本拆分**：Word 常把一句话拆进多个 `<w:r><w:t>`，直接字符串替换会漏。需先把相邻 run 文本按段落拼接做匹配，再把替换结果回填到 run（或合并 run）。
2. **多 section / header 种类**：`first`/`even`/`default`；`titlePg`/`evenAndOddHeaders` 开关；linked headers。要正确定位每个 section 的引用关系（`w:headerReference`/`w:footerReference`）。
3. **域代码与图片**：页眉里的页码、日期是 `w:fldSimple`/`w:instrText`；图片在 `word/media`。替换文本时**不能破坏域/图片**。
4. **编号/自动域**：目录（TOC）、交叉引用依赖域，暴力改文本可能破坏；MVP 只改纯文本，遇域给出警告跳过。
5. **中文与编码**：XML UTF-8；注意全角空格/换行（`<w:br/>`、`<w:tab/>`）。
6. **并发与原子性**：批量写要“先备份→写临时文件→原子替换”，失败可回滚。
7. **.doc（旧二进制格式）不支持**：只支持 `.docx`；遇到 `.doc` 明确报错并建议转换。

## 7. 安全 / 权限

- 用户此前明确“不考虑安全性、给全本地文件能力”。仍做**最小防呆**：默认 `dry_run` 先预览、默认备份、危险操作（覆盖）需显式 `confirm`。不做网络上传，纯本地。

## 8. 工作量预估（粗估）

| 阶段 | 内容 | 估时 |
|---|---|---|
| P0 | docx zip/XML 读写内核 + run 级替换 + 单测 | 0.5–1 天 |
| P1 | header/footer 定位与设置（多 section/种类） | 0.5–1 天 |
| P2 | `docx_inspect/read/replace/set/batch` 工具封装 + 备份/回滚 | 0.5 天 |
| P3 | MCP App 面板（列表/查找替换/结果表 + docx-preview） | 1–1.5 天 |
| P4 | 市场 manifest + 发布 + 文档 + 边界测试 | 0.5 天 |

## 9. 验收标准（MVP）

- 对**真实的多文件成套 docx**：批量替换正文/页眉/页脚文本，命中数与预期一致，字体/字号/对齐/图片/页码域**不被破坏**。
- 打开 Word 无“需修复”提示（结构合法）。
- 每个被改文件留下备份；UI 能预览并列出每文件改动数。
- `.doc`/加密/含宏 docx 给出清晰报错而非静默破坏。

## 10. 待你确认的问题

1. **范围**：先只做 **docx**（正文替换 + 页眉页脚 + 批量 + 预览）？xlsx/pptx/pdf 放二期？
2. **运行形态**：接受**纯 Node（不依赖 Python）**吗？（我强烈建议，利于市场分发和单 exe）
3. **预览保真度**：用 `docx-preview` 浏览器端渲染够用吗？还是必须“像素级等同 Word”（那成本高很多）？
4. **备份策略**：`.bak` 同名备份 vs `_backup/时间戳/` 目录集中备份，你偏好哪种？
5. **是否要处理**：目录(TOC)/页码域、页眉图片、奇偶/首页不同页眉？这些会显著增加复杂度，建议 MVP 明确“只改纯文本，遇到域/图片保留并提示”。

---

## 附：其余候选的一页对比（非本次深挖）

| 候选 | DSH 参考 | 价值 | 成本 | 主要风险 | 建议批次 |
|---|---|---|---|---|---|
| crane-terminal 长驻终端 | `dsh-terminal`/terminal-bundle | 高（通用） | 中 | `node-pty` 原生编译/跨平台 | 第二批 |
| crane-knowledge 本地检索 | `session-search`/Bailian 知识库 | 中高 | 中 | 检索质量、索引更新 | 第二批 |
| crane-schedule 定时任务 | `dsh-schedule`/`tool-schedule` | 中高（差异化） | 中 | 后台常驻/唤醒会话 | 第二批 |
| crane-git 评审面板 | `forge`/`worktree` | 中 | 中高 | GitHub 凭据/权限 | 第三批 |
| crane-voice 语音 | `voice-input-bundle`(SenseVoice) | 中 | 中高 | 运行时体积/首次下载 | 第三批 |
| crane-web 搜索抓取 | `dsh-web` | 中 | 低 | 与引擎内建可能重叠 | 视内建能力 |
| crane-feedback 反馈 | `message-feedback` | 低中 | 低 | 需云端聚合 | 随时可做 |
