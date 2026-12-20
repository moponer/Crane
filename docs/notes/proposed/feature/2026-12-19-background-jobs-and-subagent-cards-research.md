# 后台任务、子智能体与任务卡片：DSH 拆解 + Crane 立项调研

> 日期：2026-12-19 · 状态：调研（未立项） · 范围：DeepSeek Harness（DSH）的「后台任务」徽标 / 子智能体 / 任务卡片 × Crane 现有底座
>
> 依据：本机 DSH 安装包 `app.asar` 内 `@deepseek-ai/dsh-*` 的 README 与源码；Crane 仓库当前源码。
> DSH 的包路径均指 `app.asar` 内 `node_modules/@deepseek-ai/...`，不是本仓库文件。

## 一句话结论

用户看到的「后台任务」徽标和「子智能体/任务卡片」不是一张卡片，而是 DSH 的**四套独立子系统**：

| DSH 表面 | 包 | 本质 |
|---|---|---|
| **后台任务** 分栏 + 徽标 | `dsh-client-ui-jobs` | 通用 `ctx.jobs`（JobRegistry）的视图：命令/子代理等长任务的后台化、输出环、停止、完成通知 |
| **子智能体** 分栏 | `dsh-client-ui-subagent` | `subagentCatalog` 投影：本地子代理会话树（状态、token、耗时、继续对话） |
| **共享任务** 分栏 | `dsh-client-ui-agent-team` | Agent Team 的 `agentTeam` 投影：多人/多代理共享任务板 |
| **时间线**（任务树） | `dsh-timeline` | 模型用 `timeline_*` 工具维护的 task tree + 定时进展报告（实验性，默认关闭） |

**Crane 现在没有其中任何一套的基础设施**：只有 `todo_write` 文本派生的 `TodoPanel`，和一个只有「查看子代理会话」跳转按钮的前台 subagent。要做「长任务转后台 + 会话里挂任务卡片」，必须先给**引擎加通用 Job Registry**——这不是纯 UI 改动，建议按独立项目分期做：

1. **M1（先做，最值钱）**：通用后台任务 —— 引擎 Job Registry + `job_list`/`job_output`/`job_kill` 三个工具 + shell 的 `run_in_background` + 会话内任务卡片/徽标；
2. **M2**：子智能体目录/卡片 —— 复用现有 `subagent_session_id` / `parent_session_id`，可选把后台 subagent 接到 M1 的 job 上；
3. **M3（不建议先做）**：时间线任务树 / 共享任务板，是另一条产品线。

粗估：M1 约 2–4 周 1 人，M2 约 1–2 周；**不要塞进当前迭代顺手做**。

---

## 1. DSH「后台任务」到底是怎么做的

### 1.1 用户看到的 UI（`dsh-client-ui-jobs`）

- 它是**会话面板**的一个分栏（`sessionPanelActivities` 活动）：`id: 'background-jobs'`，`order: 300`，标题「后台任务」。
- 有任务在跑/停止中且面板未显示时，**面板开关显示终端图标和运行中任务数量**（「后台任务」徽标）；至少有一个 job 之前整栏不渲染。
- 行：状态图标 + 命令（label）+ 已运行/相对时间 + 悬停才出现的停止按钮 + 展开箭头，一行 28px。进行中排最前（最近开始优先），已结束按状态变更时间排序。
- 可展开的行展开后在行下挂**输出面板**（`job.follow` 流，内嵌终端）；输出有保留缺口会提示。展开即开流，收起即停流。
- 停止按钮是**两击式**（首击变「停止」文字按钮，再击调 `ctx.jobs.kill`），kill 被拒显示「无法停止」四秒；kill 的记录原因进了终态 detail，还会让 owning agent 照常收到完成通知（模型知道是用户停的）。
- 状态映射：`running`/`stopping` → running；`completed` 且 exitCode=0（或无）→ done；`completed` 且非 0 或 `failed` → failed；`killed` → canceled。已结束项 `weight: 0`（拥挤时先折叠历史）。
- 整个列表来自 `ctx.jobs` 的 **`job.list` 流**（`dsh-api-job-controller` 的 Remote 流）——**唯一名册，不存在要 join 的第二份**。
- 计数/折叠规则：所有活动分栏总项数 ≤10 完整展开；>10 按权重从低到高选择性折叠；被折叠的分栏最多显示四行进行中行。
- 还有一条关键原则：**没有保留输出的已结束任务保持静态（包括回答已交给模型的 subagent）**——不是所有 task 都值得展开。

