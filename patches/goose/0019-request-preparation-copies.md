# 0019 — 请求准备阶段去掉两次整份历史拷贝

- 日期：2026-12-24
- 目标：
  - `crates/goose/src/agents/reply_parts.rs`
  - `crates/oi-kit-provider-types/src/conversation.rs`
- 原因：一个会话连续工作多天时历史只增不减，而每轮请求在把历史交给 provider 之前
  会把它整体复制多份。实测单会话请求准备阶段的峰值是会话 JSON 的约 5.5 倍
  （25.8 MB → 140.5 MB），这个倍数不随会话变小，于是会话越长、峰值越高。

## 改动

### 1. `stream_response_from_provider` 直接投影，不再建临时会话

原写法：

```rust
let projected_messages =
    Conversation::new_unvalidated(messages.iter().cloned()).agent_visible_messages();
```

`messages.iter().cloned()` 先把整段历史（含 base64 图片）复制进一个临时
`Conversation`，`agent_visible_messages()` 再把可见消息复制一遍，临时对象随后丢弃。
现在直接按 `agent_visible` + `agent_visible_content()` 过滤构造，少一份整份拷贝。

### 2. `fix_conversation` 取所有权，不再逐条 clone

原写法拿 `&Conversation`，然后对每条消息 `msg.clone()` 分到 shadow map 的两侧。
调用方本来就把这个 `Conversation` 交给它之后不再使用，所以改成
`conversation.into_iter()` 直接移动。语义不变（仍按 `agent_visible` 分侧、
只修可见的一侧、按 shadow map 还原原始顺序）。

### 3. merge 阶段不再 clone 一遍

`merge_consecutive_messages_for_request` 本来就取所有权，原调用却传
`filtered_messages.messages().clone()`。改为 `filtered_messages.into_iter().collect()`。

## 量化

同一份真实库副本（`20261212_3`，675 条、25.8 MB），同一个探测程序、只切换新旧写法，
每 20 ms 采样 RSS：

| 写法 | 准备阶段峰值 RSS |
|---|---:|
| 旧（含两处整份 clone） | 90.8 MB |
| 新（移动而非 clone） | 89.9 MB |

**差值只有约 1 MB，因为分配器立刻复用了刚释放的页，RSS 峰值抓不到这块瞬态。**
所以这次改动的收益不是「峰值立即下降」，而是：

- 每轮少分配/释放两份与历史等大的内存块，分配器压力与碎片倾向下降；
- 省下的量与会话大小线性相关。本机测试会话在 0018 清掉图片后只剩 1.8 MB 文本，
  拷贝成本已经被图片清理吃掉；历史更大的会话仍会完整复制，这是本次改动的规模化收益。

不把这次改动说成「解决了 2.4 GB」：2.4 GB 出现在另一台机器、同一会话连续工作多天，
本轮未在该机器上复核。

## 兼容性

- 无行为变化：三处都只是所有权/分配方式调整，输出消息序列与之前逐条一致。
- `fix_conversation` 仍是 `pub`，签名不变（一直取 `Conversation` 所有权）。

## 验证

- `cargo test -p oi-kit-provider-types --lib conversation::` → 92 passed。
- `cargo test -p oi-kit-provider-types --test prefix_invariance` → 8 passed
  （前缀缓存兼容性未受影响）。
- `cargo test -p goose --lib cap_request_images` → 4 passed。
- `cargo test -p goose --lib prune_stored_images` → 1 passed。
- `cargo check -p goose --lib` 通过。
- `pnpm --dir apps/desktop run engine:build -- --update-lock` → 147,279,360 字节，
  sha256 `2155d7fc4c49d4ec163997c0b2cf6229448a2d28c12f17d89d8f8ebd84709fa9`，
  `engine:check` 一致。
- `oi-kit-provider-types` 的 `images::tests::test_detect_image_path*` 有 5 条失败，
  已在未应用本次改动的基线上复现（`5 passed; 5 failed`），属本机 Windows 短路径
  （`ADMINI~1`）环境问题，与本次改动无关。
