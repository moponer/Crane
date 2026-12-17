# Crane 应用 → 独立 exe 研究与方案

> 日期：2026-12-17
> 结论先行：短期复用现有 `apps/app-runtime`（Electron）就能导出 HTML 应用，但产物约 140MB；
> 目标方案是新增一个 **Rust + WebView2 的单文件运行时**（约 4~6MB，`crane-app-host.exe`），
> 导出时把应用 HTML 作为 PE 资源注入预编译运行时，双击即开、离线可用、不依赖 Crane。

## 实施进度

- P0（已完成，commit `021c70f`）：`crates/crane-app-host`——tao + wry/WebView2 窗口、`crane-app://` 内嵌页面、
  `shell.html` + iframe 桥（`crane/fs/pick-directory|read-directory|write-files|save-file`）。
  用格式转换器实测通过（打开 PDF→转图片、对话框、文件读写）。
- P1（已完成）：`scripts/pack-app-exe.mjs` 用 resedit 把 `app.html` 作为 PE 资源
  `CRANEAPP/APP(lang=0x0409)` 注入 `target/release/crane-app-host.exe`，并写入图标与版本信息；
  运行时无参数启动时用 `FindResourceExW` 读取自身资源。实测产物 `格式转换器.exe` 约 4.98MB
  （运行时 1.1MB + HTML 3.88MB），从空目录双击即可运行。
- P2（已完成）：
  - 打包器改为纯 Rust `crane-app-pack.exe`（Win32 `UpdateResourceW` 写 payload / RT_ICON / RT_GROUP_ICON / RT_VERSION），
    不再依赖 Node/resedit（Electron 的 RunAsNode fuse 关闭，不能用 Crane.exe 跑 Node 脚本）。
  - Apps 页每个 Crane 生成的应用增加「导出为独立应用（.exe）」按钮（`export-app-exe` IPC）：
    另存为对话框 → 写临时 html → 调 `crane-app-pack.exe` 生成 exe；`prepare-app-host.js` 把
    `crane-app-host.exe` / `crane-app-pack.exe` 复制到 `src/bin`（随 extraResource 进 `resources/bin`）。
  - 运行时 WebView2 初始化失败时弹窗说明，并可打开微软官方 WebView2 下载页。
  - 代码签名接入：`crane-app-pack` 支持 `CRANE_SIGNTOOL` + `CRANE_SIGN_ARGS` 环境变量，
    写完 PE 资源后调用 signtool（已用桩脚本验证参数传递；正式签名需提供证书）。
- P3（已完成）：
  - 无边框窗口 + 自绘标题栏（与桌面端一致）：`data-crane-titlebar` → 28px 细窗控条，否则 36px
    host 标题栏（图标 + 应用名 + 最小化/最大化/关闭）；支持拖动移动、双击最大化/还原、8 向边缘缩放
    （tao `drag_window` / `drag_resize_window`，经 `craneWindow` IPC 通道）。
  - WebView2 数据目录改为 `%LOCALAPPDATA%\Crane\AppHost\<应用名>`，不再在 exe 旁生成 `<exe>.WebView2`。

## 1. 现状与缺口

### 1.1 应用是什么