### 1.2 数据模型（`dsh/docs/subsystems/jobs.zh.md`）

这是整套设计的核心，`JobView` 是模型工具、浏览器名册、观察流**共用的唯一投影**：

```
JobId   = <kind>-<short-uuid>      （kind 是开放 namespace，如 bash）
JobStatus = running | stopping | completed | killed | failed

JobView {
  id, kind, label, owner?（SessionId）,
  status, progress?（实时一行，结算清空）, detail?（终态原因）, exitCode?,
  outputLimitBytes?,
  startedAt, finishedAt?,
  output: { total, earliest, spillPaths? }   // 输出环的绝对字节坐标
}
```

- **Session 生命周期记录是耐久事件**：`job/registered` 和 `job/settled` 写在 owner Session 的日志里（只日志、不依赖输出读取）。`job/registered` 带 `jobId, owner, kind, label, startedAt, toolCall{callId, rootCallId}`；`job/settled` 再加 `finishedAt, status, cause, producerReported, detail`。重开会话靠它恢复名册。「`job/settled` 可能晚于 `turn/end`；轮次结束不等于所有 job 已停」。
- **Producer（生产方）契约**：`JobSpec { kind, label, owner?, toolCall?, outputLimitBytes?, output?: JobOutputSource[], run(JobHandle) }`；`JobHandle { id, append(text, {channel?, gapBefore?}), updateProgress(line) }`；`JobHooks { cancel(reason?), done: Promise<JobOutcome> }`；`JobOutcome { status: completed|killed|failed, detail?, exitCode?, result? }`。
- **输出环**：有界；chunk `{at(绝对偏移), text, channel?: stdout|stderr|log, gapBefore?}`；**模型消费游标**（`JobRegistry.read`，`chunks` + `lossy` + 一次性的 `result`）与**任意观察者游标**（`readAt(from)`）读同一份字节且互不干扰。默认 `retainBytes=262144`、`settledRetainBytes=16384`、`pumpPollMs=150`、`maxConcurrentJobsPerOwner=10`。
- **事件**：`{type: registered|progress|stopping|removed, job}` / `{type: settled, job, cause, awaited}` / `{type: output, id, owner?, total}`。`awaited=true` 表示结算释放了一个存活 `wait()`（调用方已拿到终态，完成通知不要再报一次）。
- **服务接口**：`start / list(caller?) / get / read / readAt / kill / wait / remove / attachController / events`；授权按 owner SessionId 围栏（不是 id 保密）；owner 销毁会取消并 await 生产方；`start` 在没有 attached controller 服务该 owner 时拒绝（没有 controller 就不能启动，免得没人能收/能停）。
- **输出是 pull source 模型**：`JobOutputSource.read(fromByte) -> {text, nextOffset, lossy, spillPath?}`，注册表自己按 `pumpPollMs` 泵，无需生产方主动推。

### 1.3 模型面（`dsh-tool-jobs`）

三个工具：

| 工具 | 语义 |
|---|---|
| `job_output(job_id, wait?, timeout_ms?)` | 读自上次读后的增量；默认非阻塞；`wait:true` 等结算/超时/被用户 steer 打断；响应末 `[status: ...]`；结算后第一次读恰好带一次 `result`（如 subagent 的答复）。默认 `waitTimeoutMs=30_000`、`maxWaitTimeoutMs=600_000`。 |
| `job_list()` | 列出「你的」后台任务：`<id> [<kind>] <status> — <label>`。 |
| `job_kill(job_id, reason?)` | 立即请求取消，等真正停后才 `killed` 结算；返回快照。 |

- **完成通知**：`background job <id> (<kind>: <label>) finished [status: ...]. Output:`；只有全文 ≤ `inlineOutputBytes`(2048) 才内联，否则 `. Read its output with job_output.`。**busy 的 agent 下一步 inbox 注入；idle 的 agent 用 follow-up 轮次唤醒**（否则没人领的通知模型永远看不到）；`maxConsecutiveWakes` 可封顶；`awaited` 的结算不重复通知。
- 有系统提示词指令（"Track every background job id..."）并要求：结束前 collect still-relevant jobs、不用轮询。
- 与 UI 的分工：**模型消费游标与浏览器观察游标互不干扰**（`job_output` 不消耗 `job.follow` 的字节；反之亦然）。

