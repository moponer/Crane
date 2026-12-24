# 0018 — 旧图落库清理

- 日期：2026-12-24
- 目标：
  - `crates/goose/src/agents/reply_parts.rs`
  - `crates/goose/src/session/session_manager.rs`
  - `crates/goose/src/agents/state_machine/session.rs`
- 原因：长会话内存占用到 GB 级。图片此前只在「发请求」时被裁剪，会话数据库里
  原样保留 base64 截图；`get_conversation` 是全量 `SELECT ... WHERE session_id=?`
  （无 LIMIT），每次打开/每轮都把整段会话反序列化成 `Vec<Message>`。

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

## 兼容性

- 数据库 schema 不变，只改 `messages.content_json` 的内容。
- 占位文本与请求侧一致，模型看到的历史与之前相同（旧轮次的工具截图此前
  也已经不发给模型，只是还占着库和内存）。
- 可用 `GOOSE_IMAGE_TURNS` 调整粘贴图保留轮数（默认 1）。

## 验证

- `cargo test -p goose --lib prune_stored_images`：3 条带图消息、
  `GOOSE_IMAGE_TURNS=1` → 只保留最后一条、返回 2；再跑一次返回 0。
- `cargo test -p goose --lib cap_request_images`：4 条全过，其中新增
  `cap_request_images_drops_tool_screenshots_from_older_turns`
  覆盖「历史轮工具截图被换、当前轮保留、工具文本保留」。
- `cargo check -p goose --all-targets` 通过。
- `cargo check -p goose-cli --no-default-features --features "…"`（真实构建特性集）通过。
- `pnpm --dir apps/desktop run engine:build -- --update-lock` →
  146,995,712 字节，sha256
  `a4fd1e3bdc4dc31978100d43b519be18494710b4adff1092cb2d3c23d4a73ac4`，
  `engine:check` 一致。

## 量化（本地库，按新规则重放）

可释放 **33.5 MB**：工具截图 32.3 MB + 粘贴图 1.2 MB。最大单会话
`20261212_3` 释放 24.0 MB（其中工具截图 23.9 MB）。

## 实测：同一会话加载前后的峰值 RSS

本机真实库，取最大会话 `20261212_3`（675 条消息、25.26 MB），复制两份内容一致的
副本：一份保留原图，一份按新规则清理。同一个探测程序分别加载，每 20 ms 采样一次
进程 RSS。

| | 反序列化后 JSON | 峰值 RSS | 加载耗时 |
|---|---:|---:|---:|
| 保留原图 | 25.8 MB | 46.8 MB | 389 ms |
| 清理后 | 1.8 MB | 18.2 MB | 140 ms |
| 变化 | -93% | **-28.6 MB（-61%）** | -64% |

注意：探测程序只做「从 SQLite 读出会话并反序列化」，不含 tokenizer 词表、
provider、扩展连接与 state machine 副本。所以它证明的是**会话图片字节确实随
会话进内存，清掉后这部分降 61%**，不等于整套进程从 2.4 GB 降到 0.9 GB。

## 端到端：真实库跑真实的 prune_stored_images

上面的 RSS 对比用的是按规则重写的 Python 版本。为确认「跑的是这次改的 Rust
代码，而不是我照规则另写的脚本」，又用 example 直接调用真实
`SessionManager::prune_stored_images`，跑了一份真实库副本（同一会话
`20261212_3`，675 条、25.26 MB）：

| | 粘贴图 | 工具截图 | 反序列化后 JSON |
|---|---:|---:|---:|
| 清理前 | 2 | 20 | 25.8 MB |
| 清理后 | 1 | 0 | 1.8 MB |

`pruned rows = 12`，释放 24.0 MB（93%）。消息条数不变（675 → 675），
最新一条粘贴图保留，第二次调用返回 0（幂等）。

## 追查：2.4 GB 从哪来（结论：不是会话数据）

排查动因：此前观察到 `crane-engine.exe` 常驻约 2.4 GB，怀疑与会话加载有关。
用 example 程序（只链接 lib，不走 CLI）在本机真实库上分阶段采样 RSS，每 20 ms 一次：

| 场景 | 峰值 RSS | 归零后 |
|---|---:|---:|
| 进程启动（未初始化） | 50.8 MB | — |
| 初始化 tokenizer | 193.4 MB | — |
| 加载最大单会话（25.8 MB JSON） | 118.6 MB | — |
| 该会话走完请求管道（projected/fixed/merged/body） | 140.5 MB | 43.1 MB |
| 4 个最大会话同时常驻（48.9 MB JSON） | 133.2 MB | 58.2 MB |
| **全部 108 个会话同时常驻（79.0 MB JSON）** | **193.4 MB** | 62.8 MB |

读法：

1. **tokenizer 一次性 ~82 MB**，且常驻（`OnceCell`）。它比会话数据本身更重。
2. 请求管道把 25.8 MB 的会话放大到 140.5 MB 峰值（约 5.5 倍，含
   `agent_visible_messages` / `fix_conversation` / `merge` / 请求体序列化各一份）。
3. 即使把**全部 108 个会话**同时装进内存，也只有 193.4 MB，比 tokenizer 之后只多
   ~60 MB：会话数据根本撑不到 GB 级。
4. 每个阶段 drop 之后 RSS 都回到 43~63 MB，说明在这个规模下 Windows 系统堆
   **是会归还的**，不存在「碎片永久累积」。

因此 2.4 GB 的归属不在会话内容，也不在分配器。时间线指向已修掉的那个缺陷：
`DEFAULT_MAX_SESSIONS` 在 1.61.24 / 1.61.25 是 **100**，1.61.26（`ff22c55`）才降到 4。
常驻会话会保住它的 provider 与 tool session（扩展客户端、MCP 连接），
100 个常驻就是上百份扩展状态，那才是 GB 级的部分。

旁证：安装版（1.61.26，cap 已为 4）连续运行 4.5 小时后，`crane-engine.exe`
工作集 91.2 MB、**峰值工作集 155.3 MB**。会话数据实测上限 193.4 MB 也和这个量级
对得上，与 2.4 GB 相差一个数量级。

未在本轮复核：2.4 GB 那次的具体构建、当时开了多少会话、是否跑着 computer-use /
其他扩展子进程。要做严格复现，需要在 cap=100 的旧构建上重放同一操作序列。

## 已否决：mimalloc 全局分配器

试过给 `goose-cli` 加 `mimalloc = "3.7.3"` 与
`#[global_allocator] static GLOBAL: mimalloc::MiMalloc`，理由是 mimalloc v3
默认 purge 会把空页 decommit 回 OS。**实测反而更差，已全部还原。**

同一份探测程序、两个只差分配器的 release 构建，分配后释放，再采样 RSS：

| 负载 | 系统堆 peak → 释放后 | mimalloc peak → 释放后 |
|---|---:|---:|
| 200 × 3 MB 大块 | 635.6 → 3.2 MB | 637.6 → 4.4 MB |
| 400 万 × 96~159 B 小块 | 673.1 → 5.5 MB | 659.2 → **66.1 MB** |

Windows 上大块走 `VirtualAlloc`，`VirtualFree` 本来就立即归还；小块负载下
mimalloc 反而留下 66 MB。结论：这个分配器在 Windows 上对「峰值后归还」没有
收益，不采用。

## 未做

- `get_conversation` 仍是全量读取。会话本身（文本 + 未清理的图）还是会整段
  进内存，只是图片部分被削掉了。真正的按需加载需要给会话存储加分页接口。
