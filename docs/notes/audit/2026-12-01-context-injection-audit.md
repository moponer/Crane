# 上下文注入审计（2026-12-01）

> 范围：Crane 引擎侧上下文注入链路（`engine/goose`）+ 本机真实使用数据。
> 方式：静态阅读代码；对本机 `sessions.db`（usage_ledger，1,946 条请求记录）与
> `llm_request.*.jsonl`（最近 10 次请求的完整载荷）做 token 统计。
> token 计数用与引擎一致的 o200k_base tokenizer + goose 的计数公式
> （`token_counter.rs`：TOKENS_PER_MESSAGE=4、REPLY_PRIMER=3、工具按 name:desc/prop 估算）。
> 局限：llm_request 日志只保留最近 10 次请求（`LOGS_TO_KEEP=10`），无法回放全会话首请求；
> 首请求 token 数取自 usage_ledger 中 provider 报告的 input_tokens。

## 1. 结论摘要

| 问题 | 结论 |
|---|---|
| 初始上下文 token | 新会话首请求 **8.3k–18.6k**（hermix-next 全量扩展 ≈ 18.6k；subagent 会话 ≈ 6.5k） |
| 系统提示词构成（最近请求实测） | **14,481 tokens**：Skills 4,153 + Extensions 8,180 + Project Hints(AGENTS.md) ≈1,570 + 基础模板 ≈590 |
| 最大浪费 | 子目录 hints 把同一份 `apps/desktop/.goosehints` 注入了 **9 遍**（8,977 tokens，占系统提示词 62%），其中 8 遍是逐字重复 |
| 工具定义 | 25 个工具 ≈ **3,168 tokens**，排序稳定（`sort_by(name)`），缓存友好 |
| 缓存命中率（全量） | **15.0%**（34.8M / 231.5M input tokens）——**全部来自 glm5.3-flash**（多请求会话 95.7%–98.5%） |
| 缓存命中率（按模型） | glm5.3-flash ≈97%；deepseek-v4.1-flash 与 hy4flash-free **0%**（上游不报或不缓存） |

## 2. 初始 token 数量（实测）

### 2.1 新会话首请求（usage_ledger，provider 报告值）

| 会话 | 模型 | 首请求 input | 备注 |
|---|---|---|---|
| 20261129_10 | glm5.3-flash | 18,617 | hermix-next 全量扩展，smart_approve |
| 20261130_1 | deepseek-v4.1-flash | 12,884 | 同目录 |
| 20261130_9 | hy4flash-free | 12,588 | 同目录 |
| 20261129_7 | glm5.3-flash | 8,345 | 调研类会话 |
| 20261130_10/11/12 | hy4flash-free | 6,472–6,513 | subagent（系统提示词 override） |

### 2.2 上下文构成（最近一次请求 `llm_request.0.jsonl`，o200k 计数）

| 组成 | tokens | 说明 |
|---|---|---|
| system prompt | 14,481 | 见下表分解 |
| tools（25 个） | 3,168 | developer + 平台 + MCP |
| messages（550 条） | 157,979 | 对话主体 |
| **合计** | **175,635** | 与 provider 报告 216k 同量级（provider 用自家 tokenizer） |

系统提示词 14,481 tokens 分解：

| 段 | tokens | 来源 |
|---|---|---|
| 基础模板（品牌 + Turn Context 说明 + Response Guidelines） | ≈590 | `prompts/system.md`（Crane 中文版） |
| # Skills | 4,153 | `~/.agents/skills` + `<wd>/.crane/skills` 清单 |
| # Extensions | 8,180 | 平台扩展（developer/todo/summon/tom/analyze/apps/…）+ MCP（computercontroller/memory） |
| └ 其中子目录 hints × 9 | 8,977* | *含在 Extensions 内；见 §4 |
| # Additional Instructions → Project Hints | ≈1,570 | git root → cwd 逐级 hints（AGENTS.md 等） |

## 3. 缓存命中率（usage_ledger 全量 1,946 请求）

### 3.1 按 (会话, 模型) 分组

| 会话 | 模型 | 请求数 | input tokens | cache read | 命中率 |
|---|---|---|---|---|---|
| 20261129_7 | glm5.3-flash | 199 | 15,259,576 | 15,024,960 | 98.5% |
| 20261130_1（glm 段） | glm5.3-flash | 155 | 15,716,905 | 15,092,736 | 96.0% |
| 20261129_10（glm 段） | glm5.3-flash | 81 | 4,655,336 | 4,454,272 | 95.7% |
| 20261129_11 | glm5.3-flash | 9 | 181,318 | 176,640 | 97.4% |
| 20261130_6 | glm5.3-flash | 6 | 90,597 | 74,048 | 81.7% |
| 20261130_9 | hy4flash-free | 602 | 86,490,392 | 0 | 0% |
| 20261130_9（ds 段） | deepseek-v4.1-flash | 292 | 35,884,112 | 0 | 0% |
| 20261130_1（ds 段） | deepseek-v4.1-flash | 466 | 56,472,151 | 0 | 0% |
| 20261129_10（ds 段） | deepseek-v4.1-flash | 118 | 16,218,737 | 0 | 0% |
| **合计** | | **1,946** | **231,515,290** | **34,833,536** | **15.0%** |

