# Decision Note: 引擎换 goose（ACP），UI 换不换 GPUI 用门槛决

Status: proposed — 2026-11-28 用户拍板「修修补补不如全部删除重构，直接采用开源的」。
本文只记录**换什么、删什么、按什么顺序换**；不记录实现细节（实现随分支走）。

## Decision

### 1. 引擎：整体换成 goose，Hermix 只做客户端 + 产品壳

- **goose**（`aaif-goose/goose`，原 `block/goose`）：Rust、Apache-2.0、
  Linux Foundation AAIF 治理、原生桌面端（macOS/Linux/Windows）、MCP 原生、
  **ACP**（Agent Client Protocol）。
- 官方明确支持我们要的形态：*"The pre-built goose binary can also serve as the
  agent behind any ACP application you build. goose Desktop works this way,
  connecting to a local goose server over ACP."* —— 即「别人的引擎 + 我们的 UI」
  是上游的一等用法，不是我们发明的接法。
- 迁移形态：**M0 先用 ACP 边车**（不动现有 UI）；parity 达标后再决定是否改成
  `oi-kit-*` 库内嵌（见 Alternatives：alpha + Rust 1.95）。

### 2. 删除边界（引擎层全删，产品层全留）

**删**（换成上游实现）：

| crate | 删除内容 | 替代 |
|---|---|---|
| `hermix-agent` | agent loop、prompt_assembly、directions、路由、收敛检测、子代理编排、compaction | goose 的 state machine / context management |
| `hermix-tools` | dispatch、approval、30+ 工具实现 | goose tools + MCP 扩展 |
| `hermix-environments` | sandbox / exec / pty / account sandbox | goose 权限模式与执行层 |
| `hermix-intelligence` | tool router、thinking modes、domain mode | 上游 provider/routing |

**留**（goose 没有、且是产品价值）：

- Tauri UI、relay、安装/更新、`hermix-config` 的路径与迁移逻辑；
- 记忆/技能**数据**（`~/.hermix`），技能改为 goose recipes / MCP 扩展；
- 自定义应用、工作台、预览、浏览器查看器；
- 中文文案与审批卡交互；
- 我们独有的能力（`storage_clean`、cron、HA、custom apps、win_*）→ 包成
  **MCP 扩展**，goose 原生消费 MCP。

**不做**：fork goose Desktop 换皮。那会丢掉现有 UI/relay/业务，且等于接手
另一个产品，不是重构。

### 3. UI：目标是**去掉 WebView2**，GPUI 是候选，按门槛决

用户 2026-11-28 明确目标：**不是换 UI 框架，是去掉 WebView2 依赖**（便携、零安装、
不再受 WebView2 运行时/白屏/内存影响）。当前 WebView2 的使用面：

| 表面 | 现状 | 去 WebView2 的替代 |
|---|---|---|
| 主窗口（React + Tailwind） | Tauri 的 WebView2 | GPUI（Win32 + DirectWrite + D3D11） |
| 自定义应用 | **每个应用一个 `hx-shell.exe`（wry/WebView2）+ `WebView2Loader.dll`** | 声明式原生 UI（无 JS），或保留为独立可选运行时 |
| 工作台画布 | 主 WebView2 里的 `<iframe>` | 原生文档/画布渲染 |
| 预览层 | web 渲染器（PDF/图片/pptx/docx） | 原生：图片 `image`、PDF `hayro`/pdfium、office 文本抽取 |
| Markdown / 代码块 / Mermaid | react-markdown + 高亮 + `dangerouslySetInnerHTML` + JS Mermaid | `pulldown-cmark` + `syntect`；**Mermaid 降级为代码块**（无 JS 引擎） |
| 浏览器自动化查看器 | 独立进程，wry/WebView2 | 外置到系统浏览器 / 可选 Chromium 组件 |

**产品层必须拍板的一件事**：自定义应用是「用户写的 HTML/JS」。没有 web 引擎就没有
任意 JS 运行时——要么接受**声明式应用**（清单/组件，无 JS，宿主原生渲染），要么
把自定义应用保留为可选的 WebView2 运行时（那就不是「零 WebView2」）。

**用户 2026-11-28 选择：A（真·零 WebView2），且自定义应用直接移除**——不做声明式
重定义、不做兼容层。`hermix-plugin`（含 `hx-shell.exe`、`WebView2Loader.dll`、
校验规则）、`custom_app_manager` 工具、`/api/custom-apps` 路由与前端页面、打包
链路里的 loader/sidecar 全部删除。浏览器自动化不再内置，改为交给系统浏览器
（可选组件另议）。

