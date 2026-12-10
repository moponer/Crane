# crane-desktop-ops

Crane 官方 Windows 桌面自动化扩展（MCP stdio 服务器），当前版本 **0.2.1**。让 agent 能看到并操作 Windows 桌面：枚举窗口、截图、点击、键入、按键、启动应用、聚焦窗口、等待窗口、读取控件树。

## 工具列表

| 工具 | 功能 |
|---|---|
| `list_windows` | 枚举所有可见顶级窗口（hwnd / pid / 进程名 / 标题 / 位置尺寸） |
| `screenshot` | 全屏或指定区域截图，保存 PNG 并返回路径 |
| `click_mouse` | 移动光标到坐标并单击/右击/双击 |
| `type_text` | 向当前焦点窗口键入文本（支持 SendKeys 特殊键） |
| `press_key` | 发送按键或组合键（`{ENTER}`、`^a`、`%{F4}` 等） |
| `launch_app` | 启动应用（可执行名、完整路径或 shell URI） |
| `activate_window` | 把窗口带到前台并聚焦（按 hwnd 或标题子串） |
| `wait_for_window` | 轮询等待标题匹配的窗口出现（可设超时） |
| `read_window_controls` | 读取窗口的 UIA 控件树（类型/名称/位置） |

实现方式：Node MCP SDK + PowerShell（user32 P/Invoke / System.Windows.Forms），无原生编译依赖，Node 18+ 即可运行。

## 安全说明

本扩展可控制真实的鼠标键盘和读取屏幕内容。建议在 Crane 中将其工具权限设为需确认模式（设置 → Chat → 权限规则），不要在无人值守场景默认放行。

## 在 Crane 中注册

设置 → Extensions → Add custom extension：

- **Type**: Standard IO
- **ID**: `crane-desktop-ops`
- **Command**: `node F:\spiker\hermix-next\extensions\crane-desktop-ops\src\server.mjs`

或编辑配置文件 `extensions` 段：

```json
{
  "crane-desktop-ops": {
    "enabled": true,
    "type": "stdio",
    "cmd": "node",
    "args": ["F:\\spiker\\hermix-next\\extensions\\crane-desktop-ops\\src\\server.mjs"],
    "timeout": 60
  }
}
```

## 冒烟测试

```bash
cd extensions/crane-desktop-ops
node test/smoke.mjs
```

测试会完成 MCP 握手、列出 9 个工具、真实调用 `list_windows` 枚举桌面窗口、`activate_window` 激活标题含 "Crane" 的窗口并读取其 UIA 控件树。全部通过标志：

- `INIT OK`（握手成功）
- `TOOLS:` 列出全部 9 个工具
- `WINDOWS COUNT` 且中文标题无乱码（-EncodedCommand UTF-16LE 传输）
- `ACTIVATE: {"ok":true,...}`（返回纯 JSON）
- `CONTROLS COUNT: N`（N ≥ 1）
