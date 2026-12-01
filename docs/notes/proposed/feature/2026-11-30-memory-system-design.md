# Crane 记忆系统完善方案（2026-11-30）

> 依据：`docs/notes/audit/2026-11-30-crane-audit.md` 第 6 章、`docs/notes/audit/2026-11-30-todo.md`、
> 以及对 goose 补丁 0003/0008、`goose.lock.json`、前端扩展清单的逐项核对。
> 本文是架构提案与目标分解；落地时每项补测试与 i18n（en + zh-CN + zh-TW）。
>
> **落地进度（2026-11-30）**：
> - P0 Memory Inspector 完成——Memory tab 可列出 global/local 分类、查看条目、raw 编辑、删除、导出；
>   `memoryAccess.ts` 路径隔离，`memoryFiles.ts` 解析 goose `<category>.txt`；18 个单测通过。
> - P1 chatrecall 入口完成——Memory 页顶部「记忆能力」区提供 memory / chatrecall 两个扩展的开关与说明。
> - P1 情景记忆索引完成——Memory 页按 global/local 列出、添加、删除 `episodes.jsonl` 事件；21 个单测通过。
> - P1 会话结束自动写 episode 完成——Memory 页 opt-in 开关开启后，每轮完成按 sessionId upsert 一条精简 episode 到“此项目”作用域。
> - P1 把当前会话保存为工作流完成——会话菜单生成可编辑草稿，打开工作流编辑窗口由用户确认保存；3 个单测通过。
> - P1 本地记忆与情景记忆目录跟随当前会话完成——主进程登记会话目录并校验来源，自动保存同时受记忆扩展开关控制。
> - P1 本地记忆搜索完成——Memory 页按关键词跨作用域搜索记忆条目与情景记忆；5 个单测通过。
> - 第二阶段记忆体检基础版完成——检查空分类、过短条目、重复记忆、重复情景记录、明确的正反断言冲突与过期条目；过期用旁路元数据记录首次见到时间，不改动 goose 记忆文件；25 个单测通过。
> - P1 项目提示文件跟随当前会话完成——界面与读写都使用会话目录，新增 5 个单测。
> - P1 全局提示 / AGENTS.md 编辑器完成——设置 → 聊天可编辑全局 `.cranehints` 与 `AGENTS.md`，主进程限定在 Crane 配置目录并兼容旧 `.goosehints`；6 个单测通过。
> - P2/P3 尚未开始。

## 0. 现状（已核实）

| 层 | 现状 | 缺口 |
|---|---|---|
| 短期 | 自动压缩、手动 `/compact`、Context Xray 齐全；阈值 0、Compact 联动、provider 自管隐藏已修；Xray 已显示剩余词元与自动压缩阈值 | Xray 无 memory 分类；无 `GOOSE_CONTEXT_LIMIT` 设置；压缩点无分隔标记 |
| 长期 | goose `memory` 扩展与 `chatrecall` 编进引擎（`chat-recall` 在 build features），`.crane/memory` 与全局 `%APPDATA%\Crane\crane\config\memory` 已随补丁 0008 落地，产物哈希与 lock 一致 | 两者默认关闭；无管理 UI；本地记忆不注入系统提示；无去重/冲突/过期；chatrecall 无入口 |
| 经验 | 工作流 / 技能 / 提示词可用，`.cranehints` / `.crane/skills` 已支持，项目提示目录跟随当前会话，会话可保存为工作流，全局提示 / AGENTS.md 已可编辑 | 暂无 P1 缺口 |

要解决的问题不是「再接一个记忆库」，而是：让已有的记忆**可见、可控、可隔离、可Recall**，同时把社区验证过的写入/注入机制补上。

## 0.5 第二轮调研补充（2026-11-30 晚，已核实）

首轮调研后按 GitHub 仓库搜索（按 star + 近期活跃筛）又发现一批更贴合的方案，其中两个应直接改变方案选择：

