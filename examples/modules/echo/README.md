# 模块示例：echo

这个目录演示 `module.json` 的最小形状，以及宿主如何把模块工具按
`模块.工具` 暴露给 agent。它本身用 `cmd /c ping` 模拟一个长期运行的进程，
**不是**一个真正会响应 RPC 的模块；真正的最小 RPC 实现见
`crates/hx-module/src/bin/hx-echo-module.rs`。

## 清单字段

```json
{
  "id": "echo",
  "name": "回声（生命周期演示）",
  "version": "0.1.0",
  "kind": "process",
  "entry": {
    "command": "cmd",
    "args": ["/c", "ping", "-n", "20", "127.0.0.1"]
  },
  "contributes": {
    "tools": ["echo"]
  },
  "capabilities": {
    "fs": [],
    "net": [],
    "exec": []
  },
  "autostart": false,
  "lazy": true
}
```

- `kind`：`process`（独立进程，走行分隔 JSON-RPC）或 `mcp`（外部 MCP server）。
- `entry.command` / `args`：宿主启动模块的方式；命令需在 PATH 上，或写绝对路径。
- `contributes.tools`：**唯一对外契约**。模块进程多报的工具不会暴露给 agent。
- `capabilities`：当前只做清单形状校验；运行时 fs/net/exec 隔离依赖 OS 沙箱，尚未落地。
- `autostart`：应用启动时是否立即拉起；`lazy`：首次调用时才启动。

## 安装

在模块页点「安装 → 本地目录」，选择本目录；或使用 CLI：

```powershell
hx-mod "$env:APPDATA\Crane\modules" install-local examples/modules/echo
hx-mod "$env:APPDATA\Crane\modules" list
```

安装后模块页会出现条目，启用后其工具会通过 `hx-mcp-bridge` 出现在对话里。
