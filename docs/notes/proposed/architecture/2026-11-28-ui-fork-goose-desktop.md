# Decision Note: 界面基座改为 fork goose 桌面端（Electron）

Status: proposed — 2026-11-28。用户拍板：**在 goose 桌面端基础上改，界面用现成的，
最后再加我们的**。本笔记取代 `2026-11-28-hermix-next-development-plan.md` 中关于
GPUI / 零 WebView2 / 声明式模块 UI 的决策。

## Decision

### 1. 形态

```
Electron 壳（fork 自 goose `ui/desktop`，React 19 + TS + Vite + Tailwind）
        │ ACP（stdio）
        ▼
goose-acp（Rust 引擎，钉版本源码/二进制）
        │ MCP
        ▼
我们的模块宿主（hx-module / hx-mcp-bridge）
```

- **继承**：聊天、会话、工具卡片、扩展管理、设置、recipes、定时任务、i18n 框架、
  Electron 自动更新、NSIS 打包。
- **替换**：品牌与 app id、图标、默认 provider、启动画面；补 zh-CN。
- **新增**：模块管理（我们的生命周期/启停/安装/日志）、relay、记忆/技能、workbench、
  preview、数据迁移。
- **放弃**：GPUI 界面、零 WebView2、模块 UI 仅声明式、`hx-shell` 的窗口实现。

### 2. 为什么转向（与上一版对比）

| | Electron fork（选定） | GPUI 重写（上一版） |
|---|---|---|
| 完整界面 | 现成（周级） | 数月 |
| 安装包 | 156–227 MB（自带 Chromium） | 几 MB + 引擎 |
| 内存 | 数百 MB | 数十 MB |
| 模块 UI | 可继续用 HTML / MCP Apps | 只能声明式 |
| 上游同步 | 合并 React 改动 | 引擎跟版本，界面自控 |
| 风险 | Chromium CVE、体积、fork 维护 | 中文 IME/无障碍/组件层自建 |

用户优先级：**先有完整可用的产品**，体积与 Chromium 可接受。

### 3. Fork 方式

- 来源：`aaif-goose/goose` tag **v1.61.1**（Apache-2.0），只取 `ui/desktop`（含
  `packages/` 中被其引用的 TS 包，如 ACP client），不取 Electron 之外的其它 UI。
- 落位：`next/apps/desktop/`，**复制**而非 submodule——我们要重度改品牌与功能，
  复制比长期 patch 干净；`next/apps/desktop/UPSTREAM.md` 记录上游 tag/commit、
  同步策略（按上游 release 做 diff 合并，不追 main）。
- 合规：保留 Apache-2.0 NOTICE，修改文件按 §4(b) 标注；替换 Goose 名称/图标
  （商标不与 Apache-2.0 一起授权）。
- 构建：pnpm + electron-forge（复用上游脚本），NSIS 出包。

### 4. 模块化如何落在这个壳里

- `hx-module` 的生命周期与安装管线不变；模块 UI 走壳里的扩展/模块页（React）。
- 工具仍由 `hx-mcp-bridge` 以**一个** MCP 端点交给 goose；壳只负责展示与开关。
- 关闭模块 → bridge 的 `tools/list` 立即少一项（或新会话生效）；壳里同步隐藏入口。
- 上游的扩展页（MCP extensions）与我们的模块页并存：扩展 = 第三方 MCP，
  模块 = 我们的受管单元（安装/更新/权限/日志）。

### 5. 里程碑（修订）

| # | 里程碑 | 交付 | 验收 |
|---|---|---|---|
| M0a | 源码与壳落地 | goose 源码钉版本；`next/apps/desktop` 拷贝；pnpm 装依赖、能起窗 | 本地启动，连上我们的 goose-acp |
| M0b | 品牌与中文化 | 名称/app id/图标/关于页；zh-CN 文案；默认 provider 配置 | 全新安装无 Goose 品牌；中文界面 |
| M1 | 模块管理 | 模块页（列表/启停/安装/更新/日志）+ bridge 接线 | 停用模块 → 工具消失；安装 GitHub 模块 → 可用 |
| M2 | 产品面 | relay、记忆/技能、workbench、preview、数据迁移 | 每项一条端到端 |

## Alternatives considered

- **GPUI 重写**：界面质量与体积最好，但数月工期、中文 IME/无障碍风险；用户选择速度。
- **只参考 goose 桌面端、仍用 GPUI**：保留零浏览器，但等于重写；被否决。
- **fork 整个 goose 仓库（含 Rust 引擎）**：引擎不需要改就不 fork；用钉版本源码/二进制，
  减少合并面。只有需要插件入口补丁时才在 Rust 侧开补丁系列。
- **保留 Tauri + 我们现有 React**：老线 UI 已冻结，功能面不如 goose 桌面端完整。

## Consequences

- 安装包与内存显著变大；Chromium 安全更新成为发布流程的一部分（随 Electron 升级）。
- 上游 `ui/desktop` 迭代快，必须固定合并节奏；不允许直接跟 main。
- HTML 模块 UI / MCP Apps 重新可用，之前「声明式 UI」的限制解除。
- `next/crates/hx-shell`（GPUI）降级为可选实验，不再阻塞主线；`hx-acp` 仍可复用。
- 数据迁移、relay、workbench 仍是主要工作量，换壳不减少这部分。