- **EverMind-AI/EverOS**（14.0k stars，Apache-2.0，Python 3.12+，当天仍活跃）：设计几乎与本提案第 3 节逐项对应——Markdown 为事实源 + SQLite/LanceDB 索引、user/agent 双轨、按 `user_id/agent_id/app_id/project_id/session_id` 正交检索、Knowledge Wiki、离线 reflection、LoCoMo 94.61%/LongMemEval 94.00%。有 `uvx everos-mcp` 现成 MCP server。默认需 OpenRouter key，但**keyword 检索零 API 调用**（README 明确 hybrid 才需 embedding）。链接：https://github.com/EverMind-AI/EverOS 、https://github.com/EverMind-AI/EverOS-MCP
- **liliang-cn/cortexdb**（MIT，Go 单文件，当天活跃）：一个 SQLite 文件同时装下向量/全文/agent memory/RDF-SPARQL 知识图谱/MCP 工具，**默认无 embedder 的 lexical 模式**即可用；有 `cortexdb-mcp-stdio` 与 Rust/Python/Node client。对 Crane 的意义：若要自研本地存储，它证明「单 SQLite + 无需外部模型」是可行的完整形态，且技术栈（Rust/SQLite）比引入 Python 更契合。链接：https://github.com/liliang-cn/cortexdb

其他值得记录但暂不建议的：MemPalace（60.8k stars，MIT，逐字存储 + 可插拔后端，verbatim 理念好但默认 ChromaDB/embedding 偏重）、LongMemory（TS 单引擎，temporal truth + immutable content + token-bounded recall，设计最严谨但自托管/服务形态偏重）、OpenViking（AGPL-3.0，`viking://` 虚拟文件系统 + L0/L1/L2 分层加载，与渐进式披露理念一致但许可证不兼容）、vectorize-io/hindsight（MIT，benchmark 领先但需 server + LLM）、iwe（Rust + Markdown 知识图谱 + MCP，1.9k stars，概念接近但规模小）。

**结论调整**：P2 自研 `memory_search` 之前，先做一次 spike——用 EverOS 的 Markdown 数据布局 + cortexdb 的单 SQLite 思路做原型对照，再决定「挂 EverOS MCP」还是「Rust 自研轻量版」。不再把 basic-memory/Mem0 当成主要可选后端（前者 AGPL + Python 重，后者默认依赖 OpenAI）。

## 0.6 第三轮调研：Rust 单二进制 / 零 LLM 记忆引擎（2026-11-30 晚，已核实）

又发现一批**纯 Rust、单二进制、零外部 LLM 调用**的记忆引擎，技术栈与 Crane（Electron + Rust 引擎）高度契合，优先级应高于所有 Python/服务型方案：

| 项目 | 元数据（已核实） | 关键能力 | 对 Crane 的意义 |
|---|---|---|---|
| **shodh-memory** | 326★，Apache-2.0，Rust，当天活跃 | **零 LLM 调用**（存储/检索都是本地算法）；MiniLM 22MB INT8 + reranker 23MB ONNX + GLiNER 本地 NER；Hebbian 强化、指数→幂律衰减、扩散激活、因果溯源；~17MB 单二进制；Windows x86_64 有预编译；MCP/HTTP，Python/Rust SDK | **最贴合「本地优先 + 无 API key + 离线」定位**。首次需下载 ~45MB 小模型（非 LLM），可在安装包中预置。令记忆具备「用得多更好找、无关自动淡忘」的认知特性 |
| **uteke** | 294★，Apache-2.0，Rust，当天活跃 | 单二进制离线，首次下载 ~200MB embedding；本地向量 + SQLite FTS 融合；LongMemEval-S recall@5 98.2%；`--at` 时点检索、关系图、文档引擎、衰减、dream cycle（去重/反向链接）；`uteke-mcp`；**Windows 有 releases 和 PowerShell 安装脚本** | benchmark 数字最强且检索链路零 LLM 调用；MCP 一行接入。模型 200MB 偏大，可作可选增强后端 |
| **yantrikdb-server** | 182★，Apache-2.0，Rust | 单 SQLite 文件 + MCP（15 tools）开箱用（`~/.yantrikdb/memory.db`）；**会遗忘**（半衰期）、**会巩固**（20 条相似→5 条规范记忆）、**会检测矛盾**（`think()` / `get_conflicts()`）； proactive triggers；Studio `/admin` 管理台 | 「记忆体检 / 冲突检测 / 巩固」正是原方案 P2 的自研项，这里已有现成实现；可直接作为 Rust 侧的参考架构或可选后端 |
| **cortexdb** | 536★，MIT，Go | 单 SQLite 装下向量/全文/agent memory/RDF 知识图谱/MCP；默认无 embedder 的 lexical 模式 | Go 技术栈不同，但 schema 设计可参考；比 Rust 方案优先级低 |
| **memtrace** | 516★，私有 beta（NOASSERTION） | zero-LLM、双时态、时间旅行查询，**代码结构图谱**（非对话记忆） | License/私有 beta 不适合分发，但「bi-temporal + 时间旅行」的设计理念值得吸收 |

