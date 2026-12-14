# Crane 多 Agent 并行优化方案 v2（照搬 MCO 成熟做法）

> 依据：MCO 官方 workflows.md + cli.md（v0.1.x 运行时契约）已读透；
> Crane 引擎 summon/subagent/ACP 能力已核实；用户本机 AtomCode / OpenCode 实测可用。
> 用户场景：代码审查、架构分析、方案对比、小模块协作式编写、多任务并行降等待。
> 指导原则（用户原话）：**"具体要看 MCO 是怎么安排的，要用人家成熟的做法。"**
> → 本方案先把 MCO 的设计抽象出来，再逐条映射到 Crane 底座，不另发明轮子。

---

## 一、MCO 的成熟设计（照抄对象）

MCO 把"多 Agent 并行"抽象成一套**invocation 运行时**，核心不是黑科技，而是几条硬设计：

### 1. 一个 invocation 模型（最小工作单元）
- `--agent [alias=]provider:model`：一个 alias = 一次独立 invocation（可同 provider 多模型）。
- 每个 invocation 独立记录 `status / output / error / exit_code / usage / stderr`。
- **一个失败不吞**：partial 结果仍保留成功答案 + 显式失败记录（exit 0=complete / 1=partial / 2=failed）。

### 2. 五种编排形态（对应不同场景）
| 形态 | MCO 参数 | 适合 | 机理 |
|---|---|---|---|
| **并行扇出** | 默认（多 `--agent`） | 多视角审查 / 方案对比 / 多任务降等待 | 同时跑，wait-all |
| **分工不重叠** | `--target-paths` + `--divide files\|dimensions` | 小模块协作式编写 / 大代码库审查 | 按路径/维度轮转分配，避免写冲突 |
| **串行链** | `--chain` | 分阶段加工 | 下阶段读上阶段完整 Markdown（经 manifest） |
| **交叉挑战** | `--debate` | 方案对比、找盲点 | 只读阶段，互相挑战前序答案 |
| **共识汇总** | `--synthesize --synth-provider` | 综合结论 | 一个 provider 汇总 run+debate 原始记录 |

### 3. 三条铁律（照抄，别违反）
- **只编排不臆断**：原样返回每个 agent 的原始答案，不从自然语言里推断 finding/严重度/共识。
- **分工靠显式 scope**：并行写必须由调用方划成不重叠路径（MCO 不建 worktree、不禁止并行写，只提示冲突）。
- **权限三档**：`read_only`（review 默认）/ `write`（run 默认）/ `yolo`（显式）。

### 4. 产物与流
- `<task-id>/result.md`（汇总）+ `run.json`（只放运行元数据）+ 每 invocation 原始 `.md`。
- `--stream jsonl` / `--json` 机器消费；`--stream live` 人看。进度写 stderr，stdout 只放协议。

---

## 二、映射到 Crane 现有底座（能照搬多少）

| MCO 能力 | Crane 现成件 | 映射方式 | 差距 |
|---|---|---|---|
| invocation（provider:model） | ACP provider + `summon::DelegateParams{provider,model}` | delegate 时指定 provider/model，等价 `--agent` | 无 |
| 并行扇出 | `SubagentOperation`，`GOOSE_MAX_CONCURRENT_SUBAGENTS`（默认 5） | 主 agent 一次发多个 delegate | 无 |
| 分工不重叠 | summon `DelegateParams.working_dir` + 各子会话独立 | 每个子 agent 指定 `working_dir`/`target-paths`（需 recipe 约定） | 需在 Recipe 里显式写 scope |
| 串行链 | 一次 delegate 可 `resume`/多轮；或 recipe 链 | 分阶段用多个 delegate + 上阶段输出传下阶段 | 无 manifest 自动传递，需约定 |
| 交叉挑战 / 共识 | delegate 子 agent 之间通过主 agent 汇总 | 主 agent 收齐答案 → 再 delegate 一个"汇总 agent" | 需在 Recipe 层编排 |
| 失败不吞 | 子会话独立，单个失败不影响其他 | 已有（子 agent 会话隔离） | 无 |
| 权限三档 | crane 的 `GooseMode`（approve/smart_approve/auto 等） | Recipe `settings.goose_mode` | 概念可对齐 |
| 结构化 review | **AtomCode `review --json`** 直接产出 findings | 见模块 A3 | MCO 新版已移除结构化，我们反而可用 AtomCode 补上 |

**结论：MCO 的"并行扇出 + 分工 + 汇总"主干，Crane 用 summon 就能照搬；chain/debate 在 Recipe 层组合；结构化 findings 用 AtomCode review 补强，甚至比新版 MCO 更强。**

---