### 1.4 生产方怎么接入（`dsh-tool-bash` / `dsh-tool-pwsh`）

- `bash` 工具有 `run_in_background: true`：立即返回 `started background job <jobId>`，无后台执行超时。
- **`promoteOnTimeout`（默认 true）**：前台命令超时后不是杀掉，而是**继续作为它本来就是的那个 job 运行**，调用返回 `[still running after <timeoutMs>ms; moved to background job <id>]` 并带一次消费式读取的已有输出。
- **「每条本地命令从启动起就登记为 job」**（不要求模型显式后台）——前台命令也是 job；成功后 `remove`（模型从不见 id），超时/转后台后同一个 id 继续用。这避免了「只有 explicitly background 的才有卡片」。
- 生产方提供 `outputLimitBytes`（模型侧每次完整读/通知的上限），`detail` 带 `exit code: <n>` / `signal: <s>`；沙箱拒绝等事实也进 detail；`output` 的 spill 文件路径是 job 元数据（`spillPaths`），环淘汰了字节也能指名去读的全文。
- 同一套注册表也服务其它 producer（workflow 等）；`dsh-client-ui-jobs` 的说明里也明说 **subagent 是 job 的一种 producer**（「包括回答已交给模型的 subagent」——这类 subagent 没有保留输出、在后台任务栏里静态显示）。

### 1.5 值得照抄的设计（不要照抄它的实现体量）

1. **一个通用 JobRegistry，别为每种功能各做一套**；producer 只写 `JobSpec`，UI 和工具共用 `JobView`。
2. **名册从注册表来，不要从聊天消息里猜**（Crane 的 TodoPanel 现在就是从 message 里解析，天然不可靠）。
3. **输出用有界环 + 绝对偏移 + 两种游标**（消费 / 观察）；不要直接塞 messages。
4. **生命周期记录是耐久 session 记录**（注册/结算），重开可恢复；“轮次结束”不等于“job 结束”。
5. **结算语义**：`awaited` 去重、完成通知、idle 唤醒、kill 通知照常发——这是会用起来不奇怪的关键。
6. **超时自动转后台（promoteOnTimeout）** 比「必须显式写 run_in_background」体验好得多。
7. 有界（`maxConcurrentJobsPerOwner`、轮询节奏、环大小、输出上限）。

---

## 2. DSH 的「子智能体」与「任务」面

### 2.1 子智能体（`dsh-client-ui-subagent`）

- 会话面板分栏 `subagents`，`order: 200`，标题「子智能体」：平铺列出**从当前根投影可达的全部下级子智能体**，在根会话和子会话都显示。
- 每行：状态图标 / 截断标题 / 运行中或相对时间 / 行尾 side bar 箭头（本地行）；悬停卡显示：标题、状态与模式、名称、`来自：…` 来源路径、token 用量（总量）、已结束时的耗时。
- 状态：运行中 `running`，最后一轮正常完成 `done`，其余 `inactive`（包括外部任务=静态不可点、`migration-required` 分支）。**外部任务不显示执行状态、不可打开**。本地行可 `goto` 打开子会话。
- 子会话面包屑切换器（可切兄弟）；可继续（continuable）子代理可发后续提示词，运行中显示 Stop（`subagents/prompt` / `subagents/interruptByUser`）。
- `@` 引用 source 只收**运行中**的 child，且仅为字面文本，不授予继续执行权限。
- 数据来自共享 `ctx.sessions` 的 `subagentCatalog` 投影（列表层+显式读取+全局 control 流合并）；`subagentTiming` 累计已结束轮耗时 / `lastTurnCompleted`；`tokenUsage` 四桶合计。**显示分栏不请求缺失目录**；没数据不渲染。
- 关键语义：**这是「会话目录」不是「任务状态机」**——它不认识 task/plan；只是把 subagent 会话树做成目录。

### 2.2 时间线（`dsh-timeline`，实验性，默认关闭）

- 模型用 `timeline_tree` / `timeline_tasks` / `timeline_pull` / `timeline_read` / `timeline_reply` 维护一棵**任务树**：任务详情、结果、阻塞原因、变更记录；按「完成步数/权重」算进度；对话里展开「进展卡片」看最近任务更新与前后进度。
- 另有**定时报告**（15分钟/1小时/4小时三档，用会话选定模型）与讨论。
- 它是取代 `todo_write` 的（「替代待办清单（推荐）」默认开），但依赖 `timeline_*` 工具与模型遵守提示词——**不是 DSH 的「后台任务」**。

