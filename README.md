# Crane

本地优先的 Windows 桌面 AI 助手。Electron 外壳 + Rust 引擎（基于 goose v1.61.1 源码编译），
会话、记忆、文件索引全部落在本机，不依赖云服务。

- 应用标识：`dev.crane.desktop` ｜ 深链：`crane://` ｜ 引擎：`crane-engine.exe`
- 底座：[aaif-goose/goose](https://github.com/aaif-goose/goose) v1.61.1（Apache-2.0），UI 自其
  `ui/desktop` fork，品牌、深链、界面全面重构
- 语言：界面与文档默认中文

## 架构

```
Electron 壳（apps/desktop，React 19 + TS + Vite + Tailwind）
   │  ACP over HTTP/WS（crane serve）
   ▼
crane-engine.exe（goose-cli 源码编译，版本与 sha256 钉在 goose.lock.json）
   │  MCP
   ▼
hx-mcp-bridge（把 hx-module 的模块工具聚合成单一 MCP 端点）
```

引擎二进制**不入库**：由 `scripts/fetch-goose.ps1` 下载或本地编译后落到
`vendor/goose/<version>/`（已 gitignore）。goose 源码不入库，品牌补丁以
`patches/goose/*.md` 记录原文与重放步骤。

## 目录

```
apps/desktop            Electron 桌面端（package: crane-app）
apps/goose-acp-client   自动生成的 ACP 客户端类型（pnpm postinstall 构建）
apps/goose-acp          stdio 版 ACP，桌面端不需要，留作参考
apps/goose-binary       平台二进制分发壳
crates/hx-acp           ACP 客户端（Rust）
crates/hx-module        模块清单 / 注册表 / 生命周期 / RPC / 安装管线
crates/hx-shell         GPUI 外壳（实验线，非主路径）
examples/modules/echo   模块示例
patches/goose           对 goose 底座的品牌补丁记录
branding/crane          Logo、托盘、图标生成脚本
docs/notes              架构与决策记录
scripts                 fetch-goose.ps1 / bridge_acceptance.py
```

## 环境

| 项 | 要求 |
|---|---|
| 系统 | Windows x64（主目标） |
| Node | ^24.22.3（26.x 也可跑，仅有 engine 警告） |
| pnpm | >= 10.30 |
| Rust | 1.99.0（引擎从源码编译时用，见 `goose.lock.json`） |

## 运行

```powershell
# 安装依赖（apps/ 是 pnpm workspace 根）
cd apps
pnpm install

# 启动开发版
pnpm --dir apps/desktop run start-gui
```

首次启动前若本机没有引擎二进制：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/fetch-goose.ps1
```

## 校验

```powershell
# 前端（apps/desktop）
pnpm typecheck        # tsc --noEmit
pnpm lint:check       # typecheck + eslint + i18n 检查
pnpm test:run         # vitest

# Rust
cargo check --workspace --all-targets
```

提交前至少跑 `pnpm typecheck` 与相关测试；改动 Rust 侧再跑 `cargo check`。

## 发版

`apps/desktop` 使用 electron-forge + electron-builder（NSIS）：

```powershell
pnpm --dir apps/desktop run make
pnpm --dir apps/desktop run make:win32-installer
```

## 许可

Apache-2.0。见 `apps/desktop/NOTICE`（goose 派生声明与修改摘要）。

## 仓库

- GitHub：<https://github.com/moponer/Crane>
- Gitee：<https://gitee.com/cena926/crane>

## 决策记录

- `docs/notes/proposed/architecture/2026-11-28-engine-replacement-goose-acp.md`
- `docs/notes/proposed/architecture/2026-11-28-ui-fork-goose-desktop.md`
- `docs/notes/proposed/architecture/2026-11-28-hermix-next-development-plan.md`
- `docs/notes/proposed/feature/2026-11-28-crane-brand-naming.md`
