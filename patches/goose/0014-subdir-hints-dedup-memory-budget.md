# 0014 — 子目录 hints 去重与记忆预算修正

- 日期：2026-12-01
- 目标：`crates/goose/src/hints/load_hints.rs`、`crates/goose/src/agents/state_machine/ops_subdirectory_hints.rs`、`crates/goose/src/agents/prompt_manager.rs`
- 来源：`docs/notes/audit/2026-12-01-context-injection-audit.md`
  （实测：同一份 `apps/desktop/.goosehints` 被注入 9 遍，8,977 tokens，占系统提示词 62%）

## 改动

### 子目录 hints 按目录去重（load_hints.rs）

- `SubdirectoryHintTracker` 新增 `loaded_hint_dirs: HashSet<PathBuf>` 与
  `with_existing_hint_dirs(dirs)` 构造器。
- `load_new_hints` 从「每个被触碰目录一个块、块内含全部祖先 hint 文件」改为
  「沿祖先链（靠近 working_dir 在前）逐目录发射、每个目录的 hint 文件只发射一次」。
  块的 key 从 `subdir_hints:<被触碰目录>` 改为 `subdir_hints:<hint 文件所在目录>`。
- `load_hints_from_directory` 不再遍历祖先链，只读本目录自身的 hint 文件。
- ops 层（ops_subdirectory_hints.rs）把 session 已有的 `subdir_hints:*` extras key
  解析成目录集合传入 tracker，实现跨请求去重。

效果：N 个子目录共享同一份祖先 hint 时只注入一份；兄弟目录共享祖先 hint 不再
重复发射。会话中只有「出现全新 hint 目录」才会改写系统提示词（其余情况前缀缓存
保持稳定）。

注意：已存在的旧会话 extras 里可能存有旧 key（`subdir_hints:<被触碰目录>`），
首次升级后新增块（key 为 hint 目录）会与旧块短暂共存一次；新块 key 稳定，
不会继续累积。

### 记忆预算单位修正 + 截断丢弃 bug（prompt_manager.rs）

- `memory_block` 预算判断从 `output.len()`（字节）改为 `chars().count()`；
  `PROJECT_MEMORY_CHAR_BUDGET`（4000）语义恢复为字符，中文记忆容量从 ~1.3k 字
  恢复到 4k 字。
- 修复截断路径：预算超限时原实现直接丢弃当前分类已装下的全部条目
  （`section` 未写回 `output`），现在先把 `section` 落盘再追加
  `… more memories are available via memory_search` 标记。

### snapshot 刷新

- `crates/goose/src/agents/snapshots/goose__agents__prompt_manager__tests__{basic,one_extension,typical_setup}.snap`
  三个快照仍停留在上游英文 goose 提示词，与 Crane 中文品牌模板（补丁 0001/0002）
  漂移，属历史欠账；本次一并用 `INSTA_FORCE_UPDATE=1` 更新为当前输出。

## 重放

