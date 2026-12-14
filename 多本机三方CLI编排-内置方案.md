# 多本机三方 CLI 并行编排 — Crane 能否自己内置（修正版）

> 前两轮我跑偏了：先讲 MCO 包壳，又去讲 tutorial/git/fetch 这类通用 MCP 扩展，
> 都没对准你要的"**操作多台本机第三方 CLI**"。这轮把问题拉回来，结论反而更干净。

## 一、你要的能力，到底是什么

MCO 做的事，剥掉 CLI 外壳，本质是：
> 一个主 agent，把同一个任务**并行分发给本机多个第三方 CLI Agent（claude / codex / gemini / …），
> 每个用各自不同的 provider，收集各自原始输出，汇总对比。**

- 关键 1：能拉起本机第三方 CLI（不是调云 API）。
- 关键 2：能**并行**、每个子任务**独立指定 provider/model**。
- 关键 3：主 agent 收集结果做汇总。

## 二、结论先行：Crane 引擎里已经原生具备，不用 MCO

我查了 `engine/goose`，两个现成底座直接对应上面三点：

### 1）本机第三方 CLI 已经是"一等公民" provider
`crates/goose/src/providers/` 下直接就有这些实现，都是 **spawn 本机 CLI 子进程**：
- `claude_code.rs` → `Command::new("claude")`（`CLAUDE_CODE_COMMAND` 默认 `"claude"`，
  见 `config/base.rs:1321`）
- `gemini_cli.rs`（`gemini-cli`）
- `codex.rs` / `codex_acp.rs`、`chatgpt_codex.rs`
- `copilot_acp.rs`、`pi_acp.rs`、`cursor_agent.rs`、`kimicode.rs`、`muse_code_def.rs`

也就是说"MCO 要适配的 12 个 provider"，Crane 大部分**已经是原生 provider**，
不用像 MCO 那样写 detect/run/poll/cancel 适配器。

### 2）引擎已有 `summon`/`subagent` 机制，且能**按子任务指定 provider/model**
- `crates/goose/src/agents/platform_extensions/summon.rs`：
  `DelegateParams` 含 `provider`、`model`、`instructions`、`max_turns`、`working_dir`、`resume` —— 
  **这正是 MCO `--agent name=provider:model` 的语义。**
- `crates/goose/src/agents/subagent_handler.rs`：前台子 agent 运行、结果回传父会话。
- `crates/goose/src/agents/state_machine_builder.rs:206`：
  `SubagentOperation::new(...).with_max_concurrency(GOOSE_MAX_CONCURRENT_SUBAGENTS)`
  **默认 5** —— 就是"多 CLI 并行"的并发闸门。
- 桌面层已透传 `subagent_session_id`（`apps/desktop/src/acp/adapter/tools.ts:344`），
  UI 侧能看到子 agent 的会话。

## 三、和 MCO 的逐项对照

| 能力 | MCO | Crane 引擎现状 |
|---|---|---|
| 拉起本机第三方 CLI | 自己实现适配器 | ✅ 已是原生 provider（claude-code/codex/gemini-cli/…） |
| 每子任务指定 provider+model | `--agent name=p:m` | ✅ summon `DelegateParams{provider,model}` |
| 并行执行 | wait-all 扇出 | ✅ `max_concurrency` 默认 5 |
| 收集原始输出汇总 | JSON/JSONL/MD | ✅ 子 agent 结果回传父会话 + final_output |
| 结构化 review / SARIF / CI | 有 | ❌ 没有，但这属上层编排，可另做 |

**结论：MCO 的核心价值（多 CLI 并行 + 每任务指定 provider）在 Crane 里是"引擎已内置"，
根本不需要像上一轮说的那样写 MCP 包壳去调 MCO。真正缺的只是"把 summon 用得顺手的那层体验"。**

## 四、那"自己内置"具体该做什么

不是接 MCO，而是**基于已有 summon/subagent 做编排层**。三档，从轻到重：

### 档 1：零引擎改动 —— 做成 Recipe / Agent 定义
- summon 的 `source` 支持 recipe / subrecipe / agent（`.md` frontmatter 定义 name/description/model，
  见 summon.rs `parse_agent_content`）。
- 我们可以内置一组"审查小队"的 agent 定义 + 一个 recipe：主 agent 收到任务 → `delegate` 给
  `claude-code`、`codex`、`gemini-cli` 各一个子 agent（不同 provider）→ 汇总。
- 成本：几个 `.md`/recipe 文件 + 文档。**不改 Rust、不改前端架构。**
- 这是最快验证"多本机 CLI 并行"在 Crane 里可行的方式。

### 档 2：轻改 —— 前端加"多 Agent 团队"入口
- 在设置/会话里加一个"团队"概念：勾选参与并行的 provider（claude-code/codex/gemini…）+ 各自模型，
  一键把当前任务扇出成多子 agent，结果并排展示（正好复用 chatrecall 的对比展示思路）。
- 依赖 summon 的 provider/model 参数，前端只是可视化 + 透传。

### 档 3：重改 —— 内置"review/synthesize"结构化编排
- 如果要对齐 MCO 的 `mco review`（findings 去重、SARIF、共识总结），
  这属**上层编排逻辑**，在引擎里加一个编排 operation 或在桌面侧实现，是真正的增量开发。
- 工作量最大，建议前两档验证价值后再评估。

## 五、给个明确判断

1. **"操作多台本机第三方 CLI 并行"——Crane 已经能，且不用 MCO。**
   引擎自带 CLI provider + summon 多子 agent（可指定 provider/model、默认并发 5）。
2. **该做的不是"内置 MCO"，而是"把现有 summon 能力包装成好用的多 agent 团队入口"**，
   从 Recipe/Agent 定义（档 1）开始验证，最小成本。
3. **MCO 唯一还有增量价值的地方**是它的结构化 review 输出（findings 去重/SARIF/CI），
   那部分若有需要，可参考其 JSON 契约在自家编排层实现，而不是引入 MCO 这个 Python 依赖。

## 六、我建议的下一步（可立刻做，零风险）

写一个最小的"三 CLI 并行审查" recipe + 对应 agent 定义（claude-code / codex / gemini-cli），
放进仓库里作为可导入的模板，在本机跑一次验证 dev 环境能否真正并行扇出。
这不改引擎、不改前端，纯粹验证能力边界。

> 注：需要你确认——本机是否装了 `claude` / `codex` / `gemini` 这三个 CLI？
> 没装的话档 1 只能验证单 provider 通路，多 CLI 并行的实测要等你装好才能做。
