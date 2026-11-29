# Decision Note: Hermix Next — goose 底座 + 模块化 harness

Status: proposed — 2026-11-28 第二次修订。

> **2026-11-29 变更（T4 取消）**：relay 远程通道「雁书」、`~/.hermix` 数据迁移、
> workbench、preview 不再执行；产品收敛为本地单机工具。本笔记中涉及这四项的
> 里程碑与依赖作废，现行状态以 `HANDOFF-DEV.md` 为准。

> **界面基座已转向（2026-11-28 晚）**：用户拍板 fork goose 桌面端（Electron + React）。
> 本笔记中 **GPUI / 零 WebView2 / 模块 UI 仅声明式** 的部分由
> `2026-11-28-ui-fork-goose-desktop.md` 取代；**引擎（goose ACP）、模块化
> （hx-module）、安装管线、MCP 出口**继续有效。

> 修订记录：v1 是「移植老线 crate」（作废）；v2 把模块等同于 MCP server（方向错了）。
> 用户澄清：**要的是模块化——可独立更新/增删/启停、互不影响、前端可控**，
> MCP 只是 goose 消费工具的一个入口，不是模块架构本身。本版按此重写。

## Decision

### 1. 三条原则

1. **goose 是底座，不改它**：只通过配置、ACP、MCP 使用，上游升级零 fork 成本。
2. **功能是模块**：模块有自己的生命周期（安装/启用/停用/更新/卸载），可独立
   版本、独立进程、独立崩溃，互不影响；**核心不写功能代码**。
3. **MCP 只是边界，不是架构**：goose 只认 MCP 作为工具扩展点，所以**宿主**
   对 goose 暴露一个 MCP 端点；模块本身不必是 MCP server，也不必用 MCP 通信。
   UI、后台服务、通道、调度等模块与 MCP 无关。

### 2. 模块模型（与传输无关）

一个模块 = **清单 + 实现 + 贡献点**，由宿主统一管理。

```json
{
  "id": "office",
  "name": "Office 文档",
  "version": "0.3.1",
  "kind": "process",                  // native | process | mcp
  "entry": { "command": "hx-office", "args": [] },
  "contributes": {
    "tools": ["docx_read", "xlsx_read", "pptx_export"],   // 供 agent 调用
    "views": ["office.settings"],                          // 前端界面（声明式）
    "services": ["document-index"],                        // 后台常驻能力
    "commands": ["office.export"]                          // 前端命令面板
  },
  "capabilities": { "fs": ["workspace"], "net": [], "exec": ["pandoc"] },
  "autostart": false,
  "lazy": true
}
```

**三种模块类型**（同一套生命周期与管理界面）：

| kind | 实现 | 适用 | 独立更新 | 隔离 |
|---|---|---|---|---|
| `native` | Rust trait，随核心编译，运行时启停 | 轻量、无外部依赖（如设置页小组件） | 只能随核心版本更新 | 同进程（逻辑隔离，不做崩溃隔离） |
| `process` | 独立可执行（Rust/Python/Node 均可），宿主用内部 RPC 通信 | **第一方重功能**（office/memory/voice/automation） | ✅ 替换二进制即更新 | 独立进程，崩溃不影响核心 |
| `mcp` | 外部现成 MCP server（Playwright、Serena 等） | 第三方/生态能力 | ✅ 由上游版本决定 | 独立进程 |

**宿主与 goose 的边界**：`hx-host` 对 goose 只暴露**一个** MCP 端点，把启用模块
的工具按 `模块.工具` 命名空间转发过去（`office.docx_read`、`memory.search`）。
- 模块作者不写 MCP、不关心 JSON-RPC；
- 关掉模块 → 宿主不再列出其工具（MCP `tools/list_changed` 支持情况待验证；
  不支持时以新会话生效并在 UI 明示）；
- 外部 MCP server 由宿主当做一个 `mcp` 模块吞咽、再统一导出，避免 goose 里出现
  十来个 MCP 端点。

