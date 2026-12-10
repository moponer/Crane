# Goose 引擎补丁 0008 — Crane 品牌清理与 `.crane*` 路径别名

- 应用时间：2026-11-30
- 生效方式：编译期改动，必须重编 `goose.exe`。
- 范围：内置技能、扩展/工具元数据、提示词描述、MCP server 名称、hints/skills/memory/recipes/agents 路径。

## 1. 内置技能

- `crates/goose/src/skills/builtins/goose_doc_guide.md` → `crane_doc_guide.md`
  - `name: crane-doc-guide`
  - 描述与正文改为 Crane；说明 Crane 基于 goose，上游文档仍是引擎行为依据
  - 占位符 `{{GOOSE_DOCS_ROOT}}` → `{{CRANE_DOCS_ROOT}}`
  - **修正（2026-12-10）**：改名时旧文件 `goose_doc_guide.md` 未删除，而
    `builtin.rs` 用 `include_dir!` 打包整个 `builtins/` 目录，导致技能页同时
    出现 `goose-doc-guide` 和 `crane-doc-guide` 两个内置技能。已删除旧文件。
- `skills/mod.rs`：`DEFAULT_CRANE_DOCS_ROOT`、`crane-doc-guide` 判定；
  `config/base.rs::get_goose_docs_root` 先读 `CRANE_DOCS_ROOT`，回退 `GOOSE_DOCS_ROOT`
- 相关测试（`sources.rs`、`acp_custom_requests_test.rs`）同步改名

## 2. 扩展 / 工具 / 提示词文案

- `platform_extensions/mod.rs`：Todo、Apps 描述去 goose
- `apps.rs`：4 条工具描述 “Goose app” → “Crane app”
- `ext_manager.rs`：`goose context` / `goose settings` → Crane
- `code_execution.rs`：`Goose tool names` → Crane
- `prompt_template.rs`：`goose's personality`、`Goose apps` → Crane
- `goose-mcp/tutorial`：instructions “new to using goose” → Crane

## 3. shell 环境

`developer/shell.rs`：

```rust
const AGENT_ENVIRONMENT: [(&str, &str); 3] = [
    ("AGENT", "crane"),
    ("CRANE_TERMINAL", "1"),
    ("GOOSE_TERMINAL", "1"), // 兼容旧脚本
];
```

## 4. MCP server 名称

- `goose-memory` → `crane-memory`
- `goose-tutorial` → `crane-tutorial`
- `goose-computercontroller` → `crane-computercontroller`
- `goose-autovisualiser` → `crane-autovisualiser`
- 临时目录前缀 `goose-computer-controller-` → `crane-computer-controller-`

## 5. 路径别名（Crane 优先、goose 回退）

| 内容 | 新路径 | 兼容 |
|---|---|---|
| 项目提示 | `.cranehints` | 仍读 `.goosehints`、`AGENTS.md` |
| 项目技能 | `.crane/skills` | 仍读 `.goose/skills` |
| 本地记忆 | `.crane/memory` | 目录存在时读 `.goose/memory`；新写入用 `.crane/memory` |
| 项目 recipes | `.crane/recipes` | 仍搜 `.goose/recipes` |
| 项目 agents | `.crane/agents` | 仍搜 `.goose/agents` |
| 全局记忆 | `%APPDATA%\Crane\crane\config\memory`（goose-mcp APP_STRATEGY 改为 dev.crane/Crane/crane） | 新目录不存在时读旧 `Block/goose/config/memory` |

`goose-mcp` 的 `APP_STRATEGY` 从 `Block/goose` 改为 `dev.crane/Crane/crane`，与
`crates/goose/src/config/paths.rs` 保持一致。

## 6. 保留不动

- `GOOSE_*` 环境变量与 config key（兼容现有配置/脚本；`CRANE_*` 为新增优先项）
- `.goosehints` / `.goose/*` 读取回退
- recipe schema 的 `goose_model` / `goose_provider`
- 来源声明 “基于开源引擎 goose（Apache-2.0）”

## 重放步骤

1. 应用 0001–0007。
2. 按本文件改源码（或从 `next/patches/goose/0008-*` 的清单逐项应用）。
3. `cargo test -p goose --lib skills hints sources`
4. `cargo test -p goose-mcp --features "memory-server,tutorial-server,computer-controller,autovisualiser" memory`
5. 重编 release，替换 `crane-engine.exe`，更新 `goose.lock.json`。
