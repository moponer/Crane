# 0010 — 常驻记忆注入

- 日期：2026-12-01
- 目标：`crates/goose-mcp/src/memory/mod.rs`、`crates/goose/src/agents/prompt_manager.rs`
- 来源：Crane 记忆系统设计「常驻层：global 偏好 + 当前项目画像，带 token 预算与来源标签」

## 改动

### global 记忆（memory MCP 指令）

memory server 启动时原本把全部 global 记忆无上限写进 instructions。现在改为：

- 按分类排序；
- 每条截断到 240 字符；
- 总预算 4000 字符（约 1k token）；
- 超出时追加 `… more memories are available via memory_search`，不再无限膨胀。

### 当前项目记忆（系统提示）

`PromptManager::build_system_prompt_parts` 新增 `.with_memory(&session.working_dir)`：

- 读取 `<working_dir>/.crane/memory/*.txt`；不存在时回退 `.goose/memory/*.txt`；
- 解析 goose 记忆格式（空行分隔，可选 `# tags` 行），按分类排序；
- 生成 `## Project memories` 段，带分类标题、标签和正文；
- 每条截断 240 字符，总预算 4000 字符，超出时提示使用 `memory_search`；
- 该段通过现有 `prompt_extras` 机制进入 `# Additional Instructions`，并经过
  `sanitize_unicode_tags`。

## 重放

源码已随仓库跟踪，保留上述两个文件的改动即可。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test --config ..\..\engine.local.toml -p goose agents::prompt_manager
cargo test --config ..\..\engine.local.toml -p goose-mcp memory
cargo clippy --config ..\..\engine.local.toml -p goose -p goose-mcp --all-targets --no-default-features --features "<goose.lock.json 的 features>" -- -D warnings
```

预期：`project_memory_block` 的 3 个测试通过，memory 模块测试通过，clippy 无警告。
