# 上游来源

- 仓库：https://github.com/iFurySt/open-computer-use
- 目录：`apps/OpenComputerUseWindows`
- 分支：`main`，提交 `9cd68cdb86abdf65b547783f0c4255f154ea5d45`（2026-12-17 抓取）
- 源码内 `var version = "1.1.7"`
- 许可：MIT（见 `LICENSE` / `THIRD_PARTY_NOTICES.md`）

## 本地改动（crane fork）

- `src/windows/main.go`：`toolDefinitions()` + `callTool` 增加 8 个窗口/系统工具：
  `get_system_info`、`list_monitors`、`get_clipboard`、`set_clipboard`、`launch_app`、
  `activate_window`、`set_window_state`、`set_window_rect`，以及 `wait_for` / `wait_for_window`；`psRequest` 增加
  `width`/`height`/`arguments`；`serverInstructions` 追加窗口工具说明；`version` 改为
  `1.1.7-crane.1`。
- `src/windows/runtime.ps1`：`OCUWin32` 增加 `ShowWindow` / `SetWindowPos`；
  增加 `Get-CraneSystemInfo` / `Get-CraneMonitors` / `Get-CraneClipboardText` 与对应
  `$operation.tool` 分支；`get_app_state` 支持 `use_dom`（过滤 Document 子树）。
- `src/windows/main_test.go`：工具数断言 10 → 21，并断言 8 个新工具+2 个等待工具存在。
- `src/windows/control_windows.go`：新增 `GetLastInputInfo` 桌面控制闸门 + `control_status` 状态工具。

其余文件均为上游原样。重新同步上游时以上三处是主要 diff。
