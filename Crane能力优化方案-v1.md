# Crane 能力优化方案（多 CLI agent 并行 + MCP 扩展）

> 版本：v1（2026-12-14）
> 覆盖：① 本机多 CLI agent 并行（opencode / atomcode / codebuddy）② MCP 扩展补强（git / fetch 等）
> ③ 桌面端纳入策略 ④ 优先级与排期建议
> 所有"已核实"项均来自本仓库源码或本机实测；"待验证"项明确标注。

---

## 0. 本机实测结论（决定方案的硬事实）

在用户机器上实测（`Get-Command` + 目录探测）：

| 工具 | 实测发现 | 结论 |
|---|---|---|
| **OpenCode** | 装的是**桌面版** `Local\Programs\ai.opencode.desktop\OpenCode.exe`，但自带 **`resources\opencode-cli.exe`**，版本 **opencode v2.4.2**，`--help` 确认支持 `acp / run / auth / models / mcp / serve / session` 等子命令 | ✅ **可通过 `opencode-cli.exe acp` 接入**（无需 PATH 里的 `opencode`） |
| **AtomCode** | `Local\AtomCode\atomcode.exe`，**完整的终端 AI 编程 CLI（v5.2.10）**，已登录；`--help` 确认支持 `-p/--output-format text|jsonl/--provider/--model/review --json/--task/--resume/--ephemeral` 等 | ✅ **最适合并行编排**：有 `-p` 无头 + `--output-format jsonl` + `review --json` 结构化审查 + 每调用 `--provider/--model`，可 CLI-wrapper 接入 |
| **CodeBuddy** | `Get-Command codebuddy` **未在 PATH**；未在常见目录找到 | ❓ 需用户确认安装位置与无头参数（`codebuddy --help`），本轮**未能实测** |

> 注：`crane-engine` 命令也不在 PATH（正常，它是 `apps/desktop/src/bin/crane-engine.exe`，由 dev 启动加载）。

---

## 1. 模块 A：多 CLI Agent 并行（对标 MCO）

### 1.1 目标与原理
主 agent 把同一任务**并行分发给 N 个本机 agent**（不同 CLI / 不同模型），各自交付原始结果，汇总对比。
MCO 的内核就是"检测 CLI + 无头调用 + wait-all 汇总"；**Crane 引擎已有更原生的等价底座**：

| 能力 | Crane 现成实现 | 位置 |
|---|---|---|
| CLI 当 agent（自带工具循环） | ACP provider 通用模式 | `providers/pi_acp.rs`（`command`+`args`→`AcpProvider`，`RUNS_OWN_TOOL_LOOP=true`） |
| 多 agent 并发 | `SubagentOperation`，`max_concurrency` 默认 5 | `state_machine_builder.rs:206` |
| 每子任务指定 provider/model | `DelegateParams{provider,model}` | `summon.rs` |
| 子会话回传父会话 | `subagent_session_id` 透传 | `acp/adapter/tools.ts:344` |

**判断：不引入 MCO、不引入 CLI Anything 运行时，用现有 ACP provider + summon 即可实现 MCO 式并行。**

### 1.2 接入分级（按每家形态）

#### ✅ A1. OpenCode —— 最干净，直连 ACP（第一优先）
- 目标命令：`<OpenCode安装>\resources\opencode-cli.exe acp`
- 做法：照 `pi_acp.rs` 新增 `providers/opencode_acp.rs`：
  - `ProviderDescriptor`：name `opencode-acp`，setup 提示"需安装 OpenCode 桌面版/CLI 并 `opencode auth login`"
  - `AcpProviderConfig { command: <解析到的 opencode-cli.exe>, args: ["acp"], work_dir, ... }`
  - `RUNS_OWN_TOOL_LOOP = true`，`SESSION_BOUND = true`
  - 命令解析：优先 `SearchPaths` 找 `opencode`，找不到再回退到桌面版 `resources/opencode-cli.exe`（需在 Windows 上写死探测逻辑）
- 权限映射：Crane `read_only/write/yolo` → OpenCode 的 plan/build/auto（OpenCode ACP 支持 config option）
- 收益：接入后即可进 summon 并行，与任意其他 provider 组队。
- 风险：低。依赖用户 `opencode auth login` 已登录。