### 3. 前端：模块管理是产品的一等界面

- **模块页**：列表（图标/名称/版本/状态/占用）、启用·停用开关、安装、更新、
  卸载、配置、权限查看、日志、崩溃自动禁用提示。
- **启停语义**：停用 = 工具立即从会话中消失（或下一轮生效）、后台服务停止、
  界面入口隐藏；不影响其他模块与核心。
- **更新语义**：替换该模块文件 → 只重启该模块进程 → 会话与其它模块不断。
- **故障语义**：模块崩溃 → 该模块标记异常、自动重启（有限次）→ 连续失败自动
  停用并提示；核心与其它模块继续工作。
- **界面贡献**：模块只能提供**声明式视图**（表单/列表/图表/状态面板），GPUI
  原生渲染；模块不得携带 HTML/JS（零 WebView2，MCP Apps 不支持）。

### 4. 底座能力（goose，不重写）

loop、上下文与压缩、provider、通用工具（shell/apply_patch/文件/搜索）、会话
持久化与 `session/load`、权限模式与审批请求、ACP、MCP 消费、执行沙箱。

**底座分发（2026-11-28 补）**：goose 以**钉版本的官方二进制**进入产品，不 vendor
源码、不 fork。

- `goose.lock.json` 记录版本 / 资产名 / URL / sha256 / 许可；
- `scripts/fetch-goose.ps1` 下载并校验到 `vendor/goose/<version>/`（二进制不入库）；
- 运行时解析：`GOOSE_BIN` → vendored → PATH；
- 安装包内自带 vendored 二进制，用户不需要预装 goose；
- 升级底座 = 改 lock + 重新 fetch/打包，核心代码零改动。
- 实测：`goose-acp` v1.61.1 的 `initialize` 声明 `mcpCapabilities.http=true`，
  宿主后续可直接提供 HTTP MCP，桥接进程是可去掉的一层。

### 5. 功能模块与开源选型

> 「核」= 发布前核实许可与打包方式（GPL/AGPL 只允许进程调用，不链接进闭源二进制）。

| 领域 | 模块（kind） | 选型 | 许可 |
|---|---|---|---|
| 代码开发 | `code-intel`（mcp） | **Serena**（LSP 驱动的代码 MCP）+ rust-analyzer/clangd；tree-sitter | MIT |
| 浏览器 | `browser`（mcp） | **Playwright MCP**（Microsoft） | Apache-2.0 |
| 网页检索 | `web`（process/remote） | **SearXNG** 自建 或 Brave/Tavily API；**Firecrawl** 抓正文 | 核 / 商业 |
| 记忆 | `memory`（process 或 mcp） | **basic-memory**（本地 Markdown，Obsidian 兼容）或 **Mem0**；向量 `Qdrant/LanceDB` | AGPL 核 / Apache-2.0 |
| 知识库/RAG | `knowledge`（process） | **Docling**（解析）+ 向量库 | MIT / Apache-2.0 |
| 办公读取 | `office`（process） | **Docling** + **markitdown** + `calamine` + `pdfium`/`hayro` | MIT / BSD |
| 办公生成 | `office`（process） | **Pandoc**（md→docx/pptx/pdf）+ **Typst**（PDF） | GPL 进程调用 / MIT |
| 桌面自动化 | `desktop`（mcp） | **Windows-MCP** / pywinauto MCP | MIT |
| 语音 | `voice`（process） | **whisper.cpp** + **Piper** + Silero VAD | MIT |
| 定时/自动化 | `automation`（process） | **mcp-cron** 或系统计划任务；重型可选 Windmill | 核 |
| 远程/通知 | `remote`（native/process） | `goose serve`（HTTP/WS）+ **ntfy** / **Matrix** / **Telegram** | Apache-2.0 / 核 |
| 凭据 | `secrets`（mcp/native） | **Bitwarden CLI** / **1Password CLI** / Windows 凭据管理器 | 各自 |
| 可观测 | `observability`（native） | **OpenTelemetry** OTLP + **Langfuse**（可选） | MIT |
| 评测 | `evals`（process） | **promptfoo** / **Inspect AI** | MIT |

