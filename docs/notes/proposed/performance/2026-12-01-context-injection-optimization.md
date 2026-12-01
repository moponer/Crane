# 上下文注入优化计划（2026-12-01）

> 依据：`docs/notes/audit/2026-12-01-context-injection-audit.md`（实测数据见该文）。
> 目标：降低初始上下文占用、提高前缀缓存命中率。
> 所有引擎侧改动遵循仓库门禁：`cargo check --workspace --all-targets` +
> `pnpm --dir apps/desktop run engine:build`，补丁记录进 `patches/goose/NNNN-*.md`。
>
> **实施进展（2026-12-01 晚）**：#1 已完成探测（结论：网关与上游缓存均正常，见下）；
> #2、#4 已实施（补丁 0014），测试与生产 feature 集 check 已过。

## 优先级与预期收益总览

| # | 改动 | 类型 | 工作量 | 预期收益 |
|---|---|---|---|---|
| 1 | 网关侧确认 workbuddy 缓存 | 调查（无代码） | 小 | 潜在最大：整体命中率 15% → 90%+ |
| 2 | 子目录 hints 去重 | 引擎，小 | ~0.5 天 | 本仓库每请求省 ~6-9k tokens（系统提示词 -62%） |
| 3 | 子目录 hints 移到消息尾部 | 引擎，中 | ~1-2 天 | 消除「新目录→全量缓存失效」 |
| 4 | 记忆预算 bytes→chars | 引擎，极小 | ~1 小时 | 中文记忆容量 1.3k 字 → 4k 字 |
| 5 | hints 总量预算 | 引擎，小 | ~0.5 天 | 防 hint 文件膨胀失控 |
| 6 | 系统提示词记忆化 | 引擎，中 | ~1 天 | 省每请求磁盘 IO；为 #3 兜底 |
| 7 | 子目录 hints 相对路径 | 引擎，小 | ~0.5 天 | 省 token + 跨机器缓存可共享 |
| 8 | `extensions` 键拆分 | 引擎，小 | ~0.5 天 | 消除 deferral 文案覆盖隐患 |

## 1. 网关侧确认 workbuddy 路由缓存（先做，零代码）✅ 已完成

- 事实：deepseek-v4.1-flash（876 请求）与 hy4flash-free（614 请求）cache_read 全为 0；
  glm5.3-flash 同期 95%+，说明引擎侧前缀稳定设计有效，瓶颈在上游。
- **探测结果（2026-12-01 23:30，已完成）**：
  1. magpie 网关正常透传 `usage.prompt_tokens_details.cached_tokens`；
  2. workbuddy/deepseek-v4.1-flash：2.9k tokens 相同前缀，第 2 次请求
     `cached_tokens=2560`；18.6k tokens 流式请求同样命中
     （`prompt_cache_hit_tokens=18432`，计费 credit 0.64 → 0.02，32 倍价差）；
  3. workbuddy/hy4flash-free：12 秒间隔后第 2 次请求 `cached_tokens=2752`；
  4. 引擎解析链路（`oi-kit-provider-types/src/formats/openai.rs:979`）经
     glm 95%+ 命中与上述探测双向验证，无问题。
- **结论**：上游缓存与网关透传今天均正常，引擎无需改动；历史 0%
  （11-28 → 12-01 11:00）应为上游/路由当时的状态，现已不复现。
  后续正常使用会话，观察 usage_ledger 中 workbuddy 路由是否开始记录命中即可。
  若长期仍为 0，再排查 magpie 对引擎请求体的改写（小探测与引擎真实请求的
  body 差异）。

## 2. 子目录 hints 去重（P0，消除 9 遍重复注入）✅ 已实施（补丁 0014）

- 现状：`load_hints.rs:117-170` 对每个被触碰目录沿祖先链收集 hint 文件，
  同一份祖先 hint（如 `apps/desktop/.goosehints`）在每个块里各注入一次；实测 9 遍、8,977 tokens。
- **实施**：`SubdirectoryHintTracker` 增加 `loaded_hint_dirs` 去重集合并新增
  `with_existing_hint_dirs`；块 key 改为 hint 文件所在目录，跨请求经 session
  extras key 去重；新增 3 个单测。块结构变化见补丁 0014。