### 3.2 关键观察

> **附记（2026-12-01 23:30 复测）**：直接探测 magpie 网关发现两条 workbuddy
> 路由当下均正常缓存并回传 `prompt_tokens_details.cached_tokens`
> （deepseek 18.6k 流式前缀命中 18,432 tokens，计费 0.64→0.02 credit；
> hy4flash 12 秒间隔后命中 2,752 tokens），网关透传与引擎解析链路
> （`oi-kit-provider-types/src/formats/openai.rs:979`）双向验证无误。
> 下表历史 0% 应为上游/路由当时的状态，现已不复现；引擎侧无需改动。
> 详见 `docs/notes/proposed/performance/2026-12-01-context-injection-optimization.md`。

1. **只有 glm5.3-flash 路由回报缓存命中**。goose 从 OpenAI 兼容响应的
   `prompt_tokens_details.cached_tokens` 读缓存（`oi-kit-provider-types/src/formats/openai.rs:979-1008`）；
   workbuddy 的两个模型 876 + 614 条请求全部 0——要么上游没开 prompt cache，要么网关不回传该字段
   （无法从本地数据区分，需在 magpie 网关侧确认；标为推测）。
2. glm 命中率非常稳定（95%+），说明引擎侧前缀稳定性设计（工具/扩展排序、turn-context 尾部追加）
   在上游支持缓存时是有效的。
3. 会话内切换模型（20261130_1: deepseek→glm→hy4flash）必然整体断链，属预期。
4. glm 在 input > ~96k–107k 后命中率归零（20261129_10：最后命中 95,231，首个永久 miss 107,305；
   20261129_7 却在 129k 仍有命中）——上限行为不一致，疑似上游缓存容量/路由差异（推测）。
5. 会话中途压缩（compaction，如 20261130_1 req 518 input 从 177k 骤降 16.5k）后缓存重建，属预期。

## 4. 注入链路审查

### 4.1 一次请求的组装顺序

```
[system prompt] → [tools] → [历史 messages] → [本轮 user prompt + turn-context（合并为一条 user 消息）]
```

- 系统提示词：`inference_preparation.rs:60-61` → `prompt_manager.rs`（base 模板 + `# Additional Instructions:` + extras）。
- turn-context：`moim.rs:87-129`，作为**尾部** user 消息追加（含分钟级当前时间、工作目录、budget）；
  同轮多次推理用 `turn_start` 固定时间戳并和上一条比对去重（`inference_preparation.rs:68-81`）。
- 工具定义：末尾统一 `sort_by(name)`（`reply_parts.rs:232`）。

### 4.2 注入项清单（含缓存影响）

| 注入项 | 代码位置 | 位置 | 每轮变化？ | 缓存影响 |
|---|---|---|---|---|
| base 系统提示词 | `prompt_manager.rs:153-160`；磁盘 override `prompt_template.rs:118-130` | system 头部 | 否 | 改模板即断链 |
| Skills 清单 | `oi-kit-agent/src/skills/operation.rs:311-327` | extras | 弱 | 增删 skill 文件时断链 |
| 平台/MCP 扩展指令 | `ops_platform_extensions.rs:49-66`、`ops_toolcalling.rs:250-284` | extras | 否 | 按 name 排序，稳定 |
| 子目录 hints | `ops_subdirectory_hints.rs:20-40` + `hints/load_hints.rs:74-104` | extras | **是，单调增长** | **每次触碰新目录即断链（R1）** |
| 全局/项目记忆 | `prompt_manager.rs:105-115,258-325` | extras | 写记忆即变 | 断链（R2） |
| hints（AGENTS.md 等） | `prompt_manager.rs:93-103` + `load_hints.rs:234-313` | extras 末尾 | 编辑即变 | 断链（R3） |
| turn-context | `moim.rs:87-129` | 消息**尾部** | 是（每轮） | 不影响前缀 ✅ |

### 4.3 缓存前缀风险（按影响排序）

- **R1 子目录 hints 进 system prompt 且随对话单调增长**（`ops_subdirectory_hints.rs:20-40`、
  `load_hints.rs:74-104`）：模型每触碰一个新目录，system prompt 多一段 → 该位置之后全部失效。
  且 `load_hints_from_directory`（`load_hints.rs:117-170`）从被触碰目录沿祖先链向上收集 hint 文件，
  同一份祖先 hint（如 `apps/desktop/.goosehints`）会**在每个被触碰目录的块里各注入一次**——
  实测同一份 3,487 字节的 `.goosehints` 被注入 9 遍（781 tokens × 8 + 2,729 = 8,977 tokens）。