代码模块只增强「符号级检索/编辑」，执行仍走 goose 的 shell/patch——不引入第二个
agent loop。

### 6. 核心（薄层）

| 组件 | 职责 | 不做 |
|---|---|---|
| `hx-shell`（GPUI） | 聊天、工具行、审批卡、设置、**模块管理**、预览 | 不解析 HTML，不含领域逻辑 |
| `hx-acp` | ACP 传输/事件归类/权限桥 | 不实现 agent 语义 |
| `hx-host` | 模块清单、生命周期、健康、能力校验、**唯一 MCP 出口**、RPC 路由 | 不实现领域功能 |
| `hx-store` | 会话展示副本、搜索、设置（SQLite） | 不作为模块的通用数据库 |
| `hx-update` | 安装包、升级、回滚 | — |
| `hx-migrate` | 老线数据一次性导入 | 不做双向同步 |

### 7. 里程碑

| # | 里程碑 | 交付 | 验收 | 估算 |
|---|---|---|---|---|
| M0 | 骨架 | GPUI 窗口 + ACP 传输 | ✅ 完成 | — |
| **M1** | **模块宿主 + 管理界面** | 清单规范；三种 kind 的生命周期；模块页（启停/安装/更新/卸载/配置/日志）；一个 `native` + 一个 `process` 模块 | 停用→工具消失；杀进程→应用存活+自动重启；替换模块二进制→只重启该模块；连续崩溃→自动停用 | 3 周 |
| M2 | 聊天纵切 | 流式、工具行、审批、取消、会话恢复；中文 IME | 真实任务端到端；IME 通过 | 3 周 |
| M3 | 首批功能模块 | `code-intel`、`web`、`office`、`memory` | 每个模块一条端到端；启停互不影响 | 4 周 |
| M4 | 远程/语音/桌面 | `remote`、`voice`、`desktop` | 手机消息、语音问答、桌面点击 | 3 周 |
| M5 | 预览与交付 | 原生预览、无 WebView2 安装包、升级、签名 | 干净 Win11 安装即用 | 3 周 |
| M6 | 迁移与切换 | `hx-migrate`、回归套件、老线 tag、回滚 | 10 条真实任务全绿；回滚成功 | 2 周 |

合计约 **18–20 周**（单人）。

### 8. 模块化的验收清单（这是「模块化」的定义）

1. **独立启停**：前端开关某模块，其工具/视图/服务立即消失或恢复，其他模块与
   核心行为不变。
2. **独立更新**：只替换该模块文件，只重启该模块，会话不断。
3. **独立故障**：模块死循环/崩溃 → 其他功能照常；有限重启后自动停用并告知。
4. **独立卸载**：删除模块文件与配置，不残留悬空引用（工具名、视图、服务）。
5. **能力隔离**：模块只能访问清单声明的文件/网络/进程；越权拒绝启动。
6. **无核心改动**：新增一个模块不需要改 `hx-shell`/`hx-acp` 的代码。

第 6 条是「可呼吸」的硬标准：能力增长靠加模块，不靠改 harness。

### 9. 供应链与分发

- 模块来源白名单（官方索引 + 本地路径）；未知来源默认禁用。
- Python/Node 模块用 `uvx`/`npx` 固定版本，或打包 standalone 消除运行时依赖。
- 发布前许可门禁；goose/GPUI 的 Apache-2.0 NOTICE 随包分发。

### 10. 插件来源与安装管线（GitHub 作为模块库）

模块清单增加 `source`，宿主据此**在运行时**安装/更新，不需要重新编译核心：

```json
{
  "id": "browser",
  "kind": "mcp",
  "source": {
    "type": "github",
    "repo": "microsoft/playwright-mcp",
    "asset": "playwright-mcp-*.zip",
    "mirror": ["gitee:playwright-mcp"]
  },
  "entry": { "command": "npx", "args": ["-y", "@playwright/mcp@0.0.35"] },
  "engine": ">=0.1.0",
  "sha256": "…"
}
```