- Apps 页里的「Crane 应用」是**单个自包含 HTML**（可内联 CSS/JS/大库，格式转换器约 4MB），
  由引擎 `apps` 扩展管理，存放在 `<引擎数据目录>/apps/<name>.html`
  （Windows：`%APPDATA%\Crane\crane\data\apps\`）。
- 元数据写在 HTML 头部的 JSON-LD：`name` / `description` / `width` / `height` / `resizable`。
- 所有能力都在 HTML 里离线运行；需要宿主能力时通过 `window.parent.postMessage` 发 JSON-RPC
  请求（目前在桌面端由 `McpAppRenderer` 的 fallback handler 实现）。

当前内置/用户应用实际用到的桥方法（扫描 `apps/*.html`）：

| method | 用途 |
|---|---|
| `crane/fs/pick-directory` | 系统目录选择框 → `{canceled, directory, name}` |
| `crane/fs/read-directory` | 读目录内匹配文件（base64，带大小上限） |
| `crane/fs/write-files` | 把 base64 文件写入指定目录 |
| `crane/fs/save-file` | 系统「另存为」对话框 + 写文件 |

`clock.html`、`cron-timer.html` 不依赖宿主桥。

### 1.2 现在的「导出」是什么

- Apps 页的下载按钮调用 `exportMcpApp(name)`，直接把 `apps/<name>.html` 作为文件下载，
  所以用户拿到的只是 `.html`——必须在 Crane 里打开才有窗口、标题栏、文件对话框。
- 仓库里已有两套打包脚本，但**只覆盖「MCP 扩展类应用」**（有 MCP server + `ui/*.html`）：
  - `scripts/build-app-exe.mjs`：用 `bun build --compile` 把 MCP server 打成 sidecar exe；
  - `scripts/build-app-bundle.mjs`：Electron 壳（`apps/app-runtime`）+ sidecar + portable 打包，
    产物约 140MB。
  - `apps/app-runtime` 里已有无边框窗口、标题栏、`crane/fs` / `crane/dialog` / `crane/path` 桥，
    但**没有 HTML-only 模式**（会强制构建 sidecar），桥法也是 `crane/fs {op:...}` 那一套，
    与 HTML 应用用的 `crane/fs/*` 不同名。

这就是缺口：**HTML 应用没有「导出为可独立运行的 exe」这条链路。**

## 2. 目标与约束（假设）

1. 双击运行；目标机器不需要安装 Crane、Node、Rust。
2. 完全离线；无网络也能用（转换器这类应用会内联 pdf.js/mammoth 等）。
3. 任意 Windows 10/11 x64（后续可加 arm64）；WebView2 Runtime 在 Win10 21H2+/Win11 默认随 Edge 存在。
4. 单个 `.exe` 文件，便于微信/网盘分发。
5. 窗口必须有标题栏和最小化/最大化/关闭（沿用 Crane 的应用标题栏约定）。
6. 现有的 `window.parent.postMessage` JSON-RPC 桥保持兼容，**应用 HTML 不用改**即可导出。
7. 导出动作要快（秒级），不需要每次导出去编译 Rust / 打包 Electron。

## 3. 技术路线对比

| 路线 | 产物/体积 | 依赖 | 启动 | 改造量 | 主要问题 |
|---|---|---|---|---|---|
| A. 扩展现有 Electron `app-runtime` | 单 exe，~140MB（自解压，首次启动慢） | 无（自带 Chromium） | 1~3s | 小（改 main/bridge + 新增 html-only 分支） | 体积大；每导出一次都要 electron-builder；与 Crane 自己的 Chromium 重复 |
| B. **Rust + WebView2 自研运行时（推荐）** | 单 exe，~4MB + HTML 体积 | 系统 WebView2 Runtime（Win10/11 自带） | <1s | 中（新 crate：窗口 + WebView2 + 桥 + PE 资源注入） | WebView2 缺失的老机器要提示/兜底；需要自写桥和对话框 |
| C. Tauri 2 每应用生成工程再构建 | 单 exe，~4~8MB | WebView2 | <1s | 中（模板工程 + tauri CLI） | 每次导出都要 cargo build（分钟级）；构建机需 Rust 工具链 |
| D. Neutralino.js | ~2~5MB + `resources.neu` | WebView2 | <1s | 中 | 默认双文件结构；桥 API 与现有约定不同；社区/长期维护弱 |
| E. `bun build --compile` 起本地 HTTP + 用系统浏览器 | ~50~100MB（Bun 运行时） | 系统浏览器 | 1s+ | 小 | 不是独立窗口；没有文件对话框桥；窗口感差 |
| F. `msedge --app=file://...` 快捷方式/脚本 | ~0（脚本） | Edge | 快 | 极小 | 不是 exe；无权限/对话框桥；改动 HTML 体验受限 |

**结论：**

- **目标方案选 B**（Rust + WebView2 单文件运行时）。体积和启动速度是「分发给任意电脑」的硬指标，
  HTML 应用本身只是静态文件，没必要为每个应用背一个 Chromium。
- **短期兜底用 A**：如果要在两三天内先有「导出 exe」按钮，给 `app-runtime` 加 HTML-only 模式
  是成本最低的，能立刻产出可用的 140MB 独立包。

## 4. 目标方案 B：架构

### 4.1 组成

```
crane-app-host.exe（预编译通用运行时，~3MB，随 Crane 发行或 CI 产出）
  ├─ 窗口：tao（原生窗口，或 wry 无边框 + 自绘标题栏）
  ├─ WebView：wry / webview2-com（系统 WebView2）
  ├─ 协议：自定义 crane-app:// 方案（或 WebResourceRequested 拦截虚拟主机）
  │     └─ 资源来源：exe 内嵌的 PE 资源 CRANEAPP（zip：manifest.json + app.html + icon）
  ├─ 桥：Rust 侧 IPC 处理 crane/fs/*、crane/dialog、window-controls
  └─ 壳页面 shell.html（内嵌）：标题栏 + <iframe sandbox> 装应用 HTML，
        在 iframe 与 Rust 之间转发 JSON-RPC
打包导出 ≤ 3MB
```

### 4.2 导出流程（秒级，不需要 Rust 工具链）

1. 导出器（`scripts/build-app-standalone.mjs`，Apps 页「导出为独立应用」按钮调用）读取：
   - HTML 文件内容；JSON-LD 里的 `name` / `width` / `height` / `resizable`；
   - 可选 `--icon icon.ico`、`--out`。
2. 把 `manifest.json + app.html (+ icon)` 压成一个 zip，作为 PE 资源
   `CRANEAPP` 写入预编译的 `crane-app-host.exe` 副本（Win32 `BeginUpdateResource` /
   `UpdateResource`，或 `rcedit` 写图标与版本信息，资源注入用 Rust 小工具/脚本完成）。
3. 输出 `<name>.exe`。运行时不写临时文件，WebView2 直接通过资源处理器读 zip 内条目。

> 运行时模板按架构（x64/arm64）在 CI 里编好，放 `vendor/app-host/`（gitignore）或随安装包发；
> 导出端零构建依赖。同一份模板可以通过注入不同资源产出任意个应用。

### 4.3 桥兼容层（关键：应用 HTML 不改）

壳页面把应用 HTML 放进 `<iframe id="app-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads">`，
应用的 `window.parent` 即壳页面，协议保持不变：

- 应用侧：`window.parent.postMessage({jsonrpc:'2.0', id, method, params}, '*')`
- 壳页面：监听 message → `window.chrome.webview.postMessage({type:'rpc', id, method, params})` → Rust
  → 壳页面收到结果 → `frame.contentWindow.postMessage({jsonrpc:'2.0', id, result|error}, '*')`

Rust 侧实现的方法：

| method | 实现 |
|---|---|
| `crane/fs/pick-directory` | `rfd::FileDialog::pick_folder()`，返回 `{canceled,directory,name}` |
| `crane/fs/read-directory` | 读目录 + `extensions`/`imageOnly` 过滤 + 单文件 256MB/总量 512MB 上限 |
| `crane/fs/write-files` | 校验文件名无路径分隔符，`fs::write` |
| `crane/fs/save-file` | `rfd::FileDialog::save_file()` + 写 base64 |
| `crane/fs` `{op:...}` / `crane/dialog` / `crane/path` / `crane/openExternal` | 兼容 `apps/app-runtime` 已约定的扩展应用桥（话术：同一份桥实现两边共用） |
| `window-controls:minimize/maximize-toggle/close` | 无边框模式下由壳标题栏按钮触发（本机消息，不走 JSON-RPC） |
| 标准 MCP `ui/initialize` 等 | 壳页面本地应答一个最小 host capabilities；无 MCP server 时 `tools/call` 返回明确错误 |

标题栏：
- 默认用**壳自带的 36px 标题栏**（应用名 + 图标 + 最小化/最大化/关闭），与 Crane 桌面端 host 模式一致；
- 若 HTML 含 `data-crane-titlebar`，则切 28px 细窗控条（复用 `build-app-bundle.mjs` 已有的判定规则）；
- 或者直接用系统原生标题栏（最省事，但会丢掉「应用自绘标题栏」这类视觉）。

安全与限制：
- WebView2 只允许加载 `crane-app://` 资源；拦截外部导航（外链交给 `openExternal`）。
- 默认不放开任意文件系统访问：目录读写只允许对话框授权过的路径（同桌面端
  `isGrantedRendererPath` 思路）；`save-file` 写入用户选择的路径。
- 不依赖管理员权限；设置 `per-user` WebView2 数据目录（`%LOCALAPPDATA%\<app>\webview`），
  不污染临时目录。

### 4.4 与现有 Electron 壳的关系

- `apps/app-runtime` 仍然保留，用于需要 **MCP server sidecar** 的复杂扩展应用（工具调用）；
- HTML-only 应用走新运行时（B），两者共用同一份桥协议与标题栏约定；
- 可选：先把 A 路线（Electron html-only）做出来作为「大而全」的兜底选项（`--runtime electron`），
  在 WebView2 检测失败的机器上也能导出可用包。

## 5. 实施里程碑

| 阶段 | 内容 | 产出 | 预估 |
|---|---|---|---|
| P0 PoC | 新建 `crates/crane-app-host`：tao + wry 加载 `crane-app://`，壳页面 + iframe + 4 个 `crane/fs/*` 桥；先用本地文件路径加载 `格式转换器.html` 验证 | 能离线跑转换器：预览、下载、选文件夹、保存到文件夹 | 2~3 天 |
| P1 打包 | PE 资源注入脚本 + `scripts/build-app-standalone.mjs`；Apps 页加「导出为独立应用」按钮（先复用下载图标位置） | 双击导出的 `<name>.exe` 直接运行 | 2~3 天 |
| P2 完善 | 图标/版本信息、窗口尺寸与 resizable、标题栏模式判定、WebView2 缺失检测与提示、`--runtime electron` 兜底 | 可分发质量 | 2~3 天 |
| P3 收尾 | 干净 Windows 虚拟机 / 另一台电脑验证；无网络验证；代码签名接入说明（SmartScreen） | 文档 + 签名脚本 | 1~2 天 |

## 6. 风险与对策

| 风险 | 说明 | 对策 |
|---|---|---|
| 目标机没有 WebView2 | Win10 老版本/Win7/精简系统 | 启动检测注册表 `EdgeUpdate\Clients\{F3017226-...}` 或 `CoreWebView2Environment`；缺失时弹窗给出微软官方下载地址，或提供固定版本 WebView2（+~180MB）/Electron 兜底导出 |
| SmartScreen 拦截 | 未签名 exe 首次分发会告警 | 正式发布接代码签名；doc 里明确提示 |
| 杀软误报 | PE 资源注入/自解压常被误报 | 选直接资源注入（不改入口代码段）；签名 + 提交各厂白名单 |
| 应用 HTML 用了未实现的桥方法 | 目前只有 `crane/fs/*` 4 个 + 扩展应用那套 | 壳页面收到未知 method 回 JSON-RPC error；文档列出已支持清单；后续按需补 |
| 桥行为与桌面端不一致 | 桌面端有路径授权和大小上限 | 把桌面端 `main.ts` 的校验逻辑（basename、大小上限、授权根）照搬到 Rust 桥并写测试 |
| 沙箱 iframe 打开 blob/下载 | 桌面端已有 `allow-downloads` | iframe sandbox 显式加 `allow-downloads`；下载走 `save-file` 桥优先 |
| 每次导出要编译 | 若采用 Tauri（C） | 用「预编译模板 + 资源注入」避免，见 4.2 |

## 7. 验证清单（用格式转换器验收）

1. 从 Apps 页导出 `格式转换器.exe`，拷到没有 Crane 的电脑（或删除 `%APPDATA%\Crane` 后）双击运行。
2. 窗口标题栏有应用名与最小化/最大化/关闭；窗口尺寸按 JSON-LD 生效。
3. 断网状态下：拖入 PDF → 转图片 / 转 Word / 转文本 / 合并拆分 → 预览（多页、缩放、翻页）。
4. 「下载」弹系统另存为对话框并写出文件；「选择文件夹」能选目录、读入文件、结果写回目录。
5. 关闭程序后无残留进程；WebView2 数据目录在用户目录下。
6. 不支持的桥方法返回明确错误而不是白屏。

## 8. 即时可做的最小改动（若先走 A 路线）

1. `apps/app-runtime/main.js`：当 `resources/app-server.exe` 不存在时进入 `html-only` 模式（不启动 sidecar，`crane:rpc` 返回错误）。
2. `renderer/index.html` 的宿主桥补上 `crane/fs/pick-directory`、`crane/fs/read-directory`、
   `crane/fs/write-files`、`crane/fs/save-file`，并在 `host.fs` 里取主进程 IPC 结果。
3. `scripts/build-app-bundle.mjs` 增加 `--html <file>` / 识别 `apps/<name>.html`：
   跳过 `build-app-exe.mjs`，直接拷 HTML 进 `resources/ui.html`，标题栏默认 `host`。
4. Apps 页「下载」旁增加「导出 exe」按钮，调 Electron 主进程新增 IPC 跑打包脚本。

约 140MB/个，能立刻解决「只能拿到 html」的问题；长期仍建议迁到 B。