#### ❓ A2. CodeBuddy —— 需先验证无头模式（第三优先）
- CodeBuddy Code 是 AI CLI（`@tencent-ai/codebuddy-code`，命令 `codebuddy`），支持管道与 MCP。
- **待验证**：是否有 `-p/--print/--headless/--output-format json` 之类非交互输出。
  - 有 → 写一个 **CLI-wrapper provider**（spawn `codebuddy ...`，读 stdout JSON）。
  - 无 → 只能当交互式工具，不适合被 summon 程序化驱动。
- 行动：用户本机跑 `codebuddy --help`（若命令不在 PATH，先确认安装路径），把输出给我即可定方案。

#### ✅ A3. AtomCode —— 并列第一优先，CLI-wrapper 接入（强）
实测 `atomcode.exe v5.2.10` 是完整终端 CLI 且已登录，能力足以直接当"参战 agent"：
- **通用无头**：`atomcode -p "<prompt>" --output-format jsonl`（JSON Lines，机器可消费）
- **结构化审查**：`atomcode review --json [--base <ref>|--staged|--pr <n>|--diff-file -]` → 结构化 findings
- **每调用指定模型**：`--provider <name> --model <id>`（对标 MCO 的 `--agent name=p:m`）
- **运行时保险丝**：`--max-rounds / --max-duration / --stream-timeout`（编排时必须设）
- **可换任务**：`--task <text>`（不止 review，可做问答/摘要）
- 接入方式：写一个 **CLI-wrapper provider**（`AtomCodeProvider`），spawn `atomcode -p ... --output-format jsonl`，
  解析 jsonl；或直接在 Recipe / MCP tool 里调用 `atomcode review --json`。
- 权限映射：默认无 `-y`（每次都走审批）；`yolo` 才加 `-y --dangerously-skip-permissions`。
- 风险：低。注意它输出前会打印一段 "Console code pages…" 提示到 stderr/stdout，wrapper 需按 jsonl 行筛选解析。

### 1.3 交付物（模块 A）
1. `providers/opencode_acp.rs`（新增，ACP provider）
2. `providers/mod.rs` / `init.rs` 注册（`register_with_inventory` 或 `register`）
3. 一个"审查小队" **Agent 定义 + Recipe**（summon 用）：`agent: reviewer-a(provider=opencode-acp)`, `reviewer-b(provider=<内置>)` 并行 → 汇总
4. 引擎重编 + `pnpm --dir apps/desktop run engine:check`
5. 文档：如何在设置里启用、如何发起并行审查

---

## 2. 模块 B：MCP 扩展补强（git / fetch 等）

### 2.1 现状（已核实）
- Crane 扩展位 = goose 原生 MCP，配置类型仅 `builtin / platform / stdio / streamable_http`
  （`apps/goose-acp-client/src/generated/types.gen.ts:1674`）。
- 现有 bundled：`developer / computercontroller / autovisualiser / memory / chatrecall`
  （`apps/desktop/src/bundled-extensions.json`）。
- **引擎已编译 `bundled-mcp` feature**（`goose.lock.json`），内含 `autovisualiser / computercontroller /
  document-tools / memory / tutorial`；但 **`tutorial` 未在 bundled-extensions.json 暴露** → 白捡项。
- 官方 reference servers（`github.com/modelcontextprotocol/servers`）适合内置的是 **git / fetch** 等
  本地、无凭据、轻量者。goose 上游已关闭 `servers.json` 第三方收录，改走官方 Registry。

### 2.2 优化项与优先级

| 项 | 做法 | 成本 | 优先级 |
|---|---|---|---|
| **B1. 暴露 tutorial** | `bundled-extensions.json` 加一条 `builtin`（server 已在引擎里） | 极低（一条 JSON + 手测） | P0 |
| **B2. 内置 git** | 用 Rust `rmcp`（引擎同栈）写 `git-tools` builtin，或包 `mcp-server-git` 为单二进制走 `stdio` bundled | 中 | P1 |
| **B3. 内置 fetch** | 同上，写/包 fetch server（网页转 Markdown） | 中 | P1 |
| **B4. 自定义模型 provider（A 类）** | `custom_providers/<name>.json`（`engine: openai` + base_url + api_key_env），接 workbuddy/atomcode 等 OpenAI 兼容端点 | 低 | P1（多数已在用） |
| **B5. 不碰** | 云服务类、需登录/API key、与自有 memory 重叠者 | — | 不一 |

### 2.3 git / fetch 具体形态（推荐 rust-rmcp builtin）
- 在 `engine/goose/crates/goose-mcp` 新增 `git_tools` 模块，实现 `list_dir / read_file / grep /
  git_status / git_log / git_diff / git_commit` 等只读优先工具；