- **R2 记忆文件每请求重读**（`prompt_manager.rs:105-115`）：写记忆后下一条请求断链。
- **R3 hints 每请求重读**（`prompt_manager.rs:93-103`）：实测确认——两个相邻请求（10:25 → 10:59）
  的 system prompt 因 AGENTS.md 中途被编辑而不同（engine/goose 行新增等）。
- **R4 系统提示词每请求全量重建**：`inference_preparation.rs:61` 每次 `PromptManager::new()`，
  每请求都做磁盘 IO（hints、memory、.gitignore、skills、summon 扫描），无记忆化。
- **R8 绝对路径进 system prompt**：子目录 hints 标题带 `\\?\F:\...` verbatim 路径
  （`load_hints.rs:164-168`，Windows `canonicalize()` 产物）；跨机器/换盘符完全无法共享缓存。
- 相对安全：tools 排序稳定、扩展指令排序稳定、记忆条目 BTreeMap 排序、turn-context 在尾部。

## 5. 问题清单（按严重度）

1. **[P0] 子目录 hints 重复注入无上限**：同一祖先 hint 文件按「被触碰目录数」重复注入，
   实测 9 遍、8,977 tokens（占该请求系统提示词 62%）。修复方向：
   - 按目录去重祖先链（一个 hint 文件只注入一次，标注适用范围）；
   - 或把子目录 hints 移到尾部独立 message / turn context，不进 system prompt；
   - 加总量预算与条数上限。
   位置：`load_hints.rs:117-170`。
2. **[P1] 子目录 hints 增长破坏前缀缓存（R1）**：与 P0 同源；即便去重后，「新目录→新段落」
   仍然每次断链。建议只注入「本 turn 实际新触碰」且放在消息尾部。
3. **[P1] workbuddy 路由 0% 缓存**：876 + 614 条请求无一次命中。需在 magpie 网关侧确认
   deepseek-v4.1-flash / hy4flash-free 是否支持 prompt cache 或是否回传
   `prompt_tokens_details.cached_tokens`；若支持，这是把 15% 提到 90%+ 的最大杠杆。
4. **[P2] 记忆预算单位错**：`prompt_manager.rs:298` 用 `output.len()`（字节）对比
   `PROJECT_MEMORY_CHAR_BUDGET`（名义字符），中文记忆实际只放得下 ~1.3k 字。
5. **[P2] hints 无总大小上限**：`import_files.rs` 的 1MB 是单文件展开预算且每文件重开；
   建议加全局总预算。
6. **[P2] 系统提示词每请求全量重建**：建议以 `(session, hints/memory mtime, 扩展集合签名,
   subdir 集合)` 为键做记忆化，既省磁盘 IO 也让「无变化」的请求跳过重建路径。
7. **[P3] 子目录 hints 标题内嵌 `\\?\` 绝对路径**：浪费 token + 跨机器缓存失效 + 路径泄漏，
   改为相对 working_dir 的路径。
8. **[P3] `extensions` 键共享**：平台与 MCP 两个 operation 都产出 key `"extensions"`
   （`ops_platform_extensions.rs:64`、`ops_toolcalling.rs:267`），IndexMap 同键后者覆盖前者；
   因两者值都是几乎相同的头部文案，实测未造成内容丢失（真实载荷里两组 `## <name>` 段都在），
   仅 deferral 变体文案会互相覆盖。改名分开即可消除隐患。

> 备注：曾怀疑「平台扩展说明书被 MCP 扩展覆盖丢失」为 P0，经真实请求载荷验证**不成立**——
> 最近请求的 system prompt 同时包含平台扩展（developer/summon/tom/…）与 MCP 扩展
> （computercontroller/memory）的全部说明段，仅共享头部键覆盖，无内容丢失。

## 6. 复现方法

token 统计用临时 Rust 程序（`tiktoken-rs 0.12.1` 的 `o200k_base`，按
`token_counter.rs` 的公式计算），输入为 `llm_request.N.jsonl` 的请求行：

```powershell
# 遍历所有日志（每文件 1 条请求行，其余为流式响应行）
Get-ChildItem "$env:APPDATA\Crane\crane\data\logs" -Filter "llm_request*.jsonl" |
  ForEach-Object { tokcount.exe log $_.FullName }
#   输出列: req_no  msgs  tools  sys_tok  tool_tok  msg_tok  total

# 缓存命中率（usage_ledger）
sqlite3 "$env:APPDATA\Crane\crane\data\sessions\sessions.db" `
  "select session_id, model, count(*), sum(input_tokens), sum(cache_read_tokens) from usage_ledger group by session_id, model;"
```

引擎侧等价口径：Xray（`_goose/unstable/context/report` → `agents/context_report.rs`）走同一套
装配逻辑，其 `total_tokens` 即「下一次请求」的预估 input（含 `[next user prompt]` 占位）。