- 预期：本仓库系统提示词 14,481 → ~8,200 tokens（估算）。

## 3. 子目录 hints 移到消息尾部（P1，缓存正确性）✅ 已实施（补丁 0015）

- 现状：子目录 hints 在 system prompt extras 里（`ops_subdirectory_hints.rs:20-40`），
  每新增一段，其后所有内容（含全部历史）缓存失效。
- **实施**：`MessageMetadata` 新增 `subdir_hints` 标记；`inference_preparation.rs`
  把 `subdir_hints:*` parts 从 system prompt 拆出，渲染为尾部 agent-only user 消息
  （排在 turn-context 之前）；去重来源改为会话历史中的 hint 消息；8 处
  turn-context 排除站点同步覆盖；Xray 新增 SubdirHints 消息分类
  （归入 AdditionalInstructions，前端无需改动）。
- 效果：**发现新 hint 目录从机制上不再改写 system prompt**，前缀缓存只在
  hints 文件本身被编辑时（R3，每请求重读所致）才失效。
- 已知等价行为：compaction 后 hint 消息随历史一起被摘要（旧设计同样如此），
  再次触碰目录时重新发射。
- 测试：`prompt_skill_lifecycle` 断言更新为「hint 出现在请求 input、不出现在
  system prompt」；新增 6 个单元测试；全量 lib 对照基线无新增失败。

## 4. 记忆预算单位修正（P2，一小时）✅ 已实施（补丁 0014）

- `prompt_manager.rs` 预算判断改为 `chars().count()`；同时修复了探测中暴露的
  预存 bug：预算超限时当前分类已放行的条目被整体丢弃，现在先落盘再加
  `memory_search` 标记。新增 CJK 预算单测。
- 副产物：三个 prompt_manager snapshot（basic/one_extension/typical_setup）
  仍停留在上游英文 goose 提示词，与 Crane 中文模板漂移，本次一并刷新。

## 5. hints 总量预算（P2）

- `load_hint_files`（`load_hints.rs:234-313`）加全局预算（建议 32KB），超出截断并追加
  `… hints truncated` 标记；`import_files.rs` 的单文件 1MB 预算保持不变。

## 6. 系统提示词记忆化（P2）

- `inference_preparation.rs:61` 每请求 `PromptManager::new()` 全量重建 + 磁盘扫描。
- 改法：以 `(session_id, working_dir, hints 相关文件 mtime 集合, memory 目录 mtime,
  扩展集合签名, subdir 集合)` 为键缓存渲染结果；命中直接复用同一份字符串
  （字节级相同也保证了缓存前缀一致）。
- 注意 mtime 粒度问题：编辑发生在同一秒内可能漏检，可用 mtime+size。

## 7. 子目录 hints 标题相对路径（P3）

- `load_hints.rs:164-168` 输出 `\\?\F:\...`（Windows canonicalize 产物）。
- 改为相对 working_dir 的路径（展示层做，注入内容保持原值）；同时检查
  `tool_snapshot.rs:489` / `lease.rs:469` 的 `{{WORKING_DIR}}` 是否同样泄漏 verbatim 前缀。

## 8. `extensions` 键拆分（P3）

- 平台与 MCP 共用 key `"extensions"`（`ops_platform_extensions.rs:64`、`ops_toolcalling.rs:267`），
  IndexMap 后者覆盖前者；实测仅头部文案覆盖（deferral 变体），无内容丢失，但应拆成
  `extensions:platform` / `extensions:mcp` 消除隐患，并补一条「两段同时出现」的测试。

## 不做 / 暂缓

- turn-context 尾部追加、工具与扩展排序、记忆条目排序：现有设计已缓存友好，不动。
- R7（`current_date_time` UTC/小时粒度）：现行模板未使用，等有 override 需求再统一。
- 跨会话缓存共享（`prompt_cache_key` 绑 session_id）：设计如此，收益场景有限，暂缓。

## 验收口径

- 复跑审计脚本：系统提示词 ≤ 6,500 tokens（hermix-next，全量扩展）；
- 子目录 hints 段去重后，同会话内 system prompt 哈希仅在「真实内容变化」时改变；
- 新会话首请求 input ≤ 10k（hermix-next）；
- glm 会话命中率保持 ≥95%；workbuddy 路由命中率取决于 #1 的结论。