### 2.3 共享任务（`dsh-client-ui-agent-team`，需开「智能体团队协作」）

- 会话面板分栏 `shared-tasks`，`order: 250`，位于「子智能体」与「后台任务」之间；从 `agentTeam` 投影读任务板。
- 状态：pending→waiting、运行→running、完成→done、投影失败→attention；无时间戳 `time: null`；行内展开看完整描述/负责人（`ownerName`）。
- 是 Team 模式的一部分（团队协作开关）；**普通单 agent 会话不显示**。

### 2.4 DSH 的「卡片」到底有几个

用户说「子智能体/任务卡片」时，可能指的是上面任意一个。建议 Crane 第一版只做：

- **后台任务卡片**（M1）—— 会话输入框上方的「后台任务 N」小条 + 展开列表 + 输出面板；这是「长任务转后台」的可见载体。
- **子智能体卡片**（M2）—— 每个 live 子代理一行：名字、状态、耗时、token、打开其会话；
- **不做** timeline 任务树 / 共享任务板（另一条产品线，且要先有 prompt 级任务工具）。

---

## 3. Crane 现状（可复用件与缺口）

### 3.1 已有可复用的积木

| 现成件 | 位置 | 能复用什么 |
|---|---|---|
| `TodoPanel` | `apps/desktop/src/components/TodoPanel.tsx:51-149`；`BaseChat.tsx:688-698` 渲染 | 唯一「任务卡」雏形；但它是**从 messages 里找最新的 `todo_write` 调用**（`latestTodoEntry`）解析 `- [ ]` 文本（`parseTodoContent`），没有任何后端状态。有 `withRunningStatus`/`shouldHideCompletedTodo` 等补丁。 |
| `todo_write` 扩展 | `engine/goose/crates/goose/src/agents/platform_extensions/todo.rs` | 自由文本 checklist，存 `extension_data::TodoState`；不是结构化任务（无 id/树/权重/状态机）。 |
| subagent 元数据 | `apps/desktop/src/acp/adapter/tools.ts:344,365-367`；`engine/goose/.../acp/server/tool_calls/conversion.rs:227-230` | 工具结果的 `_meta.goose.subagentSessionId` → 前端 `subagent_session_id`，**已经能把 delegate 和子会话连起来**。 |
| subagent 会话模型 | `engine/goose/.../session/session_manager.rs:68-77`（`SessionType::SubAgent`）与 `:116 parent_session_id` | 子会话有 `session_type=sub_agent`、`parent_session_id`；`summon.rs:415-451` 创建时写入。 |
| subagent UI 现状 | `ToolCallWithResponse.tsx:988-1007`（「View subagent session」按钮，`window.electron.createChatWindow({resumeSessionId, viewType:'pair'})`）；`SubagentSessionNotice.tsx:8-9`（"Subagent progress isn't shown live here."） | 只此一个跳转按钮 + 一条「不实时显示进度」的提示。 |
| 子代理前台执行 | `subagent_handler.rs:82-171` `ForegroundSubagentRunner`；`ops_subagent.rs:15-17` 的注释说 background subagents 已移除 | 现在所有 delegate 都在父回合里**前台等完**，父 agent 的这一次 prompt 结束才返回。 |
| 长命令现状 | `engine/goose/.../developer/shell.rs:408-506` | `timeout_secs` 到了 `process.kill()`；`OUTPUT_DRAIN_TIMEOUT_MILLIS=500` 等 500ms 后写 output_truncated；**没有 run_in_background、没有 job id、没有句柄**。 |
| session 列表 | `apps/desktop/src/acp/sessions.ts:143-144` `SESSION_LIST_TYPES=['user','scheduled']` | 子会话（`sub_agent`）不进侧栏列表，目前只能从 delegate 的按钮进入。 |
| 内存态 | `apps/desktop/src/acp/chatSessionStore.ts:18-29` | snapshot 有 `activeRunId/chatState/progressMessage` 等，但**没有 job 概念**；也没有跨会话的「正在跑」索引。 |
| 后台多会话流 | `ChatSessionsContainer.tsx:20-24` | 注释「multiple sessions can stream simultaneously in the background」：只是所有 active session 都挂着，不是 job 概念。 |
| 已有右侧栏 | `PreviewPanel.tsx`（`usePreviewPanel`） | Crane 没有 DSH 的 session panel；右侧只有 PreviewPanel。可以学它做 sidebar 或先做聊天内 sticky 卡片。 |
| 定时任务 | `acp/schedules.ts` 的 `ScheduledJobDto` / `KillRunningJob` / `InspectRunningJob` | **名字里已有 job** 但完全是 cron 定时任务，和本文「后台任务」不是一回事——新类型要避开 `job` 命名（建议 `BackgroundTask`/`bg_task`）。 |
| live output | `toolNotifications.ts` (`goose/live_output`)；`ToolCallWithResponse.tsx:540-547,965-969` | 已有「工具执行时流式输出」的通道，但它绑定某条 tool call 消息、不是独立名册。 |