其他：obsidian-second-brain（5.5k★，MIT，纯 Markdown + Obsidian vault，核心命令无 API key，但绑定 Claude Code 插件体系）、iai-personal-memory-engine（926★，Rust 引擎 + 逐字捕获 + 分层消费，但夜间合并要调用模型）、zeptoclaw（Rust 单二进制个人助手，内置 longterm_memory，但整体是 agent runtime 而非可插拔记忆库）。

**最终结论**： Crane 的记忆增强应走「**保留 goose memory 文件为事实源 + P0 做 Memory Inspector + P1 引入 shodh-memory 作为本地认知记忆引擎（MCP/stdio 挂载）+ P2 自研注入规则参考 yantrikdb 的遗忘/巩固/冲突检测**」的路线。理由：全部 Apache-2.0/MIT、纯本地、无 API key、Rust 单二进制与引擎同栈、Windows 兼容已核实。EverOS/MemPalace/uteke 作为「重度用户可选后端」，basic-memory/Mem0/Graphiti/Hindsight 降级为理念参考。

## 1. 开源方案调研（已核实事实）

| 方案 | 许可证 | 存储 / 检索 | 集成形态 | 对 Crane 的结论 |
|---|---|---|---|---|
| goose memory（现状） | Apache-2.0（引擎内） | category 目录文件 / 工具检索 | 内置扩展 | 保留为默认底座；零运行时依赖，但能力最弱 |
| MCP `server-memory`（官方参考） | NOASSERTION（仓库整体） | JSONL 知识图谱（实体/关系/观察），**无向量、无 embedding**，Node 24+，stdio + streamable-http，`MEMORY_FILE_PATH` 可指到自己的数据文件 | npx 一条命令，或随包带 Node | **最适合做「项目结构化记忆」的参考实现**：可直接抄工具语义与 JSONL 格式，不必真的挂外部进程 |
| claude-mem | Apache-2.0，120k stars，当天仍有提交 | 本地 `~/.claude-mem`，旁听 agent 抽取观察，SQLite + AI 压缩 | npm/插件 + MCP search tools | **最值得抄的产品形态**：会话结束产出「短索引」，新会话先注入索引、按需拉详情（渐进式披露）。Goose 目前只被支持「搜索」不被「记录」，我们不能依赖它 |
| basic-memory | **AGPL-3.0**（README badge 确认），Python 3.12+，需 uv | Markdown + YAML frontmatter 为事实源，SQLite 索引 + 可选语义检索，Obsidian 兼容 | 原生 MCP server（stdio/https） | 架构最贴合本地优先，但 AGPL + Python/uv/embedding 依赖重；只作为**用户自装的可选后端**，不随包分发 |
| Mem0（OSS） | Apache-2.0，自托管需 docker compose + LLM + embedding + 向量库 | 2026-04 起改为**单遍 ADD-only 抽取**（不再 UPDATE/DELETE），多信号检索（向量 + BM25 + 实体）+ 时序检索 | SDK / REST / CLI，有 dashboard | 写入去重思想值得借鉴；默认依赖 OpenAI（违背本地优先），作为**可选高阶后端**而非默认 |
| Letta（MemGPT） | Apache-2.0 | core memory（常驻、有字符预算）/ recall（历史消息）/ archival（向量）三层 | 服务 + ADE UI | **分层模型直接借鉴**：core 块常驻 + 按需检索，用户可编辑块 |
| Graphiti / Zep | Apache-2.0 / 需复核 | 双时态知识图谱（event time + ingestion time），事实失效而非删除 | Python 库 / REST | 只借「bi-temporal + 失效标记」字段设计，不引入图数据库 |

参考论文：CoALA（arXiv:2309.02427，工作/情景/语义/程序四层）、Generative Agents（arXiv:2304.03442，recency + importance + relevance 三因子检索）、MemGPT（arXiv:2310.08560）、Mem0（arXiv:2504.19413）、Zep（arXiv:2501.13956）。

## 2. 设计原则

1. **不造第二个存储**：以 goose memory 的本地文件为事实源，新增能力以「旁路索引 + 元数据」形式叠加，避免双写分裂。
2. **人可读、可编辑、可导出**：语义记忆用 Markdown + YAML frontmatter（scope/source/created/confidence），情景记忆索引用 JSONL；用户能用任意编辑器改。
3. **渐进式披露**：新会话只注入精简索引（几百 token），详情靠 `memory_search` / `memory_get` 按需拉取——这是 claude-mem 的核心价值。
4. **作用域优先**：`session > project > global`，用户显式 `confirmed` 的事实跨作用域最高优先；冲突时提示而不是静默覆盖。
5. **本地优先**：默认链路不调用任何外部 LLM/embedding 服务；自动抽取作为可选增强（用户自带 key 或本地模型）。
6. **用户可控**：能看到「记了什么 / 为什么记 / 何时被注入」，能编辑、删除、标记确认、提升作用域，能一键关闭。