- 加 feature（如 `git-tools`），纳入 `bundled-mcp`；在 `lib.rs` 的 `BUILTIN_EXTENSIONS` 注册；
- `bundled-extensions.json` 加 `{"type":"builtin","name":"git-tools", ...}`；
- 权限：默认 `read_only`，写操作（commit）需显式授权。
- 备选（更快但多一个二进制）：把官方 `mcp-server-git`（Python）用 PyInstaller 打成
  `crane-git-mcp.exe`，以 `type:"stdio"` bundled 分发，和 `googledrive-mcp` 同构。

---

## 3. 模块 C：桌面端（AtomCode / WorkBuddy 等闭源 GUI）纳入并行

### 3.1 现实约束
- CLI Anything（HKUDS）**不适用**：它是"给有源码的软件生成 CLI"的代码生成器，需源码 + 真实软件后端；
  闭源桌面端只有编译产物，官方明说质量大幅下降。
- Crane 在 Windows **无现成 GUI 自动化底座**（`computercontrol` 的 `computer_control` 依赖 peekaboo，仅 macOS）。

### 3.2 若要做，只能自建（新立项）
- 做一个 `desktop-agent` 桥：stdio MCP/ACP 进程，底层 **Windows UIAutomation（首选）/ 截图+computer-use（兜底）**；
- 暴露 `list_windows / focus / read_text / click(path) / type / screenshot`；
- 每台"桌面 agent" = 桥 + 目标窗口；接进 summon 与 CLI agent 一起并行。
- **建议**：先做 spike（读一个目标应用的控件树），验证稳定性再谈集成。当前**不建议排期**。

---

## 4. 执行优先级与排期建议

| 阶段 | 内容 | 依赖 | 风险 |
|---|---|---|---|
| **P0** | 暴露 `tutorial`；`opencode acp` 连通性 spike；`atomcode -p ... --output-format jsonl` 连通性 spike | 无（用户已装 OpenCode / AtomCode 且已登录） | 极低 |
| **P1** | 实现 `opencode_acp` provider（ACP）+ `AtomCodeProvider`（CLI-wrapper，jsonl） | P0 spike 通过 | 中（需重编引擎） |
| **P1** | 一个"并行审查小队" Agent 定义 + Recipe：AtomCode(`review --json`) + OpenCode + 任一内置 provider 并行 → 汇总 | P1 provider 就绪 | 中 |
| **P1** | 内置 `git`（rust builtin 或 stdio 二进制）；随后 `fetch` | 无 | 中 |
| **P1** | `custom_providers` 接入 workbuddy/atomcode 等 OpenAI 兼容端点（模型层，与 CLI 层并存） | 网关信息 | 低 |
| **P2** | CodeBuddy 无头验证 → CLI-wrapper provider | 用户提供 `codebuddy --help` | 中 |
| **P3** | 桌面端 UIAutomation 桥 spike（仅当确需 WorkBuddy 等纯 GUI 应用） | 立项 | 高 |

---

## 5. 需要用户提供 / 确认的输入

1. **CodeBuddy**：安装路径 + `codebuddy --help` 输出（确认无头模式）；或说明是桌面版还是 CLI。
2. **OpenCode 登录**：是否已 `opencode auth login`（用桌面版登录即可）。
3. **目标场景**：并行主要用来做什么（代码审查 / 架构分析 / 方案对比 / 实现），决定 Recipe 模板。
4. **桌面端**：AtomCode/WorkBuddy 是否必须纳入并行，还是只当模型供给即可（决定是否启动模块 C）。

---

## 6. 一句话总结
- **多 CLI 并行**：
  - **AtomCode**（v5.2.10，已登录）是**最强候选**——`-p --output-format jsonl` 无头 + `review --json` 结构化审查 +
    `--provider/--model` 每调用指定模型，写个 CLI-wrapper provider 即可当"参战 agent"。
  - **OpenCode** 用桌面版自带的 `opencode-cli.exe acp`，照 `pi_acp.rs` 加 ACP provider。
  - **CodeBuddy** 待验无头。
  - 三者都纳入后，由 summon 并发（默认 5）编排——**不需要 MCO / CLI Anything**。
- **MCP 补强**：`tutorial` 白捡（引擎已有）；`git`、`fetch` 用 rust-rmcp 内置；模型类走 `custom_providers`。
- **桌面端（纯 GUI，如 WorkBuddy）**：CLI Anything 不适用，只能自建 Windows UIAutomation 桥，建议先 spike、暂不排期。