### 3.2 缺口

| 能力 | DSH | Crane 现在 |
|---|---|---|
| 通用后台任务注册表 | `ctx.jobs` + `dsh-jobs-local`（ring/limit/event/wait） | ❌ 无 |
| `run_in_background` / 超时转后台 | bash/pwsh/terminal 都支持 | ❌ shell 只有 timeout kill |
| `job_list`/`job_output`/`job_kill` 工具 | 有 + 完成通知/唤醒 | ❌ 无 |
| 后台任务 UI（分栏、徽标、输出、停止） | dsh-client-ui-jobs | ❌ 无（只有 TodoPanel） |
| 子智能体目录/状态/耗时/token | dsh-client-ui-subagent | ❌ 只有一个「查看子代理会话」按钮 + 一条通知 |
| 子智能体可继续对话 | 支持 | ❌ 只能开子会话窗口看 |
| 任务树/共享任务 | dsh-timeline / dsh-client-ui-agent-team | ❌ 只有自由文本 `todo_write` |
| 持久化任务记录 | `job/registered`/`job/settled` 日志 | ❌ |

---

## 4. 建议的落地方案（单独立项）

### 4.1 M1 — 通用后台任务（先做这个）

**目标**：一条长命令可以转后台；会话里出现「后台任务 N」的卡片/徽标；可看输出、可停；完成后模型和用户都知道。

#### (1) 引擎：Job Registry（新模块）

建议新模块 `engine/goose/crates/goose/src/jobs/`（或放 `goose-core` 层）：

- `JobRegistry`（进程内、per-process 一份）：
  - `register(session_id, kind, label, tool_call?) -> JobId`
  - `append(id, text, channel)` / `update_progress(id, line)` / `settle(id, JobOutcome)` / `list(session_id)` / `get(id)` / `read(id, cursor)` / `read_at(id, from)` / `kill(id, reason)` / `wait(id, timeout)`
  - `JobStatus = running|stopping|completed|killed|failed`；`JobView` 字段照 DSH 精简版；
  - 输出环：`VecDeque<JobChunk>` + 绝对字节 offset + `total/earliest`；运行期 `retain=256KiB`，结算后 `16KiB`（照 DSH 的 262144/16384）；`maxConcurrentJobsPerOwner` 默认 10；
  - 事件：一个 broadcast/tokio channel 广播到 ACP 通知。
- **耐久**：在 `sessions.db` 新增 `background_tasks` 表（id, session_id, kind, label, status, exit_code, detail, started_at, finished_at, progress）；或复用 `session.extension_data`。重开会话时应看到 `list` 的过去记录（至少 terminal 状态）。
- **生命周期**：owner 会话 dispose → cancel 并 await；`start` 要查 owner 有活跃 agent（DSH 的 `attachController` 思想）。
- 不要求第一版做成 DSH 那样抽象的全部 interface——但**数据形状先定成 JobView 同构**，后面 UI 就不用改。

#### (2) 工具 + shell producer

- 在平台扩展里新增 `jobs`（或叫 `background_tasks`）扩展，注册 3 个工具：
  - `job_list()` → 紧凑文本：`<id> [<kind>] <status> — <label>`
  - `job_output(job_id, wait?, timeout_ms?)` → 增量 + `[status: ...]`；wait 默认 30s/上限 600s；**每份输出只能被消费一次**
  - `job_kill(job_id, reason?)` → 请求取消