**来源类型**（同一套安装器，抽象掉网络差异）：

| type | 解析方式 | 用途 |
|---|---|---|
| `github` | Releases API → 选资产 → 下载 | 主渠道 |
| `gitee` / `mirror` | 同一资产的镜像 | 国内网络（本机实测 GitHub 443 不稳） |
| `url` | 直接下载 zip/tar | 企业内网 |
| `local` | 本地目录/二进制 | 开发与离线安装 |

**安装管线**（宿主 `hx-host`）：

1. **解析**：读 `source` → 取最新 release（semver，尊重 `engine` 兼容范围）。
2. **下载**：写入临时目录；校验 `sha256`；可选 Sigstore/cosign 签名。
3. **解包**：`modules/<id>/<version>/`，校验 `module.json` 与入口存在。
4. **校验**：能力声明（fs/net/exec）展示给用户确认；未知来源默认拒绝。
5. **注册**：写入模块注册表；按 `autostart/lazy` 启动；工具经宿主 MCP 端点暴露。
6. **更新**：替换目录 → 只重启该模块进程 → 失败自动回滚到上一版本。
7. **卸载**：停进程 → 删目录 → 清理工具/视图/服务引用。

**发现渠道**：

- 官方 **registry 索引**（我们维护的 JSON，放在一个 repo 里）：已审核模块 + 版本 +
  校验和；桌面端「模块市场」拉这个索引。
- **从 GitHub URL 安装**（高级模式）：粘贴仓库/Release 链接，走同一管线，但必须
  显式确认能力与来源。
- 镜像优先：GitHub 不可达时自动回退 `gitee`/`mirror`（本机实测 GitHub 443 会
  间歇性失败，这不是可选项）。

**能直接装什么、不能装什么**（重要）：

| GitHub 项目形态 | 接入方式 | 能否热装 |
|---|---|---|
| 已经是 MCP server | `mcp` 模块，`npx`/`uvx`/预编译二进制启动 | ✅ |
| CLI 工具 | `process` 模块 + 薄适配器（我们写一次适配层） | ✅ |
| Python/Node 库 | 打进 `process` 适配器，用自己的运行时（uv/npx） | ✅ |
| Rust crate（纯库） | 不能动态链接进运行中的应用；要么编进 `process` 适配器，要么上游提供 CLI/MCP | ⚠️ 需适配器 |
| 需要共享地址空间的性能库 | `native`，随核心编译 | ❌ 只随版本 |

**安全边界**：GitHub 是任意代码来源。默认只允许官方索引；URL 安装需二次确认；
校验和强制；能力白名单；模块进程默认无网络（除非声明）；GPL/AGPL 模块只做进程
调用；发布前跑许可门禁。

## Alternatives considered

- **所有功能都做成 MCP server（v2）**：用户否决。MCP 是 goose 的工具入口，不是
  模块架构；把 UI/服务/通道都塞进 MCP 会让核心被协议绑架。
- **移植老线 crate（v1）**：仍是自己维护功能，与「不自研」相反。
- **native-only（全部进程内）**：无法独立更新，且一个 panic 会拖垮核心。
- **WASM 模块**：沙箱与热载优雅，但生态/调试成本高，第一方重功能（PDF/Office）
  不现实；留作未来选项。
- **MCP Apps（HTML UI）**：与零 WebView2 冲突，不支持。

## Consequences

- 模块化是产品能力（管理界面 + 生命周期 + 隔离），不是「加个协议」；M1 因此
  排在聊天之前。
- 工具动态增删依赖 MCP `tools/list_changed` 的兼容性，若不支持则以新会话生效，
  UI 必须明示（不能假装实时）。
- 第一方功能用 `process` 模块承载：可独立更新，但要管理子进程与版本兼容。
- 核心保持薄：约 6 个 crate；任何领域逻辑进错地方都算架构违规。
