# crane-computer-use

Crane 的 Windows 电脑控制内置候选扩展：**基于 [iFurySt/open-computer-use](https://github.com/iFurySt/open-computer-use) 的 Windows 运行时源码（1.1.7）fork**，去掉 Node/npm 依赖，直接编译成单个 `crane-computer-use.exe`。

- 上游源码：`apps/OpenComputerUseWindows`（Go 标准库 + 内嵌 `runtime.ps1`，MIT）
- 源码快照：2026-12-17 · main 分支（`var version = "1.1.7-crane.1"`）
- 许可：见 `LICENSE` / `THIRD_PARTY_NOTICES.md`（沿用上游 MIT，版权归原作者）

## 工具（21 个）

上游 1.1.7 的 10 个：

`list_apps`、`list_windows`、`get_app_state`、`click`、`perform_secondary_action`、`scroll`、`drag`、
`type_text`、`press_key`、`set_value`

从 `crane-desktop-ops` 合入的 8 个窗口/系统工具：

`get_system_info`、`list_monitors`、`get_clipboard`、`set_clipboard`、`launch_app`、
`activate_window`、`set_window_state`、`set_window_rect`

Crane 新增的 2 个等待工具：`wait_for`（轮询 `get_app_state` 直到 text / element_name 出现）、
`wait_for_window`（轮询直到标题匹配的窗口出现）

桌面控制：`control_status` 报告控制权状态（enabled / state / owner / idle_seconds /
idle_timeout_seconds / wait_seconds，可传 `release=true` 释放）。直接输入/窗口类动作在用户
最近有输入时（默认 10s 空闲阈值，`CRANE_COMPUTER_USE_CONTROL_IDLE_TIMEOUT` 可调）会返回
`USER_CONTROL`，不再抢鼠标；该闸门默认关闭，设 `CRANE_COMPUTER_USE_CONTROL=1` 开启。

之前 `crane-desktop-ops` 里被 open-computer-use 覆盖的 9 个工具（screenshot、click_mouse、
type_text、press_key、read_window_controls、capture_window、click_element、scroll_mouse、
drag_mouse）不再提供。

## 相对上游的改动

- `src/windows/main.go`：增加上面的 8 个 `toolDefinitions()` 与 `callTool` 分支及对应
  `bridgeTextTool` 实现；`psRequest` 增加 `width/height/arguments` 字段；`serverInstructions`
  末尾追加窗口工具说明；`version` 标记 `1.1.7-crane.1`。
- `src/windows/main.go`：新增 `wait_for` / `wait_for_window`（Go 侧轮询，返回快照/窗口 JSON）。
- `get_app_state` 新增 `use_dom` 参数：浏览器窗口只保留页面文档子树（过滤浏览器 chrome），
  实测 Edge 页面文本 21887 → 2188 字；`include_ax=false` 仍是纯截图快路。
- `src/windows/runtime.ps1`：`OCUWin32` 增加 `ShowWindow` / `SetWindowPos` 声明；增加
  `Get-CraneSystemInfo` / `Get-CraneMonitors` / `Get-CraneClipboardText` 与 8 个工具的
  顶端分支（`get_system_info`、`list_monitors`、`get_clipboard`、`set_clipboard`、`launch_app`、
  `activate_window`、`set_window_state`、`set_window_rect`）。

## 构建

```powershell
pwsh extensions/crane-computer-use/scripts/build-windows.ps1
# => extensions/crane-computer-use/dist/windows/crane-computer-use.exe (约 2.85 MB, -s -w)
```

本机 Go 1.25 可编（go.mod 要求 go 1.22），无第三方依赖、无需 Node。构建产物在 `dist/`
（gitignore 的空目录，不入库）。

## 冒烟

```powershell
# 直接跑 MCP（stdio），tools/list 应为 18 个
extensions\crane-computer-use\dist\windows\crane-computer-use.exe mcp
```

已实测：`get_system_info` / `list_monitors` / `get_clipboard` 正常；`list_windows` 返回
Calculator；`set_window_state` minimize→restore 成功；`get_app_state` → `click` 按 element_index
完成 7+2=9（见 `docs/notes/...`）。