- `developer/shell.rs` 的 `shell` 工具加 `run_in_background: bool`：true → `spawn` 子进程、注册 job、立刻返回 `started background job <id>`；`timeout_secs` 到期 → **promoteOnTimeout**：不杀，转成本来的 job 并返回 `[still running after <timeoutMs>ms; moved to background job <id>]` + 已有输出。可以先做「显式 run_in_background」再补「超时转」。
- **完成通知**：Job settled 后向 owning session 注入一条 `SystemNotification` 文本（`background job <id> ... finished ...`）；必须处理 busy/idle（Crane 的 `chatState` 在 session store 里）；至少要有「下次模型被唤醒时看得到」，最好照 DSH 的 `awaited` 去重避免重复。
- **工具权限**：read/list/read_at 只读、不弹审批；`job_kill` 是控制动作，可沿用 shell 的权限档（或审批）——先写清楚。
- 第一版 producer 只接 **shell**；subagent 的 background 化放 M2。

#### (3) ACP 契约（新增的通知/请求）

- `engine/goose/crates/goose-acp-types/src/custom_notifications.rs` 的 `GooseSessionUpdate` 加一个 `job_update` 变体（`JobView` 字段照上）；它走已有的 `_goose/unstable/session/update` 通知，不用新开连接。
- 另加 Goose 扩展方法（`custom_requests.rs`）：`job.list`（全量）/`job.output`（从 offset 读，供展开面板轮询或流） /`job.kill`。DSH 用 stream `job.list`/`job.follow`；Crane 第一版可用「启动 `session/load` 时全量 + `job_update` 通知推送」。
- 生成链：改 `goose-acp-types` → `pnpm --filter @aaif/goose-acp-client run build` 重新生成 `apps/goose-acp-client/src/generated/*` → `apps/desktop` 重新 typecheck。
- 前端接：`apps/desktop/src/acp/sessionNotificationAdapter.ts`（`applyGoose` 里 switch 新变体）→ `chatSessionStore.ts` 的 `AcpChatSessionSnapshot` 加 `jobs: Map<JobId, JobView>`（`18-29` 现有字段旁边）。

#### (4) 前端 UI

建议落点：**照 `TodoPanel` 的位置**（`BaseChat.tsx:688-698`，输入卡片上方）放一个折叠的「后台任务 N」条，展开后是行列表 + 每行展开输出面板 + 停止按钮；**不要第一版就复刻 DSH 的整个 session panel 体系**（Crane 没有 session panel 这个容器）。

- 顶部小条：图标 + `后台任务 <running count>`；仅 session 有 job 时显示（DSH 的「没有 job 不渲染」）。
- 行：状态 icon / label / 已运行时间 / 展开箭头 / 悬停「停止」；`JobView.status` → 图标/文案按 DSH 的 5 态。
- 展开：调 `job.output` 拉从 offset 的增量；有 `lossy` 提示；已有 `LiveOutputView`（`ToolCallWithResponse.tsx:1072+`）可先复用它的样式。
- 停止：两击式；成功后会收到 `job_update` 的 stopping→killed。
- 徽标数字若要做在左侧会话列表上，需要跨会话的 `job.list` 全量接口（DSH 就是这样）；第一版可只做当前会话顶部。

#### (5) 验收 / 测试

- Rust 单测：状态机（running→stopping→killed 等）、环的绝对 offset/截断/lossy、并发上限 10、owner dispose 取消、settle 只发生一次。
- 工具级：`shell(run_in_background:true)` → 立即返回 id → `job_output(wait:true)` → 完成有通知 → `job_kill` 后 status=killed 且原因 detail。
- 桌面：`sessionNotificationAdapter` 的 `job_update` reducer 单测；`TodoPanel` 风格 snapshot；组件测试。
- E2E（dev）：`sleep 30` 转后台 → 卡片显示 → 展开看输出 → 停止；重启后看历史终态。

### 4.2 M2 — 子智能体目录/卡片

- 数据已经具备一半：`subagent_session_id`（delegate 工具结果的 meta）+ `parent_session_id`（子 session）。缺的是 **「按 parent 列子会话」的查询 + 状态**：`acp/sessions.ts:143-144` 的 `SESSION_LIST_TYPES` 明确排除了 `sub_agent`；可以加一个 native 查询（`session/list` with `types:['sub_agent']` + parent filter），并给出状态。
- UI：在 `ToolCallWithResponse` 的 `View subagent session` 按钮那一小块升级为**子智能体卡片**：名称、状态（running/done/inactive）、已耗时、token 用量（`session.usage`）、点击打开子会话（沿用现有 `createChatWindow({resumeSessionId, viewType:'pair'})`）；有多个 delegate 时汇总成一个「子智能体」小分栏。这条是 DSH `subagentCatalog` 的简化（可先不做面包屑、可继续对话、@ 引用）。
- 更进一步：把 `delegate` 做成 M1 的 job producer（后台子代理），这样「子智能体」和「后台任务」是同一行数据；DSH 就是这样（「包括回答已交给模型的 subagent」）。
- 注意：**subagent 目前是 `ForegroundSubagentRunner`，父回合阻塞到它结束**（`subagent_handler.rs:82-171`）；要「后台子代理」必须先有 M1 的 registry，不能只改 UI。

