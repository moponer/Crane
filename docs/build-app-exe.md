# 把 Crane 应用打包成单个 exe

`scripts/build-app-exe.mjs` 把一个 Crane 应用（MCP 扩展：MCP server + UI 资源）打包成**单个可执行文件**，可独立分发；用户拿到后，在 Crane 里作为外部 MCP 服务器加载（`command` 指向该 exe）即可，UI 仍由 Crane 渲染。

## 用法

```powershell
node scripts/build-app-exe.mjs extensions/crane-notify
# 产物：extensions/crane-notify/dist/crane-notify.exe
```

可选参数：

```powershell
node scripts/build-app-exe.mjs <app-dir> --out <输出路径.exe> --target <bun-target>
```

- `--out`：自定义产物路径（默认 `<app-dir>/dist/<name>.exe`）。
- `--target`：`bun build --compile` 的目标平台（默认当前平台）。

## 原理

1. 扫描应用源码里 `new URL('<rel>', import.meta.url)` 形式的本地资源读取（如 `ui/settings.html`），
   改写为运行期从**内嵌资源**释放到临时目录并返回 `file:` URL——单文件也能读到 UI 资源。
2. 用 `bun build --compile` 把改写后的入口连同 npm 依赖（MCP SDK 等）编译成**单文件 exe**，
   自带 Bun 运行时，目标机无需安装 Node。

## 约定与限制

- 资源引用请使用 `new URL(rel, import.meta.url)`（Crane 应用约定）；其它读取方式（`import.meta.dirname`、
  `process.cwd()` 等）不会被自动内嵌。
- 中间目录 `<app-dir>/.crane-build/` 与产物 `<app-dir>/dist/` 已被 `.gitignore` 忽略。
- `bun` 需可用；Windows 上脚本会自动定位 `bun.exe`（也可用环境变量 `CRANE_BUN_PATH` 指定）。
- 产物未签名，分发/首次运行可能触发 SmartScreen；正式发布需接入代码签名。

---

# 把应用打包成「可独立运行」的单 exe（自带窗口）

若要把应用做成**双击即开、不依赖 Crane** 的独立桌面程序，用：

```powershell
node scripts/build-app-bundle.mjs extensions/crane-notify [--splash splash.gif] [--out app.exe]
# 产物：.crane-app-build/<name>/out/<name>.exe（单个 portable 自解压 exe，约 140MB）
```

原理（精简 Electron 运行时，`apps/app-runtime`）：

1. 先用上面的 `build-app-exe.mjs` 把应用打成内置 MCP server exe（sidecar）。
2. 组装通用 Electron 壳（`apps/app-runtime`）：无边框窗口 + 应用自绘标题栏；
   主进程以子进程启动 sidecar，并用极简 stdio JSON-RPC 客户端对接 MCP。
3. 渲染层把应用 UI 放进 sandbox iframe，用纯 JS 实现 MCP Apps host 桥
   （`ui/initialize`、`tools/call`、`resources/read`…），转发给主进程。
4. `electron-builder --win portable` → 单个自解压 exe，双击即开应用自己的窗口。

约定：应用需提供 `ui/index.html` 或 `ui/settings.html`（或用 `package.json` 的 `crane.uiHtml` 指定）；
可用 `--splash` 指定开屏图片（png/gif/svg），会内嵌并以 data URI 注入。

> 注意：本仓库的开发 shell 里若存在 `ELECTRON_RUN_AS_NODE=1`，直接运行 Electron 程序会被当作
> Node 解释器而无法启动窗口；本地验证时先清除该变量（终端用户环境不受影响）。

## 标题栏约定（强制）

应用窗口是**无边框**的，应用 UI 必须自带标题栏，否则构建/加载会缺标题、看起来是裸窗口。约定：

- 应用 UI 顶部放一个带 `data-crane-titlebar` 的标题栏元素，例如：
  ```html
  <header data-crane-titlebar class="crane-titlebar">
    <h1>应用名</h1>
  </header>
  ```
- 壳只保留一条**细窗控条**（拖拽 + 最小化/最大化/关闭），不画品牌名，应用自己的标题栏即窗口标题。

`build-app-bundle.mjs` 会强制校验：

- UI 含 `data-crane-titlebar` → 应用自带标题栏模式；
- 否则必须在 `package.json` 声明 `"crane": { "titleBar": "host" }` 改用壳自带标题栏（应用名+窗口控制）；
- **两者都没有 → 直接报错并给出改法**，避免产出裸窗口应用。

## 宿主本地能力（应用 UI 可直接调用）

应用 UI 在 iframe 里，通过 JSON-RPC over postMessage 向宿主发请求。除标准的
`ui/initialize` / `tools/call` / `resources/read` 外，运行时还开放了这些本地能力
（`request(method, params)` 的 `method` 如下）：

| method | params | 返回 |
|---|---|---|
| `crane/fs` | `{op:'read', path, encoding?}` | `{data}`（utf8，或 `encoding:'base64'` 返回 base64） |
| `crane/fs` | `{op:'write', path, data}` | `{}` |
| `crane/fs` | `{op:'append', path, data}` | `{}` |
| `crane/fs` | `{op:'readdir', path}` | `{entries:[{name,isFile,isDirectory}]}` |
| `crane/fs` | `{op:'mkdir', path, recursive?}` | `{}` |
| `crane/fs` | `{op:'remove', path, recursive?, force?}` | `{}` |
| `crane/fs` | `{op:'rename', from, to}` / `{op:'copy', from, to}` | `{}` |
| `crane/fs` | `{op:'stat', path}` | `{size,isFile,isDirectory,mtimeMs}` |
| `crane/fs` | `{op:'exists', path}` | `{exists}` |
| `crane/dialog` | `{op:'open', options:{title,filters,directory?,properties?}}` | `{canceled, paths}` |
| `crane/dialog` | `{op:'save', options:{title,defaultPath?,filters?}}` | `{canceled, path}` |
| `crane/path` | `{op:'home'\|'cwd'\|'sep'\|'appPath', name?}` | `{value}` |
| `crane/path` | `{op:'join', parts:[...]}` / `{op:'dirname'\|'basename', path}` | `{value}` |
| `crane/openExternal` | `{url}` | `{}` |

> 这些能力默认全开（应用由开发者/Agent 编写，自行负责安全）。若未来从不可信市场安装，
> 建议加一层权限声明与提示。


