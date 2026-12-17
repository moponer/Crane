# crane-app-host

Crane 应用的独立运行时（P0 PoC）：把单个 Crane 应用 HTML 用系统 WebView2 打开成一个独立窗口，
不依赖 Crane 主程序。

## 用法

```powershell
target\release\crane-app-host.exe <app.html>
# 例：
target\release\crane-app-host.exe "$env:APPDATA\Crane\crane\data\apps\格式转换器.html"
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

## 已知限制（P1 待做）

- 应用 HTML 仍需外部文件传入；下一步是把 HTML 作为 PE 资源 `CRANEAPP` 注入预编译 exe，
  并支持图标/版本信息，产出单个 `<name>.exe`。
- 标题栏暂时用系统原生标题栏，尚未接 Crane 的 36px host 标题栏 / `data-crane-titlebar` 细条。
- 尚未检测 WebView2 Runtime 缺失、没有代码签名。