### 4.3 M3 — 不建议第一批做

- `dsh-timeline`（任务树/进度/定时报告，需 `timeline_*` 工具 + 模型 prompt 约束 + 持久化树）是一个单独的「规划/报告产品」，与「长任务转后台」正交；要做可另立项目。
- `dsh-client-ui-agent-team` 共享任务板：依赖 Agent Team 模式，Crane 连 team 概念都没有。

---

## 5. 工作量粗估（1 人）

| 阶段 | 内容 | 粗估 |
|---|---|---:|
| M1-a | Job Registry + ring + 持久化表 | 3–5 天 |
| M1-b | jobs 三工具 + shell run_in_background / promoteOnTimeout + 完成通知 | 3–5 天 |
| M1-c | ACP 类型/方法 + 客户端生成 + chatSessionStore | 2–3 天 |
| M1-d | 前端卡片/徽标/输出面板/停止 | 3–5 天 |
| M1-e | 测试（Rust 单测 + 组件 + dev 实测） | 2–3 天 |
| **M1 合计** | | **≈ 2–4 周** |
| M2 | 子会话查询 + 状态 + 子智能体卡片 +（可选）后台 delegate | ≈ 1–2 周 |
| M3 | timeline 任务树 / 共享任务板 | 另议，不建议现在 |

---

## 6. 待确认的决策点

1. 是否真的现在立项？如果立项，先做 M1-a/b（引擎）还是先做只读的空卡片占位？
2. 第一版只做 **shell 命令**的 background，还是同时把 delegate（subagent）做成 background？
3. 是否允许「前台命令超时自动转后台（promoteOnTimeout）」——这需要改当前 `shell.rs` 的超时语义（现在是 kill）。
4. 输出环大小/上限、最多同时 10 个等数字照 DSH，还是按 Crane 调。
5. 命名：Crane 已有 `ScheduledJobDto`/`KillRunningJob` 的 "job"（cron 定时任务），新东西建议叫 `background_task`/`BackgroundTask`，别和 scheduled job 撞。
6. 卡片放哪：输入框上方（照 TodoPanel，最省）还是引入右侧 session panel（要新建容器）。

---

## 7. 证据索引（关键一手来源）

DSH 内（`app.asar`）：

- `dsh/docs/subsystems/jobs.zh.md` — JobRegistry/JobView/JobSpec/Output ring/events/types 的完整定义（566 行）
- `dsh-client-ui-jobs/README.zh.md` — 后台任务分栏、徽标、行/展开/停止细节
- `dsh-tool-jobs/README.zh.md` — job_output/job_list/job_kill、完成通知与唤醒
- `dsh-tool-bash/README.zh.md` — `run_in_background`、`promoteOnTimeout`、「每条本地命令都是 job」
- `dsh-client-ui-subagent/README.zh.md` — 子智能体分栏、目录/状态/token/耗时、`subagents/prompt`
- `dsh-client-ui-agent-team/README.zh.md` — 共享任务分栏（order 250）
- `dsh-timeline/README.zh.md` — 时间线任务树/报告（默认关）
- `dsh/docs/subsystems/jobs.zh.md` §Cordis API → `ctx.jobs`、`ctx.jobController` 的 `job.list/job.follow/job.kill` stream

Crane：

- `apps/desktop/src/components/TodoPanel.tsx:51-149`、`BaseChat.tsx:688-698`（当前唯一「任务卡」）
- `apps/desktop/src/components/ToolCallWithResponse.tsx:988-1007`、`SubagentSessionNotice.tsx:8-9`（当前子代理 UI）
- `apps/desktop/src/acp/adapter/tools.ts:344` 等（`subagent_session_id` 通道）
- `apps/desktop/src/acp/sessions.ts:143-144`（子会话不进列表）、`chatSessionStore.ts:18-29`（无 job 态）
- `engine/goose/crates/goose/src/agents/subagent_handler.rs:82-171`（前台 subagent）
- `engine/goose/crates/goose/src/agents/state_machine/ops_subagent.rs:15-17`（「background subagents 已移除」）
- `engine/goose/crates/goose/src/agents/platform_extensions/summon.rs:385`（delegate 入口）、`mod.rs:138`（summon default_enabled）
- `engine/goose/crates/goose/src/agents/platform_extensions/todo.rs:18-63`（todo_write 文档）
- `engine/goose/crates/goose/src/agents/platform_extensions/developer/shell.rs:408-506`（超时 kill）
- `engine/goose/crates/goose-acp-types/src/custom_notifications.rs:33-38`（GooseSessionUpdate 变体列表）

