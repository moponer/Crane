# crane-desktop-ops（已合并，勿安装）

> 已并入内置扩展 `extensions/crane-computer-use`（open-computer-use Windows 源码 fork，18 个工具）。
> 本目录仅作历史源码参考，已从扩展市场下架并加入 `retiredExtensions` 清理名单。
> 被 open-computer-use 覆盖的 9 个工具下线，其余窗口/系统工具已迁入 crane-computer-use。

Crane 官方 Windows 桌面自动化扩展（MCP stdio 服务器），当前版本 **0.3.0**，共 **22 个工具**。让 agent 看到并操作 Windows 桌面：枚举/查找窗口、截图、鼠标键盘、UIA 控件、剪贴板与系统信息。

## 工具列表

### 窗口

| 工具 | 功能 |
|---|---|
| `list_windows` | 枚举顶级窗口（标题/进程/类名/位置尺寸/最小化/最大化/是否前台），支持按标题或进程名过滤；最小化窗口不再被丢弃，`rect` 是屏幕外的 -32000 位置，`normal_rect` 给出还原后的位置尺寸 |
| `find_window` | 只搜索不抢焦点，按标题或进程名子串返回候选列表 |
| `get_window_info` | 单窗口详情：类名、进程、可执行文件路径、rect、还原 rect、最小化/最大化/可见/前台 |
| `activate_window` | 把窗口带到前台并聚焦（必要时用 Alt 轻敲绕过前台锁） |
| `set_window_state` | 最小化 / 最大化 / 还原 / 聚焦 / 关闭（WM_CLOSE） |
| `set_window_rect` | 移动和/或缩放窗口；省略的参数保持原值，最小化/最大化窗口先还原 |
| `wait_for_window` | 轮询等待标题匹配的窗口出现（可设超时） |

### 屏幕与截图

| 工具 | 功能 |
|---|---|
| `screenshot` | 全屏或指定区域截图，保存 PNG 并返回路径 |
| `capture_window` | 单个窗口截图（PrintWindow，窗口被遮挡也能拍），返回 PNG 路径 |
| `list_monitors` | 枚举显示器边界与工作区（多屏场景） |

### 鼠标键盘

| 工具 | 功能 |
|---|---|
| `click_mouse` | 移动光标到坐标并单击/右击/双击 |
| `click_element` | 按 UIA 可访问名点击控件，优先 InvokePattern，失败则点控件中心 |
| `get_mouse_position` | 读取当前光标坐标 |
| `scroll_mouse` | 滚轮滚动（一格 120，正数向上），可先把光标移到指定坐标 |
| `drag_mouse` | 从 A 拖到 B（按下 → 分步移动 → 释放），适合拖放与滑块 |
| `type_text` | 向当前焦点窗口键入文本（支持 SendKeys 特殊键） |
| `press_key` | 发送按键或组合键（`{ENTER}`、`^a`、`%{F4}` 等） |

### 控件与剪贴板

| 工具 | 功能 |
|---|---|
| `read_window_controls` | 读取窗口的 UIA 控件树（类型/名称/位置/层级） |
| `get_clipboard` | 读取剪贴板文本 |
| `set_clipboard` | 写入剪贴板文本（base64 传输，Unicode 与多行安全） |

### 应用与系统

| 工具 | 功能 |
|---|---|
| `launch_app` | 启动应用（可执行名、完整路径或 shell URI） |
| `get_system_info` | 系统版本、开机时长、CPU、内存、本地磁盘、主屏分辨率、PowerShell 版本 |

实现方式：Node MCP SDK + PowerShell 5.1（user32 P/Invoke / UIAutomation / System.Windows.Forms），无原生编译依赖，Node 18+ 即可运行。所有中文内容通过 `-EncodedCommand`（UTF-16LE Base64）传递，避免控制台 GBK 代码页乱码。

## 安全说明

本扩展可控制真实的鼠标键盘、读写剪贴板并读取屏幕内容。建议在 Crane 中把它的工具权限设为需确认模式（设置 → Chat → 权限规则），不要在无人值守场景默认放行。

## 在 Crane 中注册

设置 → Extensions → Add custom extension：

- **Type**: Standard IO
- **ID**: `crane-desktop-ops`
- **Command**: `node <扩展目录>\src\server.mjs`

或编辑配置文件 `extensions` 段：

```json
{
  "crane-desktop-ops": {
    "enabled": true,
    "type": "stdio",
    "cmd": "node",
    "args": ["<扩展目录>\\src\\server.mjs"],
    "timeout": 60
  }
}
```

也可以直接在 Crane 的「扩展市场」页在线安装：填本目录的绝对路径，客户端会自动替换 `${EXTENSION_DIR}`。

## 冒烟测试

```bash
cd extensions/crane-desktop-ops
node test/smoke.mjs
```

测试会真的驱动 PowerShell 去操作当前桌面，但只调用**只读或可逆**的工具：

- 握手 `INIT OK`、列出全部 22 个工具
- `list_windows` 返回窗口且带 `minimized` / `normal_rect`
- `find_window` / `get_window_info` / `read_window_controls`
- `capture_window` 落盘一个非空 PNG
- `set_window_state` 最小化 → 还原往返
- `set_window_rect` 放大 24px 后精确恢复原尺寸
- `get_mouse_position` / `list_monitors` / `get_system_info`
- 剪贴板写入 → 读回 → 恢复原内容（含中文与符号）
- `scroll_mouse` 发一次 0 位移滚轮事件、`click_element` 用无效 hwnd 提前退出（验证脚本生成路径且不产生副作用）

会真正移动鼠标/敲键盘/点击的工具（`click_mouse`、`drag_mouse`、`click_element` 实际命中、`type_text`、`press_key`）不在自动化测试里跑，需要人工在目标窗口上确认。

全部通过时最后一行输出 `SMOKE OK`，退出码 0。
