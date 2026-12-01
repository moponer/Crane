# 0011 — Xray memory 分类

- 日期：2026-12-01
- 目标：`crates/goose-acp-types/src/custom_requests.rs`、`crates/goose/src/agents/context_report.rs`、`crates/goose/src/agents/prompt_manager.rs`、`crates/goose-mcp/src/memory/mod.rs`、`apps/goose-acp-client`、`apps/desktop/src/components/context_xray`
- 来源：Crane 记忆系统设计「Context Xray 增加 memory 分类」

## 改动

### 引擎

- `ContextCategory` 新增 `Memory`。
- 常驻记忆统一由 `PromptManager::with_memory` 注入：
  - `global_memory`：全局记忆目录（当前 Crane 配置目录，回退旧 `Block/goose`）；
  - `project_memory`：当前工作目录 `.crane/memory`（回退 `.goose/memory`）。
- memory MCP server 不再把 global 记忆塞进自己的 instructions，避免与系统提示重复；
  工具说明保留。
- `extra_descriptor` 把 `global_memory` / `project_memory` 归到 `ContextCategory::Memory`，
  Xray 会显示单独的 Memory 分类。
- 两个区块各自 4k 字符预算、单条 240 字符。

### Schema / 前端

- 重新生成 `crates/goose/acp-schema.json` 与 `acp-meta.json`。
- 修正 `apps/goose-acp-client/generate-schema.ts`：
  - schema 路径改为 `engine/goose/crates/goose/...`；
  - Windows 下用 `pathToFileURL` 判断直接运行，生成脚本不再静默跳过。
- 重新生成并编译 `@aaif/goose-acp-client`，`ContextCategory` 包含 `memory`。
- Xray 分类增加 `memory` 文案（复用 `memorySettings.title`）和颜色。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test --config ..\..\engine.local.toml -p goose agents::prompt_manager::tests::project_memory
cargo test --config ..\..\engine.local.toml -p goose agents::context_report
cargo test --config ..\..\engine.local.toml -p goose-mcp memory
cargo clippy --config ..\..\engine.local.toml -p goose-cli -p goose-mcp --all-targets --no-default-features --features "<goose.lock.json 的 features>" -- -D warnings

cd ..\..
pnpm --dir apps/goose-acp-client run generate
pnpm --dir apps/goose-acp-client run build:ts
pnpm --dir apps/desktop run typecheck
pnpm --dir apps/desktop run i18n:check
```