## 3. 目标架构

沿用 CoALA 四层映射到 Crane 已有设施：

| 层 | Crane 对应 | 存储建议 |
|---|---|---|
| 工作记忆 | 当前会话 messages + Context Xray | sessions.db / 引擎上下文，保持现状 |
| 情景记忆 | 「上次做了什么」的事件索引 | `.crane/memory/episodes/<project-hash>.jsonl`：时间、项目、摘要、重要性、关联会话 |
| 语义记忆 | 用户偏好、项目事实 | `.crane/memory/facts/<global\|projects/<hash>>/*.md`，frontmatter 带 scope/confidence/evidence |
| 程序记忆 | recipes / skills / prompts | 现有 `.crane/recipes`、`.crane/skills`，按名/描述索引，不入向量库 |

注入分两路：

- **常驻层**：`global` 偏好 + 当前项目画像，硬上限 ~2k token，每条带来源标签；由引擎补丁在系统提示注入（对齐 Letta core memory）。
- **按需层**：`memory_search`（关键词 + 三因子排序）/ `memory_get`，走 MCP 工具暴露给 agent；结果带 snippet、来源、时间，便于引用。

写入流水线（不依赖外部 LLM 的保守版）：

1. 触发点：用户显式 `remember_memory`、会话结束（stop hook）、「保存会话为 Recipe」时。
2. 抽取：从消息 + 工具结果摘要中候选事实；每条带 evidence（消息 id 或工具调用）。
3. 决策：精确 key 覆盖 + 相似度阈值 → `ADD / UPDATE / DELETE / NOOP`（借 Mem0 的决策分类，但用本地规则实现，LLM 判定仅在用户开启增强时）。
4. 门禁：敏感信息脱敏；低置信度进「待确认区」不注入；临时任务状态只写会话级。
5. 巩固：每 N 次会话把 episodes 聚合进项目画像；保留 `valid_from/valid_to`（借 Graphiti），失效不物理删除。

## 4. 分阶段落地

### P0 — 可见性与数据正确性（纯前端，低风险）

- 修正 `docs/notes/audit/2026-11-30-todo.md` 的过时项：P0「全局记忆目录修正」已由补丁 0008 完成。
- **Memory Inspector**：设置 → 记忆，左侧作用域树（global / projects / sessions），中间事实卡片（来源、时间、置信度），右侧编辑/删除/新增/标记 confirmed；支持导入导出。数据直接读写 `.crane/memory`，不引入新后端。数据格式参考 EverOS 的 Markdown + 元数据布局，为将来挂载其 MCP 或自研 sqlite 索引留兼容层。
- **注入预览**：调试视图显示「本次会话实际注入了哪些记忆」，信任建立的关键。
- **i18n + 品牌**：Memory / Chat Recall 描述目前是英文硬编码，补 en/zh-CN/zh-TW。

### P1 — 隔离与 Recall（前端 + 小补丁）

- `chatrecall` 入口：设置 → 记忆里加「跨会话回忆」说明与开关，不再只躺在扩展清单。
- 项目隔离：按工作目录规范化路径 hash 作为 `project_id`；检索默认只搜当前项目 + global；跨项目提升需用户确认。
- 本地记忆与情景记忆目录跟随当前会话已完成：渲染进程登记当前会话目录，主进程只接受窗口绑定目录或当前外部后端目录；自动保存同时检查记忆扩展开关。
- 本地记忆搜索已完成：Memory 页跨全局/项目搜索记忆条目与情景记忆，展示作用域、类型和片段；不依赖引擎新工具。
- 情景记忆索引已完成：Memory 页按 global/local 维护 `episodes.jsonl`（标题、摘要、标签、时间），IPC 路径隔离；opt-in 开启后每轮完成按 sessionId upsert 一条会话 episode。
- `.cranehints` 跟随当前会话已完成；全局提示 / AGENTS.md 编辑器已完成，写入 Crane 配置目录并兼容旧 `.goosehints`。
- 「保存当前会话为 Recipe」已完成：会话菜单从可见消息生成草稿，复用 `CreateEditRecipeModal`，用户确认后再保存。

### P2 — 引擎侧注入与写入增强（补丁，需重编引擎）

