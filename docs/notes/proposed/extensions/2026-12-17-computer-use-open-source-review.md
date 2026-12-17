# 电脑控制能力：现状盘点与开源方案调研

> 日期：2026-12-17 · 状态：调研 · 范围：`computercontroller` 上游能力 + `crane-desktop-ops` Windows 扩展
>
> 资料：各项目 README / ARCHITECTURE（2026-12-17 抓取）

## 一句话结论

项目的「电脑控制」不是纯上游能力：

- 上游 goose 的 `computercontroller` 里，`computer_control`（Peekaboo）整个实现被 `#[cfg(target_os = "macos")]` 包住，**Windows 上不注册**；非 macOS 的系统提示只有一句 “Use the shell (developer extension) for system automation and scripting tasks.”（`engine/goose/crates/goose-mcp/src/computercontroller/mod.rs` L270/L362/L867）。它跨平台能用的只有 `xlsx_tool` / `docx_tool` / `pdf_tool` 三个文档工具。
- Windows 上真正能用的「电脑控制」是仓库自研扩展 `extensions/crane-desktop-ops`（v0.3.0，22 个 MCP 工具，Node + PowerShell 5.1 + UIAutomation/user32）。它是**市场扩展**，不属于上游，也不在内置 `bundled-extensions.json` 里（内置的 `computercontroller` 默认还是 `enabled: false`）。
- 当前实现是「广度优先」：窗口管理、截图、鼠标键盘、UIA 树、剪贴板、系统信息都有；但缺少 open-computer-use 那种「快照 + 元素索引 + 语义动作 + 回读验证」的闭环。

## 开源方案盘点

