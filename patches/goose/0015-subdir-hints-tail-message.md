# 0015 — 子目录 hints 移到请求尾部消息

- 日期：2026-12-02
- 目标：`crates/goose/src/agents/state_machine/ops_subdirectory_hints.rs`、
  `crates/goose/src/agents/state_machine/inference_preparation.rs`、
  `crates/goose/src/agents/context_report.rs`、`crates/goose/src/hints/load_hints.rs`、
  `crates/oi-kit-provider-types/src/conversation/message.rs` 及 8 处 turn-context 排除站点
- 来源：`docs/notes/proposed/performance/2026-12-01-context-injection-optimization.md` #3
- 前置：补丁 0014（按 hint 文件所在目录去重）

## 改动

### 尾部消息通道

- `MessageMetadata` 新增 `subdir_hints: bool`（serde default，旧 DB 行兼容），
  配套 `with_subdir_hints()` / `Message::is_subdir_hints()`。
- `SubdirectoryHintOperation` 继续产出 `subdir_hints:<dir>` prompt parts，但：
  - `inference_preparation.rs::prepare()` 用 `split_subdir_hint_parts` 把这些 parts
    从 system prompt 中拆出，`subdir_hints_event` 渲染为一条 agent-only user 消息
    （带 `subdir_hints` 标记），排在 turn-context 之前追加在请求尾部；
  - system prompt 只接收其余 parts——**发现新 hint 目录不再改写 system prompt，
    前缀缓存不再断链**。
- 去重来源从 `session.system_prompt_extras` keys 换成会话历史中的 hint 消息
  （`emitted_hint_dirs` 扫描 `is_subdir_hints()` 消息，经共享的
  `format_subdir_hint_block` / `parse_subdir_hint_dirs` 回读目录集合）。
  提示消息随对话持久化，后续请求天然去重。

### 排除站点（与 turn-context 同等待遇）

hint 消息是引擎生成的上下文事件，加入以下 turn-context 过滤：
`security/scanner.rs`、`security/adversary_inspector.rs`（2 处）、
`agents/state_machine/ops_context_relevance.rs`（2 处）、`acp/handoff.rs`、
`acp/provider.rs`（2 处）、`agents/platform_extensions/chatrecall.rs`、
`session/chat_history_search.rs`（2 处 SQL JSON 过滤）。

### Xray

- `context_report.rs` 同样拆分 parts 并把 hint 消息计入 messages，镜像真实请求；
- `MessageKind` 新增 `SubdirHints`，归入 `ContextCategory::AdditionalInstructions`，
  标签 "Subdirectory hints"——前端现有分类文案直接复用，无 UI 改动。
- `extra_descriptor` 的 `subdir_hints:*` 分支保留：升级前创建的会话，
  其 session extras 里仍有旧 key，Xray 继续正确分类。

## 已知行为变化（有意为之）

- 嵌套目录 hint 从 system prompt 段变成尾部消息段：
  `tests/prompt_skill_lifecycle.rs` 的断言已更新（hint 出现在请求 input、
  不再出现在 system prompt）。
- 压缩（compaction）后 hint 消息随被压缩的历史一起消失；再次触碰相应目录时
  重新发射（旧设计在 compaction 后同样不再注入，行为等价）。
- 旧会话（extras 里已有 `subdir_hints:*`）与新会话（消息通道）并存：
  旧块的 system prompt 部分保持稳定不重写，新发现的目录走消息通道。

## 重放

源码已随仓库跟踪，保留上述文件的改动即可。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test -p goose --lib subdirectory          # 6 passed
cargo test -p goose --lib hints::               # 含 roundtrip/去重用例
cargo test -p goose --lib prompt_and_skill_lifecycle
cargo test -p oi-kit-provider-types --lib metadata
# 引擎构建门禁
pnpm --dir apps/desktop run engine:build
```

基线对照说明：本机 `cargo test -p goose --lib` 有 ~71 个预存环境失败
（claude_code/gcpauth/hooks/plugins/网络类），与两次改动无关；
`test_shell_command_timeout` 单跑在基线同样失败（Windows `timeout`
在无交互 stdin 下立即退出），属环境敏感测试。