源码已随仓库跟踪，保留上述文件的改动即可。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test -p goose --lib hints::          # 45 passed（含 4 个新增去重用例）
cargo test -p goose --lib prompt_manager   # 18 passed（含 CJK 预算用例）
# 引擎构建门禁
pnpm --dir apps/desktop run engine:build
```

## 实测收益（本仓库 working dir）

| 指标 | 修改前 | 修改后 |
|---|---|---|
| 子目录 hints 块数 | 9 | 1 |
| 子目录 hints tokens | 8,977 | ~2,729 |
| 系统提示词总 tokens | 14,481 | ~8,200（估算） |

## 追加：尾随消息改造后的两个集成修复（2026-12-02）

subdir hints 从系统提示词 extras 改为「尾随 agent-only user 消息 +
conversation 回读去重」后，发现并修复两个缺陷：

### 压缩后 hints 永久丢失（选方案 b：归档后重发）

- 现象：hint 事件消息作为 conversation effect 持久化，但压缩判定
  `is_archived`（oi-kit-agent/compaction/mod.rs）只豁免 `turn_context`；
  压缩后 hint 消息 `agent_visible=false`，模型看不到，而
  `emitted_hint_dirs` 不看可见性 → 目录被记为「已发射」永不重发。
- **方案选择**：任务倾向 a（`is_archived` 豁免 `is_subdir_hints()`），但读码发现
  主路径 `compacted_conversation`（compaction/layout.rs）通过
  `ReplaceConversation` 把**所有**消息（含 turn_context）置为 agent 不可见，
  而不是仅靠 `is_archived` 过滤的 SetMessageVisibility 效果；豁免
  `is_archived` 只能覆盖 abandon/standalone 兜底路径，覆盖不了主路径。
  改 oi-kit 压缩主路径属大改，故选 **b**：`emitted_hint_dirs` 加
  `.filter(|m| m.is_agent_visible())`，归档后的目录自动重新发射，
  最小 diff 且与 0014「hints 全会话生效」意图一致（丢失即重发，幂等）。
- 改动：`ops_subdirectory_hints.rs::emitted_hint_dirs` 增加
  `message.is_agent_visible()` 过滤。

### 已发射目录从消息 metadata 读取（防伪造）

- 现象：`emitted_hint_dirs` 原按行匹配 `### Subdirectory Hints (<dir>)` 从
  消息正文反解目录集合；hint 文件内容里出现同格式标题行即可抑制该目录
  真实 hints 注入（提示注入面）。
- 修复：`subdir_hints_event` 构造消息时把覆盖目录写入既有 operation note
  通道（`MessageMetadata::set_operation_note`，key
  `subdirectory_hints`/`dirs`），复用 `MessageMetadata.operations`——与
  compaction 等操作现用的 metadata 机制一致，conversation effect 持久化时
  metadata 随消息整体下沉（Message 序列化含 metadata 字段）。
  `emitted_hint_dirs` 优先读 metadata note，正文解析仅作存量会话（无
  note）的 legacy 回退。
- 回归：存量会话消息无 note → 走正文回退路径，行为与旧版一致；且存量消息
  若已被压缩归档，`agent_visible` 过滤使其目录重发，与修复 1 语义一致。

### 验证（2026-12-02）

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo check -p goose --all-targets        # 通过
cargo test -p goose --lib hints::         # 53 passed
cargo test -p goose --lib ops_subdirectory_hints  # 7 passed（含 4 个新增用例）
```

新增用例：`hints_event_records_dirs_in_metadata`（note 写入与回读）、
`metadata_dirs_win_over_spoofed_body_headings`（伪造标题行不生效）、
`archived_hint_messages_re_emit_their_dirs`（归档重发）、
`emitted_hint_dirs_read_back_from_history` 改标注为 legacy 回退路径。

### 安全加固：首发射注入扫描（2026-12-02 追加）

- `subdir_hints_event` 发射前对每个目录的 hint 块文本复用
  `security::patterns::PatternMatcher::scan_for_patterns`；命中 Critical/High
  风险模式的整块丢弃，不进入 agent-visible 消息（scanner.rs:382-386 的
  `is_subdir_hints` 豁免因此有了前置防线）。
- 丢弃可观测：每个被丢弃的目录在消息 `metadata.operation_logs` 记一条
  `subdirectory_hints: dropped hints for <dir>: security pattern ... (risk ...)`
  告警，并输出 `tracing::warn`（`security.event_type = "subdir_hints_scan"`）。
- 被丢弃的目录不计入 metadata 覆盖集合 → hint 文件后续去掉恶意内容后该目录
  会重新发射（非永久抑制）。
- 全部块被丢弃时不产生消息（`subdir_hints_event` 返回 None）。
- 新增用例：`hints_event_drops_blocks_matching_security_patterns`（注入块丢弃、
  干净块保留、告警落日志、目录不计覆盖）、`hints_event_all_blocked_yields_no_message`。
- 验证：`cargo test -p goose --lib subdir` 15 passed、`hints::` 55 passed、
  `security::` 50 passed；`cargo check -p goose --all-targets` 通过。
