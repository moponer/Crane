# Crane

Crane 是一个**本地优先的 Windows 桌面 AI 助手**：Electron 界面 + Rust 引擎
（基于 [goose](https://github.com/aaif-goose/goose) v1.61.1 源码编译）。
会话、记忆、权限规则、模型配置都保存在本机；模型请求只发往你选择的提供商。
界面默认简体中文。

> 当前为早期版本（Windows x64），安装包**未签名**，SmartScreen 可能提示。
> 应用版本 1.61.9；引擎仍基于上游 goose v1.61.1。

## 功能

- **对话与工具**：文件读写、命令执行、代码检索（内置 `grep`）、MCP 扩展、Recipe、子代理
- **权限审批**：自主执行 / 每次询问 / 智能审批三种模式；支持工具级「永不允许」，会话内可随时切换
- **内置截图**：全局热键框选或单击整窗、矩形/箭头/画笔/文字/马赛克、撤销、复制到剪贴板或保存
- **更新**：托盘「检查更新」读取 GitHub Releases 并打开下载页（不自动安装未签名包）
- **记忆**：项目提示（`.cranehints`）、技能（`.agents/skills`、`.crane/skills`）、长期记忆与历史会话
- **模块系统**：`hx-module` 模块清单/生命周期，`hx-mcp-bridge` 把模块工具聚合为一个 MCP 端点。
  模块页的启停/安装/卸载走 `hx-mod`，启用模块后其 `contributes.tools` 才会暴露给 agent。
- **日常使用**：多窗口、消息队列、定时计划、技能、主题（light / dark / aura）、17 种界面语言
- **Live Voice**：实时语音对话（需所选提供商支持）
- **本地模型（可选）**：通过 Ollama 或 OpenAI 兼容的本地服务接入；不内置推理引擎，云端模型仍是主路径

## 本地模型（可选，不内置）

Crane 不在安装包里打包本地推理引擎。需要本地模型时，用 **Ollama** 或任意
**OpenAI 兼容**的本地服务（LM Studio、vLLM、llama.cpp server 等），在
设置 → 提供商里接入即可；模型请求仍然只发生在你的机器上。

Ollama：

```powershell
# 安装 Ollama 后拉一个适合本机的模型
ollama pull qwen2.5:7b
```

1. 设置 → Providers → Add / Connect Provider → **Ollama**
2. Host 默认 `http://localhost:11434`，保存后选择 `qwen2.5:7b`
3. 首次引导页如果检测到本机 Ollama，会显示提示

LM Studio / vLLM / llama.cpp server 等：Add Provider → **OpenAI Compatible**，
API URL 填对应的 `/v1` 地址（如 LM Studio 的 `http://localhost:1234/v1`），
模型名按服务端实际名称填写，通常不需要 API Key。

参考配置：7–8B 的 4-bit 量化模型在 16 GB 内存的机器上可运行，但 agent 场景
（长系统提示 + 工具循环）建议 32 GB 内存或 8–12 GB 显存；本地模型的速度与
工具调用稳定性取决于硬件和模型，不承诺与云端模型一致。

## 快速开始（使用安装包）

1. 从 [Releases](https://github.com/moponer/Crane/releases) 下载
   `Crane-win32-x64-setup.exe`
2. 退出正在运行的 Crane，双击安装（按用户安装，可改目录）
3. 启动后按提示配置模型提供商；API Key 加密保存在本机

默认快捷键：

| 功能 | 快捷键 |
|---|---|
| 聚焦 Crane 窗口 | `Ctrl+Alt+G` |
| 快速启动器 | `Ctrl+Alt+Shift+G` |
| 截图 | `Ctrl+Shift+A` |

覆盖安装会尝试先卸载旧版本；旧版卸载器失败时会继续覆盖安装（文件会被重写）。

## 架构

```
Electron 壳（apps/desktop，React 19 + TS + Vite + Tailwind）
   │  ACP over HTTP/WS（crane serve）
   ▼
crane-engine.exe（goose-cli v1.61.1 源码编译，版本与 sha256 钉在 goose.lock.json）
   │  MCP
   ▼
hx-mcp-bridge（把 hx-module 的模块工具聚合成单一 MCP 端点）
```

- 引擎源码随仓库跟踪：`engine/goose`（上游 v1.61.1 + Crane 补丁）。
- 引擎二进制不入库：`node scripts/build-engine.js` 会从 `engine/goose` 编译，
  并拷到 `apps/desktop/src/bin/` 与 `vendor/goose/<version>/`（后两者 gitignore）。
- 对上游的改动同时保留在 `patches/goose/*.md`，用于审计与上游升级时重放。
- 前端主题令牌唯一来源：`apps/desktop/src/theme/theme-tokens.ts`。

## 目录

```
apps/desktop            Electron 桌面端（package: crane-app）
apps/goose-acp-client   自动生成的 ACP 客户端类型（pnpm postinstall 构建）
apps/goose-acp          stdio 版 ACP，桌面端不需要，留作参考
apps/goose-binary       平台二进制分发壳
crates/hx-acp           ACP 客户端（Rust）
crates/hx-module        模块清单 / 注册表 / 生命周期 / RPC / 安装管线
crates/hx-shell         GPUI 外壳（实验线，非主路径）
engine/goose            goose v1.61.1 源码（含 Crane 补丁，正式跟踪）
examples/modules/echo   模块示例
patches/goose           对 goose 底座的补丁记录
patches/electron-builder NSIS 覆盖安装补丁记录
branding/crane          Logo、托盘、图标生成脚本
docs/notes              架构、审计与决策记录
scripts                 build-engine.js / fetch-goose.ps1 / bridge_acceptance.py
```

## 开发

要求：

| 项 | 要求 |
|---|---|
| 系统 | Windows x64（主目标） |
| Node | ^24.22.3（26.x 可运行，仅有 engine 警告） |
| pnpm | >= 10.30 |
| Rust | 1.99.0（从源码编译引擎时需要，见 `goose.lock.json`） |

```powershell
# 安装依赖（apps/ 是 pnpm workspace 根）
cd apps
pnpm install

# 启动开发版（需要先有引擎二进制）
pnpm --dir apps/desktop run start-gui

# 从源码编译引擎（首次或改过 engine/goose 后）
pnpm --dir apps/desktop run engine:build

# 编译模块系统二进制（hx-mod / hx-mcp-bridge；start-gui 缺文件时会自动补）
pnpm --dir apps/desktop run modules:build

# 校验引擎产物与 goose.lock.json 的 sha256
pnpm --dir apps/desktop run engine:check
```

`scripts/fetch-goose.ps1` 只下载 stdio 版 `goose-acp.exe`；HTTP/WS 引擎由
`engine/goose` 源码编译，不再依赖预编译的 `crane-engine.exe`。

校验：

```powershell
# 前端（apps/desktop）
pnpm typecheck        # tsc --noEmit
pnpm lint:check       # typecheck + eslint + i18n 一致性
pnpm test:run         # vitest

# Rust
cargo check --workspace --all-targets

# 引擎源码
pnpm --dir apps/desktop run engine:build
pnpm --dir apps/desktop run engine:check
```

## 打包与发版

```powershell
# 应用目录（含 resources/bin 引擎与 uv/npx shims）
pnpm --dir apps/desktop run package

# NSIS 安装包（会先给 electron-builder 模板打覆盖安装补丁）
pnpm --dir apps/desktop run make:win32-installer

# 安装 → 覆盖安装冒烟
pnpm --dir apps/desktop run smoke:installer
```

产物：`apps/desktop/out/make/nsis/win32/x64/Crane-win32-x64-setup.exe`。

## 数据与兼容

- 配置/数据/状态：`%APPDATA%\Crane\crane\{config,data,state}`；首次启动会从旧的
  `Block\goose` 目录迁移。
- 新路径优先、旧路径兼容读取：
  - 项目提示：`.cranehints`（仍读 `.goosehints`、`AGENTS.md`）
  - 技能：`.crane/skills`（仍读 `.goose/skills`、`.agents/skills`、`.claude/skills`）
  - 记忆：`.crane/memory`（旧 `.goose/memory` 可读）
  - 配方/子代理：`.crane/{recipes,agents}`（旧 `.goose/*` 可读）
- `GOOSE_*` 环境变量与 recipe schema（`goose_model` / `goose_provider`）保留，
  用于兼容现有配置与脚本。

## 许可

Apache-2.0。派生与修改声明见 `apps/desktop/NOTICE`；上游版权归 Goose 项目
（AAIF）及其贡献者所有。