| 项目 | 许可 / 热度 | 定位 | 最值得借鉴的点 |
|---|---:|---|---|
| [iFurySt/open-computer-use](https://github.com/iFurySt/open-computer-use) | MIT，约 3.3k★ | 开源版 Codex Computer Use，MCP 服务（macOS Swift 主线，Windows/Linux 实验性 Go runtime）；README 有 `install-opencode-mcp`，**大概率就是你说的「opencode 的电脑控制」** | 纯 Accessibility 优先、非抢占式；9 个核心工具 + `list_windows`：`list_apps` / `get_app_state` / `click` / `perform_secondary_action` / `scroll` / `drag` / `type_text` / `press_key` / `set_value`；`get_app_state` 一次返回 AX 树 + 截图，元素带 `element_index`；tree budget 1200 节点 / 64 层、`text_limit`；`include_ax`/`include_screenshot` 选择性观察；`set_value` 写后回读验证；`click_method` auto/accessibility/app_post/global（global 需显式开关）；Windows 侧有 DPI awareness、UIPI 完整性检查、IsHungAppWindow 探测、元素身份摘要校验、动作后回读、失效快照拒绝 |
| [trycua/cua](https://github.com/trycua/cua)（Cua Driver） | MIT（Spaces 部分 FSL），大项目 | 跨平台 computer-use 底座：Cua Driver + SDK + Lume VM + Cua Bench | Cua Driver 可后台投递、跨 macOS/Windows/Linux；工程化最完整；可作长期底座候选，但体量大、依赖重 |
| [kortix-ai/agent-computer-use](https://github.com/kortix-ai/agent-computer-use) | MIT，约 69★，**README 已声明停止维护**（推荐 Cua） | Rust CLI，accessibility-only，无视觉 token | 设计可抄：`@e1` ref + selector DSL（`role=button`、`name~=`、链式）、`snapshot→act→re-snapshot` 工作流、Electron 自动 CDP、`wait-for`、batch/workflow；停止维护，不要新引入 |
| [bytedance/UI-TARS-desktop](https://github.com/bytedance/UI-TARS-desktop) | Apache-2.0，大项目 | 视觉 GUI Agent（UI-TARS 模型 + Agent TARS），Windows/macOS/浏览器 | 截图 → VLM 决策的路线；模型重、成本高，适合作为「视觉兜底」参考而不是默认路径 |
| [simular-ai/Agent-S](https://github.com/simular-ai/Agent-S) | 开源研究项目，OSWorld SOTA | 完整 computer-use agent 框架（Win/macOS/Linux） | 规划/多轮鲁棒性、benchmark 方法论；不是轻量 MCP 工具 |
| [microsoft/UFO²](https://github.com/microsoft/UFO) | MIT | Windows Desktop AgentOS | Windows 独有：UIA + Win32 + WinCOM 混合动作、hybrid 控件检测、speculative multi-action（减少 51% LLM 调用）；Windows 场景最值得读 |
| [sandraschi/windows-computer-use-mcp](https://github.com/sandraschi/windows-computer-use-mcp) | MIT，约 65★ | Python，Windows 专用 MCP，22 个工具 | OCR、事件 watcher、macro recorder、mission engine；可对照功能面，成熟度一般 |
| [microsoft/OmniParser](https://github.com/microsoft/OmniParser) | 研究项目 | 截图 UI 元素检测/图标识别 | 纯视觉兜底（canvas / GPU 窗口 / 无 UIA 的 app）时用于 grounding |

**建议的借鉴顺序**：open-computer-use（协议面直接对齐，MIT 可读代码照抄思路）→ agent-computer-use 的 selector/CDP 设计 → UFO² 的 Windows 混合动作 → OmniParser 的视觉兜底。

## 与 open-computer-use 的差距（`crane-desktop-ops`）

1. **没有统一快照 + 元素引用**：`read_window_controls` 只返回 `type/name/depth/enabled/rect`（`server.mjs` L509-L512），默认 `max_depth=4` / `max_elements=120`（上限 500）；没有 AutomationId、value、selected/checked/expanded、可用 pattern。`click_element` 只能按 accessible name 找（L740）——同名就点错，也没有稳定 `element_index`。
2. **默认动作是抢占式的**：多处 `SetForegroundWindow` + `SendKeys`（L430、L361、L381）——会抢焦点、锁屏时失败；没有 `ValuePattern.SetValue` / `ScrollPattern` / `Toggle/SelectionItem` 等语义动作，也没有动作后回读验证。
3. **没有 DPI awareness**：server.mjs 里搜不到 `SetProcessDpiAwareness`（0 处）。125%/150% 缩放、多屏负坐标下 UIA 物理坐标与 `CopyFromScreen` 坐标可能错位。
4. **没有健壮性保护**：没有 `IsHungAppWindow`/`SendMessageTimeout` 探测，没有 UIPI 完整性级别检查（管理员窗口会静默失败），没有元素身份校验/快照失效提示，没有 action 结果 unknown 的专门文案。
5. **性能**：头部注释写明「每次调用起一个新 powershell.exe 进程」（`server.mjs` L5-L7）——每条工具都是 200ms 到秒级，没有常驻 bridge / 预热。
6. **没有给模型的契约**：`new McpServer({name, version})` 没有 instructions（L213-L216），没有 skill；模型不知道「每轮先 get_app_state → 用 element_index → 动作后重新观察」。
7. **树/截图质量**：没有 tree budget/去噪/裁剪；`screenshot` 只返回文件路径（靠 read_image 再看），没有把 MCP image block 直接作为内容返回；没有元素框标注。

## 优化建议（按性价比排序）

### P0（1–2 天，最值钱）

1. **新增 `get_app_state` 工具**：一个调用同时返回「窗口信息 + 精简 UIA 树（带 element_index）+ 截图」。
   - 扁平化为 `[12] button "保存" id=save value=… patterns=[invoke] rect=… enabled` 一行一个；
   - 每个元素记 identity：RuntimeId + ControlType + AutomationId + Name SHA-256 + rect，动作时比对，不允许同名替代；必要时丢弃旧快照并提示先 `get_app_state`；
   - 参数：`app`（hwnd/title/进程）、`include_ax`、`include_screenshot`（默认 true）、`text_limit`（默认 500）、`max_tree_nodes`（默认 1200）、`max_tree_depth`（默认 64）。
2. **把 element_index 接进动作**：`click_element` 加 `element_index`；新增 `set_value`（ValuePattern.SetValue → 回读相等才算成功）、`scroll`（ScrollPattern）、`toggle/select/expand/collapse`（Toggle/SelectionItem/ExpandCollapse patterns）、`perform_secondary_action`。有 UIA pattern 的绝不走坐标。
3. **默认非抢占式**：`click_method` = auto（UIA pattern → 目标 HWND 的 PostMessage → 仅显式 `global` 才 SendInput）/ `accessibility` / `app_post` / `global`。默认不再 `SetForegroundWindow` 和 `SendKeys`；global 需要显式开关+确认。
4. **DPI**：PowerShell bootstrap 第一行 `SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)`，所有坐标统一到物理像素，复测 125%/150% 多屏。

### P1（1–2 周）

5. **动作回读与状态机**：动作后 0.6 秒内回读目标状态（value/toggled/selected）；失败返回「重新观察」；动作已投递但读取失败时返回「结果未知，可能已送达，先 get_app_state 不要重试」。所有旧快照作废。
6. **卡死/权限保护**：`IsHungAppWindow` + `SendMessageTimeout(WM_NULL, SMTO_ABORTIFHUNG)` 1 秒探测；UIPI 完整性级别高于本进程时拒绝输入；窗口最小化/不可见/DWM cloaked 时明确报错而不是等 30 秒超时。
7. **树质量与预算**：跳过看不见的空容器；过滤空 `AXGroup` 噪音；包含 AutomationId/Value/状态/pattern；节点/候选/深度超限提示 truncated；支持 UWP（ApplicationFrameWindow 归到 CoreWindow 的进程）。
8. **性能**：常驻 PowerShell bridge（JSON lines 一进程多请求）或干脆 Go/C# 小 exe；至少预热下一个进程。open-computer-use Windows runtime 就是 Go + 常驻 PowerShell bridge + prewarm。

### P2

9. **视觉兜底**：Windows.Media.Ocr / RapidOCR；截图给 element 画编号框；把 screenshot 用 MCP image content 内联返回。
10. **Electron/Chrome 快路**：CDP（remote debugging）可按 agent-computer-use 的自动发现方式；UIA 对 Chrome 需 `--force-renderer-accessibility`。
11. **安全与协作**：per-session 桌面租约/互斥（多会话不能同时抢鼠标）；动作审计日志；默认权限需确认；屏蔽密码管理器窗口；写 `computer-use` skill 教会模型「先看再点、点后重看」。
12. **可选**：录屏回放/macro recorder；`wait_for_element`；多窗口 `window_id` 固定。

## 落地建议

- 短期：**把 open-computer-use 的协议面（9 个核心 tool 的名称/参数/描述）当基线，改造 `crane-desktop-ops`**，尤其是 `get_app_state` + `element_index` + `set_value` 回读 + 非抢占式默认。
- 中期：在市场上加一个 `open-computer-use` 条目作为「高级电脑控制」可选扩展（它自带 `install-opencode-mcp`，MCP stdio 可直接配进 Crane 的自定义扩展），先用它验证需求，再把验证过的点搬回 `crane-desktop-ops`。
- 长期：如果要做「Windows 电脑控制」的差异化，参考 UFO² 的 Windows 混合动作（UIA + Win32 + WinCOM）和 Agent-S 的评测方法（WindowsAgentArena / OSWorld）。