- 引擎补丁：系统提示注入 global + 当前项目画像常驻块（带 token 预算与来源标签）。
- `memory_search` / `memory_get` 工具：对齐 MCP `server-memory` 的工具语义（实体/关系/观察或简化事实），零 embedding，关键词 + 三因子排序。
- 自动总结回写（stop hook / 定时 recipe 调 `remember_memory`），默认关闭、显式开启。
- Xray 剩余词元与自动压缩阈值已完成：阈值 = `min(上下文上限 × GOOSE_AUTO_COMPACT_THRESHOLD（默认 0.8）, GOOSE_AUTO_COMPACT_TOKEN_LIMIT）`，前端只做展示推断；仍需 memory 分类、压缩点消息分隔标记、`GOOSE_CONTEXT_LIMIT` 设置项。
- 记忆体检：基础版已完成重复/空分类/过短条目/明确正反断言冲突/过期检测；过期依赖 `.crane-memory-meta.json` 旁路索引，记录首次见到条目的时间，默认 30 天，可在设置页调整，不改动 goose 记忆文件。

### P3 — 可选高阶后端（不在默认链路）

- **shodh-memory / uteke**（优先）：两者都是 Rust 单二进制 + MCP + 无 API key，Windows 可用；shodh 的 45MB 小模型更适合随包预置，uteke 的 200MB embedding 适合作为需要最强召回的可选增强。
- **yantrikdb-server**：若需要「记忆体检 + 矛盾检测 + 巩固」的现成实现（P2 的 `think()` / `get_conflicts()`），可作为可选嵌入式后端。
- **EverOS / MemPalace**：重度用户的 Markdown 知识库 + reflection 后端；keyword 模式无 API key，但需 Python/uv。
- `cortexdb`（Go）/ `basic-memory`（AGPL）：作为 schema / 数据格式参考，或用户自装的可选后端。
- Mem0 / Graphiti / Zep / LongMemory / Hindsight：理念参考或用户自配服务，不进默认链路。
- 语义向量检索：仅当本地 embedding（Ollama / shodh 的 22MB MiniLM）可用时启用，作为 `memory_search` 的可选增强。

## 5. 明确不做

- 不在核心造向量库、图数据库；不把 Mem0/Graphiti 的运行时打进安装包。
- 不做「每轮对话都被动 LLM 抽取」作为默认行为——离线不可用且容易记忆污染。
- 不把项目级事实自动泛化到全局；不静默覆盖冲突记忆。
- 不依赖 claude-mem 的记录链路（Goose 只被支持搜索，且它依赖宿主 hooks）。

## 6. 验收标准

- 写入一条全局记忆、一条项目记忆，重启后都能读到，且项目隔离不串。
- Memory Inspector 能查看/编辑/删除/导出，修改后下一轮会话生效。
- 新会话只注入精简索引（可测 token 数），详情检索可溯源。
- 用户关闭记忆开关后，无自动写入、无注入。
- `pnpm typecheck` / `pnpm lint:check` / 相关单测通过；引擎改动 `cargo check --workspace --all-targets` 通过并更新 `goose.lock.json` + 补丁文档。

## 7. 关键链接

- MCP memory server：https://github.com/modelcontextprotocol/servers/tree/main/src/memory
- claude-mem：https://github.com/thedotmack/claude-mem
- EverOS：https://github.com/EverMind-AI/EverOS ；MCP：https://github.com/EverMind-AI/EverOS-MCP
- cortexdb：https://github.com/liliang-cn/cortexdb
- MemPalace：https://github.com/MemPalace/mempalace
- LongMemory：https://github.com/CaviraOSS/LongMemory
- OpenViking：https://github.com/volcengine/OpenViking
- basic-memory：https://github.com/basicmachines-co/basic-memory
- Mem0：https://github.com/mem0ai/mem0 ；https://docs.mem0.ai/
- Letta：https://github.com/letta-ai/letta ；https://docs.letta.com/concepts/memory/
- Graphiti：https://github.com/getzep/graphiti
- Hindsight：https://github.com/vectorize-io/hindsight
- shodh-memory：https://github.com/varun29ankuS/shodh-memory
- uteke：https://github.com/codecoradev/uteke
- YantrikDB：https://github.com/yantrikos/yantrikdb-server
- memtrace：https://github.com/syncable-dev/memtrace-public
- obsidian-second-brain：https://github.com/eugeniughelbur/obsidian-second-brain
- CoALA：https://arxiv.org/abs/2309.02427 ；Generative Agents：https://arxiv.org/abs/2304.03442
