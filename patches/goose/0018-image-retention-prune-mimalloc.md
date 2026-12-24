# 0018 — 旧图落库清理与 mimalloc 分配器

- 日期：2026-12-24
- 目标：
  - `crates/goose/src/agents/reply_parts.rs`
  - `crates/goose/src/session/session_manager.rs`
  - `crates/goose/src/agents/state_machine/session.rs`
  - `crates/goose-cli/Cargo.toml`、`crates/goose-cli/src/main.rs`
- 原因：长会话内存占用到 GB 级。两个具体来源：
  1. 图片此前只在「发请求」时被裁剪，会话数据库里原样保留 base64 截图。
     `get_conversation` 是全量 `SELECT ... WHERE session_id=?`（无 LIMIT），
     每次打开/每轮都把整段会话反序列化成 `Vec<Message>`。
  2. Windows 系统堆在峰值过后不把页归还给系统，任务管理器长期显示峰值。

## 实测：真正的字节在哪

改之前先量了本机 `sessions.db`（106 行序列化出图片）：

| 来源 | 块数 | base64 字节 |
|---|---:|---:|
| 用户粘贴的顶层 `image` 块 | 43 | 1.6 MB |
| `toolResponse.toolResult.value.content[]` 里的截图 | 82 | 32.4 MB |

即 **95% 的图片字节来自工具返回**（computer-use 每次 `get_app_state` 都回一张
截图），而它完全不经过原来只处理顶层块的 `cap_request_images`。
只清理粘贴图只能释放 1.2 MB，等于没做。

## 改动

### 1. 图片保留规则抽成两档

`reply_parts.rs`：

- `keep_from_index()` / `image_retention_turns()`：粘贴图的窗口，保留最近
  `GOOSE_IMAGE_TURNS`（默认 1）个带图用户提示。
- `current_turn_start()`：最新一条「非工具返回」的 user 消息。此前的一切
  都属于历史轮次。
- `drop_tool_result_images()`：把工具返回里嵌套的 `ContentBlock::Image` 换成
  文本占位。
- `omitted_image_placeholder()` / `omitted_tool_image_block()`：两种位置使用
  同一段占位文本。

`cap_request_images` 现在同时做两件事：历史轮次的工具截图全部换占位，
粘贴图按窗口保留。

### 2. 每轮结束落库清理

`session_manager.rs` 的 `SessionStorage::prune_stored_images`：

- 先用 `content_json LIKE '%"type":"image"%'` 预过滤，只读可能含图的行，
  不把整个大会话反序列化；
- 用一条子查询取当前轮起点 `(created_timestamp, id)`；
- 历史轮次的工具截图换占位，粘贴图按窗口保留；
- 只写回内容真正变化的行（`dirty` 标记），单事务提交，返回改写行数。

`state_machine/session.rs` 在 `machine.finalize(...)` 之后调用一次，
失败只记 `warn`，不影响本轮结果。当前轮的工具截图保留，
所以重试时模型看到的仍是这一轮真实看到的内容。

### 3. mimalloc 全局分配器

`goose-cli` 增加 `mimalloc = "3.7.3"`，`main.rs` 声明
`#[global_allocator] static GLOBAL: mimalloc::MiMalloc`。

mimalloc v3 默认在页空出后 purge（decommit）回 OS，峰值过后 RSS 会真的下降，
而不只是虚拟地址保留。

## 兼容性

- 数据库 schema 不变，只改 `messages.content_json` 的内容。
- 占位文本与请求侧一致，模型看到的历史与之前相同（旧轮次的工具截图此前
  也已经不发给模型，只是还占着库和内存）。
- 可用 `GOOSE_IMAGE_TURNS` 调整粘贴图保留轮数（默认 1）。
- 分配器只影响二进制，不影响 crate 的 public API。

## 验证

- `cargo test -p goose --lib prune_stored_images`：3 条带图消息、
  `GOOSE_IMAGE_TURNS=1` → 只保留最后一条、返回 2；再跑一次返回 0。
- `cargo test -p goose --lib cap_request_images`：4 条全过，其中新增
  `cap_request_images_drops_tool_screenshots_from_older_turns`
  覆盖「历史轮工具截图被换、当前轮保留、工具文本保留」。
- `cargo check -p goose --all-targets` 通过。
- `cargo check -p goose-cli --no-default-features --features "…"`（真实构建特性集）通过。
- `pnpm --dir apps/desktop run engine:build -- --update-lock` →
  147,634,176 字节，sha256
  `d2ca6716f11565a11723d1cdcea2151de048471c46fe1b397769b58b01c65761`，
  `engine:check` 一致。

## 量化（改前数据，本地库）

按新规则重放一遍，可释放 **33.5 MB**：工具截图 32.3 MB + 粘贴图 1.2 MB。
最大单会话 `20261212_3` 释放 24.0 MB（其中工具截图 23.9 MB）。

## 未做

- `get_conversation` 仍是全量读取。会话本身（文本 + 未清理的图）还是会整段
  进内存，只是图片部分被削掉了。真正的按需加载需要给会话存储加分页接口。
- 尚未在真实长会话里量 RSS 前后对比；下一轮用同一会话复测。
