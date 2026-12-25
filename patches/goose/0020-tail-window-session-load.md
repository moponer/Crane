# 0020 — 会话加载只取回放窗口

- 日期：2026-12-25
- 目标：
  - `crates/goose/src/session/session_manager.rs`
  - `crates/goose/src/acp/server.rs`
  - `crates/goose/src/acp/server/load_session.rs`
  - `crates/goose/src/acp/server/fork_session.rs`
- 原因：`handle_load_session` 先 `get_session(id, true)` 把**整段历史**读进内存，
  但只向客户端回放尾部窗口（`replayTail`），随后又用 `get_session(id, false)`
  把这段历史丢掉。存下的消息可能带 base64 图片，所以打开一个长会话等于
  「全量反序列化 → 只回放 200 条 → 丢掉」。

## 改动

### 1. 存储层支持尾部读取

`session_manager.rs`：

- `get_conversation_tail(id, visible_tail)`：按**用户可见消息数**定位窗口起点，
  再取从该行起往后的所有行。窗口按可见消息计数，与 `replayTail` 同口径——
  按数据库行计数会让首屏不可预测地变少（一条 prompt 后面常跟十几条工具返回）。
- `get_session_tail(id, tail)`：只加载尾部窗口，`message_count` 仍是真实总数。
- 抽出 `get_session_record` / `message_totals` / `conversation_from_rows`，
  `get_session` 复用它们，行为不变。

### 2. 加载路径按需选择

`server.rs` 新增 `SessionMessages { All, Tail(n) }`，`prepare_session_for_activation`
的 `include_messages_on_reload: bool` 参数改为它。会话需要更新时按同一策略重载，
不会因为重载退回全量。

`load_session.rs`：

- 有 `replayTail` → `Tail(tail + REPLAY_BOUNDARY_BUFFER)`，多取 200 条让
  `replay_start_index` 仍能找到轮次边界，不拆散 tool request/response 对。
- 没有 `replayTail` → `All`，保持原来的全量语义。

`fork_session.rs`：调用点显式传 `SessionMessages::All`（fork 要复制整段会话）。

### 3. `replaySkipped` 保持真实

尾部加载时，窗口之前的消息从未被读取，只能用 `session.message_count - messages.len()`
报告被跳过的数量；全量加载时不做这个减法——那时的差值只是回放阶段丢弃的空消息，
不是被跳过的历史。

## 兼容性

- `replayTail` 的含义不变（用户可见消息数），客户端「加载更早的消息」把窗口翻倍的
  逻辑不受影响。
- `message_count` 始终是真实总数，所以 `hasEarlierMessages` 判定不变。
- 回放内容与之前一致：同一批消息、同一顺序、同一 tool call 配对。
- agent 正式跑一轮仍走 `get_session(id, true)` 全量加载，由上下文压缩控制规模。

## 验证

- `cargo check -p goose --lib` 通过，无警告。
- 未跑 `cargo test -p goose --lib`：debug 测试二进制带完整 debuginfo，链接期需要
  数 GB 内存，会把这台 15.9 GB 的机器打到整机 OOM（DSH 渲染进程就是被它挤掉的）。