**GPUI spike 门槛（全过才换，任一不过就停在 Tauri / 换 egui）**：

1. **G1 中文输入法**：Win32 + DirectWrite 下多行输入框的中文 IME 组字、候选窗、
   光标、粘贴、撤销全部正常（本产品第一用户语言是中文）。
2. **G2 长会话**：1 万条消息的虚拟滚动 60fps；流式 Markdown + 代码高亮的增量
   渲染不闪烁。
3. **G3 Web 表面替代**：自定义应用/工作台的声明式方案跑通一个真实应用；预览层
   的 PDF/图片/office 用原生渲染达到可接受画质。
4. **G4 无障碍**：UIA 树可用（现有产品有 `aria-label`、语义标签纪律）。
5. **G5 交付**：单二进制体积、启动时间、崩溃恢复、自动更新路径，且**安装包里不再
   出现 `WebView2Loader.dll`**。

## Alternatives considered

| 方案 | 结论 | 理由 |
|---|---|---|
| **goose + ACP（选定）** | 采用 | Rust / Apache-2.0 / Windows 原生桌面 / ACP 就是「自带 UI」的官方形态 / v1.41 |
| Codex app-server | 备选 | 同样 Apache-2.0、Rust、JSON-RPC；但产品是 coding-first，官方 tour 标注 Windows 沙箱走 WSL2（原生 `windows-sandbox-rs` 正在换 MXC）。我们要的是通用桌面助手，不是编码器 |
| `oi-kit-*` 库内嵌 | 暂缓 | crates.io 上是 `0.1.0-alpha.16`（2026-11-25 发布，2 个版本，305 次下载），**要求 Rust 1.95**（本机 1.92）。等 parity 稳定后重估 |
| 继续修补现有引擎 | 否决 | 2026-11-27/28 两轮已证明：工具名在 6 处各写一份、提示词推荐不存在的工具、执行器没有边界。这是结构性缺陷，不是个案 |
| 引擎 + UI 同时换成 GPUI | 否决（拆成 M0 与 M0' 两段） | 双变量同时改，故障不可归因；GPUI 0.2、pre-1.0，且「无 webview」正是目标而非缺陷——但它把自定义应用/预览的重写一并压上来，必须先算清 G3 |
| 主窗口去 WebView2、自定义应用保留 hx-shell（WebView2） | 备选 | 主程序变轻、零安装成立，但 WebView2 仍存在于插件进程；只有用户接受「应用运行时例外」才成立 |
| fork goose Desktop 换皮 | 否决 | 丢掉现有 UI/relay/安装器/业务能力，工作量更大且产品倒退 |

## Consequences

- **迁移期双引擎**：`spike/goose-acp` 分支上 feature flag 并存，现有应用照常可发版；
  达标后按上表逐 crate 删除，不出现「删完不能跑」的窗口。
- **许可**：goose 为 Apache-2.0，需要保留 NOTICE/版权声明；若分发 goose 二进制，
  安装包内附 LICENSE。
- **Rust 1.95 只影响库内嵌路径**；二进制 + ACP 不受本机 1.92 限制。
- **能力面变化**：现有 30+ 内置工具不会 1:1 平移到 goose tools；我们独有的能力
  必须包成 MCP 扩展，否则 parity 不成立。M1 的验收就是这张清单逐项打勾。
- **GPUI 风险**：Windows 上 IME/CJK 字体/缩放历史上是薄弱项（社区实测 2026-11
  仍有人报告边界问题）；pre-1.0 API 会漂；无 JS 引擎意味着 Mermaid/任意 HTML
  必须降级。M0' 门槛通过前不投入 UI 重写。
- **去 WebView2 是一次单向门**：一旦删掉主窗口 webview，`packages/preview` 这套
  web 渲染器与 React 组件库全部作废；自定义应用要么声明式重写，要么保留独立
  hx-shell 运行时（WebView2 仍在使用）。这条必须由产品拍板后再动。
  已拍板选 A：现有 HTML 自定义应用不做兼容层，按声明式规范迁移；`hx-shell` 与
  `WebView2Loader.dll` 从打包链路移除，`hermix-plugin` 的校验规则需按新规范重写。
- **回滚**：M0–M2 期间旧引擎不删，随时可切回；M3 若启动，先在分支上保持旧 UI
  可构建，直到新 UI 通过 G1–G5。
