# CLI Anything（HKUDS/CLI-Anything）核实结论 + 对 Crane 多 CLI 并行的落地方案

> 用户指认的工具：**CLI Anything**，https://clianything.org/zh ，仓库 HKUDS/CLI-Anything
> （港大数据智能实验室 HKUDS，Apache-2.0，2k+ stars，2461 测试）。本轮读其 README 与 HARNESS.md 核实。

## 一、CLI Anything 到底是什么（别被宣传语误导）

官网口号是"一条命令让任何软件支持 AI 智能体"，但读 HARNESS.md 的技术实质是：

**它是一个"给有源码的软件生成 CLI 封装"的代码生成流水线（7 阶段）**：
1. 分析源码，把 GUI 动作映射到后端 API；
2. 设计命令组/状态模型；
3. 用 Click 实现 CLI（带 REPL + `--json` + undo/redo）；
4. 规划测试 → 5. 写测试 → 6. 文档 → 7. `pip install -e .` 发布到 PATH。
生成的产物是 `cli-anything-<软件>` 这样的**标准 Python CLI 包**，后端 subprocess 调用**真实软件的无头/脚本接口**。

关键设计原则（HARNESS.md 硬规则）：
- **"Use the real software — don't reimplement it"**：必须调用真实软件本体渲染
  （`libreoffice --headless`、`blender --background`、`gimp -i -b`、`inkscape --actions`、`melt`…）。
- **"No graceful degradation"**：目标软件没装，测试直接 fail，不允许退化成玩具实现。

## 二、它的三个硬约束（决定它能不能解决我们的问题）

| 约束 | 原文依据 | 对我们的影响 |
|---|---|---|
| **必须有目标软件源码** | Phase 1 "Analyze source code"；Limitations "Relies on available source code" | 闭源桌面端（WorkBuddy/AtomCode 只有编译产物）**做不了** |
| **必须安装真实软件本体** | "The software is a required dependency, not optional" | 生成的是"控制本体的 CLI"，不是替代本体 |
| **依赖前沿大模型生成** | Limitations "Requires strong foundation models（Opus 4.6 / GPT-5.4…）" | 弱模型生成的 harness 需要大量人工修 |

**结论**：CLI Anything **不是**"把任意桌面端当 CLI 直接操作"的运行时工具；它需要**源码 + 真实软件后端**，
本质是"为开源软件批量造 CLI 接口"。对 workbuddy / codebuddy / atomcode 这种**闭源商业桌面/CLI**，
它的官方约束（需源码）意味着 **harness 质量会大幅下降，基本不适用**。

不过它有一个对我们**真实有用**的点：它生成的每个 CLI 都自带 `--json` 和 `--help`，
**天然适合被 agent 当子进程调用**——这正是"多 CLI 并行"里"一个 CLI agent"的标准形态。

## 三、和 MCO 的关系（两者其实是互补的两层）

- **MCO**：运行时编排层——并行拉起多个**已存在的** CLI，汇总结果。它不生成 CLI。
- **CLI Anything**：接口生成层——给**没 CLI 的软件**生成 CLI，之后这个 CLI 才能被 MCO/agent 调用。

即：**CLI Anything 造"能被调用的工具"，MCO 负责"并行调用这些工具"**。两者都不解决"闭源桌面端"。

## 四、回到 Crane：你要的"多 CLI agent 并行"怎么落地

参照 MCO 的内核 + Crane 引擎现有能力，路径非常清楚（前面已查证）：

```
目标：主 agent 把任务并行分发给 N 个本机 agent，各自用不同工具/模型，汇总。
Crane 现成底座：
  - ACP provider 通用模式  providers/pi_acp.rs（command+args → AcpProvider，RUNS_OWN_TOOL_LOOP）
  - 并发子 agent            SubagentOperation，max_concurrency 默认 5
  - 每子任务指定 provider/model  summon.rs DelegateParams{provider,model}
```

每个"参战 agent"只需要是下列之一：
1. **ACP CLI**：如 `opencode acp`（官方支持）→ 照 `pi_acp.rs` 加 provider，直接进 summon；✅ 最干净
2. **无头 CLI**：如 CodeBuddy Code 若支持 `codebuddy -p`/`--output-format json` → 包一个 CLI-wrapper provider；
3. **CLI Anything 生成的 CLI**：若某工具是**开源**的，可用 CLI Anything 造一个 `cli-anything-x`，再包成 provider/工具。

对**闭源桌面端（WorkBuddy/AtomCode）**：
- CLI Anything 帮不上（无源码）；
- Crane 在 Windows 也没有现成 GUI 自动化底座（computercontrol 仅 macOS）；
- 要纳入只能自建 **Windows UIAutomation / computer-use 桥**（= 自研 any-app-cli），工作量大、稳定性风险高。

## 五、给你的推荐落点

**分三步走，先摘低垂果实：**

**第 1 步（立即可做）——OpenCode 并行**
- OpenCode 有 `opencode acp`，照 `pi_acp.rs` 写 `OpencodeAcpProvider`，注册后即可被 summon 并行派生。
- 这已经能演示"MCO 式多 agent 并行"，且不引入 MCO/CLI Anything 依赖。
- 只需你本机装 `opencode` + 登录。

**第 2 步（低成本验证）——CodeBuddy 无头**
- 你本机跑 `codebuddy --help`，看有无 `-p/--print/--output-format`；
- 有 → 写 CLI-wrapper provider，与 OpenCode 一起进 summon 并行。

**第 3 步（真增量，谨慎）——闭源桌面端**
- 若确要 WorkBuddy/AtomCode 参与，评估自建 Windows UIAutomation 桥，先做 spike；
- CLI Anything 只适合"开源软件"，不适用于它们。

## 六、一句话总结

1. 你记的 **CLI Anything** 核实了：它是"**给有源码的软件生成 CLI 接口**"的代码生成器，
   **不是**"运行任意桌面端"的运行时；对闭源桌面端（WorkBuddy/AtomCode）因缺源码而不适用。
2. 它和 **MCO** 是互补两层：CLI Anything 造能用的 CLI，MCO 并行调用。
3. **你要的"多 CLI agent 并行"，在 Crane 里用现有 ACP provider + summon 并发就能实现**，
   先接 OpenCode 验证；闭源桌面端要自建 Windows 桥，属新立项。
