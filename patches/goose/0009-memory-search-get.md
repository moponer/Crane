# 0009 — memory_search / memory_get

- 日期：2026-12-01
- 目标：`crates/goose-mcp/src/memory/mod.rs`
- 来源：Crane 记忆系统 P2（`docs/notes/proposed/feature/2026-11-30-memory-system-design.md`）

## 改动

在 memory MCP 扩展中新增两个工具：

- `memory_search { query, scope?, category?, limit? }`
  - `query` 按空白拆分，所有词都必须出现在分类、标签或正文中（AND，不做 embedding）。
  - `scope`：`all`（默认）/ `global` / `local`；默认同时搜索当前项目与全局。
  - `category` 可选过滤；`limit` 默认 20，上限 100。
  - 返回 JSON 数组：`id`、`scope`、`category`、`tags`、`content`、`snippet`、`score`。
- `memory_get { id }`
  - `id` 形如 `local:preferences:0`，由 `memory_search` 返回。
  - 返回该条记忆的完整内容与标签。

同时把 `.crane/memory` 的解析抽成 `parse_memory_entries`，与前端
`memoryFiles.ts` 的空白行 / `# tags` 格式保持一致。

## 重放

源码已随仓库跟踪，直接保留 `engine/goose/crates/goose-mcp/src/memory/mod.rs` 的改动即可。
如果要从干净上游重放，可把本文件对应的 diff 应用到同一路径。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test --config ..\..\engine.local.toml -p goose-mcp memory
cargo clippy --config ..\..\engine.local.toml -p goose-mcp --all-targets -- -D warnings
```

预期：`memory` 模块 11 个测试通过，clippy 无警告。
