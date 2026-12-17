# crane-app-host

Crane 应用的独立运行时（P0/P1/P2）：把单个 Crane 应用 HTML 用系统 WebView2 打开成一个独立窗口，
不依赖 Crane 主程序。

## 用法

```powershell
# 1) 直接传 HTML（开发/调试用）
target\release\crane-app-host.exe "$env:APPDATA\Crane\crane\data\apps\格式转换器.html"

# 2) 打包成单个独立 exe（正式分发）
node scripts/pack-app-exe.mjs "$env:APPDATA\Crane\crane\data\apps\格式转换器.html" --out 格式转换器.exe
# 或直接调 Rust 打包器：
target\release\crane-app-pack.exe <app.html> --out <exe> --template target\release\crane-app-host.exe [--icon icon.ico] [--name 应用名]
# 产物双击即用：app.html 作为 PE 资源 CRANEAPP/APP(lang=0x0409) 注入模板 exe，
# 同时写入图标（默认 Crane 图标，可 --icon 覆盖）与版本信息（FileDescription=应用名）。
```

窗口标题与初始尺寸取自应用 HTML 头部的 JSON-LD（`name` / `width` / `height`）。

## 实现

- `tao` 原生窗口（P0 用系统标题栏，自带最小化/最大化/关闭）+ `wry` WebView2（静态链接
  WebView2Loader，单 exe 无额外 DLL；依赖系统自带的 WebView2 Runtime）。
- `shell.html` 内嵌在 exe 里：用 `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups">`
  装载应用 HTML；应用发给 `window.parent` 的 JSON-RPC 请求经 `window.ipc.postMessage` 转发给 Rust，
  Rust 处理完用 `evaluate_script` 调 `window.__craneDeliver(...)` 回给 iframe。
- 自定义协议 `crane-app://localhost/shell.html` / `app.html` 提供页面，不落临时文件。
- 宿主桥（与桌面端 `McpAppRenderer` 同名同参数）：
  - `crane/fs/pick-directory` → `rfd` 选目录
  - `crane/fs/read-directory` → 读目录（扩展名 / 仅图片过滤，256MB/文件、512MB 总量上限）
  - `crane/fs/write-files` → 写文件（拒绝带路径分隔符的文件名）
  - `crane/fs/save-file` → 另存为对话框 + 写文件
  - 其它方法返回 JSON-RPC error（`-32000`）

## 构建

```powershell
cargo build --release
# 产物：<workspace>/target/release/crane-app-host.exe（约 1.1MB）
```

## 已知限制（P3 待做）

- 标题栏暂时用系统原生标题栏，尚未接 Crane 的 36px host 标题栏 / `data-crane-titlebar` 细条。
- 没有代码签名（SmartScreen 会告警；需正式证书后接入 signtool）。
- WebView2 缺失时运行时会弹窗提示并可打开微软下载页，但还没有自动安装/兜底 Electron 模式。
- 单 exe 体积 ≈ 运行时 1.1MB + 应用 HTML 体积（格式转换器 5.0MB）。
