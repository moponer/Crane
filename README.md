# Hermix Next（新线）

与老线（`hermix-desktop`，Tauri + 自研引擎）**并行存在、互不干扰**的新实现：

- **引擎**：`goose acp` 子进程（Apache-2.0，Rust，Windows 原生桌面），经 ACP 通信。
- **UI**：**fork goose 桌面端**（Electron + React 19 + Vite + Tailwind），在 `next/apps/desktop`；
  接受自带 Chromium 的体积与内存，换取现成完整界面（见 `2026-11-28-ui-fork-goose-desktop.md`）。
- **产品面**：记忆/技能数据、中文文案、安装器。**relay（雁书）、workbench、preview
  已取消**（2026-11-29，见 `HANDOFF-DEV.md`）；产品收敛为本地单机工具。

决策记录：`docs/notes/proposed/architecture/2026-11-28-engine-replacement-goose-acp.md`。

## 底座（goose）怎么进来

- 版本与 sha256 钉在 `goose.lock.json`：**v1.61.1**，官方 `goose-acp-x86_64-pc-windows-msvc.zip`（9.45 MB）。
- 二进制**不入库**：`./scripts/fetch-goose.ps1` 下载 → 校验 sha256 → `vendor/goose/<version>/goose-acp.exe`。
- 运行时解析顺序：`GOOSE_BIN` → `vendor/goose/<version>/`（按 exe 目录向上找，再找 cwd）→ PATH 里的 `goose-acp` / `goose`。
- 安装包会把 vendored 二进制一起打进去；用户机器**不需要预装 goose**。
- 2026-11-28 实测握手：`initialize` 返回 `protocolVersion 1`、`agentInfo goose 1.61.1`、
  `mcpCapabilities.http=true`（宿主以后可直接提供 HTTP MCP，桥接进程是可去掉的一层）。

## 隔离约定（必须遵守）

| 项 | 值 | 为什么 |
|---|---|---|
| 工作树 | `F:\spiker\hermix-next`（分支 `next`） | 不与老线脏树共用 |
| 构建目录 | `F:\spiker\hermix-next\next\target`（默认） | 不抢老线的 cargo 锁 |
| 数据目录 | `HERMIX_HOME=F:\hermix-next-data` | 不碰 `~/.hermix` 的会话/记忆 |
| 端口 | 新线默认 **3017**，老线 3016 | 两条线可同时跑 |
| 安装包 | 独立 app id / 独立安装目录 | 不覆盖已装的老版本 |

> 首次构建 gpui 会拉较多依赖；后续增量很快。

## 目录

```
next/
├── Cargo.toml            # 独立 workspace（不并入老线 workspace）
└── crates/
    ├── hx-acp/           # ACP 客户端：spawn `goose acp`，NDJSON JSON-RPC
    └── hx-shell/         # GPUI 外壳（M0：窗口 + 状态行）
```

## 运行

```powershell
# 一次性：装 goose CLI 并配置 provider（官方文档）
#   https://goose-docs.ai/docs/quickstart

cd F:\spiker\hermix-next\next
$env:GOOSE_BIN = "C:\path\to\goose.exe"   # 或已在 PATH 里则省略
$env:HERMIX_HOME = "F:\hermix-next-data"
cargo run -p hx-shell
```

## 里程碑

- **M0（当前）**：GPUI 窗口能起；`hx-acp` 能完成 initialize / session/new / prompt；
  UI 尚未消费 `session/update`。
- **M1（进行中）**：`hx-module` 已落地清单 / 注册表 / 进程生命周期 / 模块 RPC /
  单一 MCP 端点 / 安装管线（本地·zip·URL·GitHub Release）/ `hx-mcp-bridge`
  （36 条测试）；示例模块 `examples/modules/echo`。待做：模块页接 GPUI、能力校验。
- **M0'（G1–G5 门槛）**：中文 IME 输入框、1 万条消息列表、原生预览、UIA、无
  `WebView2Loader.dll` 的安装包——见决策笔记。
- **M1**：parity 清单（聊天/工具/审批/会话/记忆）逐项打勾。
- **M2**：老线删除，新线成为 `main`；老线打 tag 留退路。

## 不做

- 不再内置自定义应用（已从老线移除）。
- 不引入任何 WebView/HTML 渲染依赖；Mermaid 等 HTML 产物降级为代码块。