---

## 8. M1 初版实施记录（2026-12-19）

按本文 4.1 的 M1 做了第一版，落地文件：

- `engine/goose/crates/goose/src/agents/background_jobs.rs` — 进程内 `BackgroundJobRegistry`：状态机、有界输出环、模型消费游标、10 个/会话上限、kill/cancel。
- `engine/goose/crates/goose/src/agents/platform_extensions/background_jobs.rs` — `job_list` / `job_output` / `job_kill` 三个平台工具（默认启用）。
- `engine/goose/crates/goose/src/agents/platform_extensions/developer/shell.rs` — `shell` 工具新增 `run_in_background: bool`；后台 shell 任务接入 registry；settle 时把完成通知写进 owner session（`SystemNotificationType::InlineMessage`）。
- `engine/goose/crates/goose-acp-types/src/custom_requests.rs` — `_goose/unstable/background-jobs/list` 与 `.../kill` 两个自定义请求 + `BackgroundJobView`；`acp-schema.json` / `acp-meta.json` 与 `apps/goose-acp-client/src/generated/*` 已重新生成。
- `apps/desktop/src/acp/backgroundJobs.ts` + `components/BackgroundJobsPanel.tsx` — 1s 轮询 `background-jobs/list` 的「后台任务」条：running 计数、行内状态、输出展开、停止按钮；挂在 `BaseChat.tsx` 的 `TodoPanel` 下方。
- 测试：`agents::background_jobs::tests`（6）、`shell_run_in_background_returns_job_and_collects_output`、`BackgroundJobsPanel.test.tsx`（2）。

### 第二轮补齐（2026-12-19）

- **promoteOnTimeout**：`shell` 前台命令到 `timeout_secs` 不再直接 kill —— 注册成同一个 background job，工具返回
  `[still running after <ms>ms; moved to background job <id>]` 并带上已有输出（消费游标已推进，`job_output` 从续处读）。
- **push 通知**：`GooseSessionUpdate` 新增 `background_job_update`（`jobs: BackgroundJobView[]`），ACP 连接按
  registry `revision` 轮询（200ms）推送 `_goose/unstable/session/update`；桌面 `chatNotifications.ts` 收到后派发
  `goose:background-jobs-updated` 事件，`BackgroundJobsPanel` 改事件驱动（不再 1s 轮询）。
- **持久化**：registry 把 `{session_id, view}` 存到 `Paths::data_dir()/background_jobs.json`（原子写）；`registry()`
  启动时 `load_from_disk()`，上次未结算的 job 标 `failed`（detail: interrupted...）。
- **跨会话徽标**：新增 `_goose/unstable/background-jobs/list-all` 请求；`SessionListView` 在会话卡上显示运行中
  后台任务数（`sessions.backgroundJobsBadge`），同一 `goose:background-jobs-updated` 事件驱动。
- 新增测试：`shell_timeout_promotes_to_background_job`。

### 第三轮：不留残留后台（2026-12-20）

- **会话释放即取消**：`StateMachineServices::release()`（会话关闭/驱逐/删除的公共出口）调 `registry().cancel_session_jobs(session_id)`：
  该 session 所有 running/stopping 的 job 置 `stopping` 并 cancel token，shell driver 随即 `process.kill()` 并 settle `killed`
  （detail `owner session closed`）。`SessionManager::delete_session()` 还会 `remove_session_jobs()` 清掉该会话的记录。
- **记录有界**：每 session 最多保留 `MAX_RETAINED_JOBS_PER_SESSION = 100` 条 job 记录（超出优先丢最老的已结算项，同时清 model cursor），
  防止长期大量跑后台任务导致内存/`background_jobs.json` 无限增长。
- **进程级兜底**：shell 子进程本来就在 Windows JobObject（`KILL_ON_JOB_CLOSE`）里，engine 被硬杀时子进程随句柄关闭一同终止。