## 三、三家的接入形态（本机实测）

| 工具 | 实测 | 接入方式 | 权限映射 |
|---|---|---|---|
| **AtomCode** v5.2.10 已登录 | `-p --output-format jsonl` / `review --json` / `--provider --model` | **CLI-wrapper provider**（spawn，解析 jsonl）；review 走 `atomcode review --json` | 默认无 `-y`；yolo 才加 `-y` |
| **OpenCode** 桌面版带 `opencode-cli.exe` v2.4.2 | `acp / run / auth / models` | **ACP provider**（照 `pi_acp.rs`，`args:["acp"]`） | ACP config option: plan/build/auto |
| **CodeBuddy** 桌面端 | 命令行未在 PATH | 需下载/定位 CLI，扫码登录；先 `codebuddy --help` 验无头 | 待定 |

> 注：CodeBuddy 桌面端可自装 CLI（`@tencent-ai/codebuddy-code`），登录扫码。**先验证无头能力再决定 wrapper 形态。**

---

## 四、按用户场景的编排配方（照 MCO 形态）

### 场景 1：代码审查（多视角）→ MCO「并行扇出」
- 主 agent → 并行 delegate 给 AtomCode / OpenCode / CodeBuddy（read_only）；
- AtomCode 用 `review --json` 直接产结构化 findings；其余原样收答案；
- 主 agent 汇总：各路 findings 并列（**不做语义去重**，照 MCO 铁律保留原始）。
- 收益：单 agent 漏的 bug，另一路可能抓到。

### 场景 2：架构分析 / 方案对比 → MCO「并行 + 可选 debate/synthesize」
- 第一轮：3 个 agent 独立分析同一架构（`--perspectives-json` 式各给侧重点）；
- 可选第二轮：`debate`——让各 agent 读彼此答案互相挑战；
- `synthesize`——一个 agent 汇总共识/分歧/建议。

### 场景 3：小模块协作式编写 → MCO「分工不重叠」
- 主 agent 把任务拆成**不重叠的文件/目录**，每个子 agent `--target-paths` 只改自己的；
- 关键：**划清 ownership，避免并行写冲突**（这是 MCO 反复强调的）。
- 每子任务独立 task-id，汇总时按子任务列结果。

### 场景 4：多任务并行降等待 → MCO「并行扇出」跨任务
- 不同需求的多个任务同时扇出（各自 target-paths），总耗时≈最慢那个。

---

## 五、落地交付清单

### 阶段 P0（零引擎改动，立刻可做）
1. `bundled-extensions.json` 加 `tutorial`（引擎已有）。
2. 连通性 spike：
   - `atomcode -p "ping" --output-format jsonl`（确认 jsonl 可解析）
   - `opencode-cli.exe acp`（确认能起 ACP）
   - 记录 CodeBuddy CLI 是否可装/有无无头。

### 阶段 P1（引擎小改）
3. `providers/atomcode.rs`（CLI-wrapper，jsonl 解析）
4. `providers/opencode_acp.rs`（ACP，照 pi_acp.rs）
5. 注册进 `init.rs`；`engine:build` + `engine:check`
6. **Recipe / Agent 模板**（这是"照 MCO 编排"的载体）：
   - `review-squad.yaml`（并行审查小队）
   - `arch-compare.yaml`（架构/方案对比 + 可选 synthesize）
   - `collab-modules.yaml`（分工协作编写）
   - 对应 agent 定义 `.md`（summon 的 SourceType::Agent，含 name/description/model）

### 阶段 P2
7. CodeBuddy wrapper（视无头验证结果）
8. git / fetch MCP 内置（rust-rmcp）

### 阶段 P3（谨慎）
9. 纯 GUI（WorkBuddy 等）UIAutomation 桥——非必需，暂不排期。

---

## 六、要遵守的"不臆断"原则（从 MCO 学来）
- 汇总层**只展示每个 agent 的原始答案 + 运行状态**，不让模型"猜"共识。
- 若要"共识/分歧/建议"，那是一个**显式的 synthesize 阶段**（一个 agent 读原始答案后写），而不是编排层偷偷推断。
- 每个子任务有独立 id、独立状态，失败显式记录，不静默丢弃。

---

## 七、需要用户确认
1. **CodeBuddy**：由我这边引导你装 CLI 并扫码登录，还是你先给 `codebuddy --help`（确认无头参数）？MCO 的做法是"调用方先展示团队让用户确认"——我也会先给你看解析出的 agent 团队再执行。
2. **Recipe 模板**先做哪个场景？（建议先 `review-squad`，最通用、可立刻验证并行价值）
3. 是否要我按此方案**开始 P0**（暴露 tutorial + 三个连通性 spike）？
