# 多 CLI Agent 并行 + 桌面端当 CLI：Crane 可行性与路径（结论版）

> 用户目标（已确认）：**让多个 CLI agent 并行干活**（对标 MCO），且**尽量把桌面端也纳入驱动**。
> 线索：用户记得有个"any-cli / anything-cli"类工具，能把任意桌面端当 CLI 操作。

## 一、先回到 MCO，看它到底怎么"并行干活"（这是我们要对标的内核）

读 MCO 的 `docs/reference/providers.md`，它的架构其实很简单：

- 12 个内置 provider = **12 个 CLI 命令**：`claude` / `codex` / `gemini` / `opencode` / `qwen` /
  `copilot` / `hermes` / `pi` / `grok` / `cursor` / `agy` / `kimi`。
- 每个 provider 的"适配器"= **检测该 CLI 是否存在 + 用它的原生参数跑无头模式 + 抓 stdout**。
- 并行 = 同时起多个 CLI 子进程，wait-all，汇总各自原始输出。
- 统一权限三档 `read_only / write / yolo`，映射到各 CLI 的原生开关。
- **MCO 的 provider 列表里没有 workbuddy / codebuddy / atomcode，也没有任何桌面端。**
  所以 MCO 本身也解决不了你的四家国产工具——它只覆盖"有成熟 CLI 的国外工具"。

**重要推论**：MCO 的核心不是"黑科技"，而是"把 N 个 CLI 的调用统一成可控子进程"。Crane
引擎里已经有更原生的等价物（ACP provider + summon 并发子 agent），见下。

## 二、Crane 侧的真实底座（已查证）

| 能力 | Crane 现状 | 位置 |
|---|---|---|
| 拉起 CLI 当 agent（自带工具循环） | ✅ ACP provider 通用模式 | `providers/pi_acp.rs`（`command`+`args`→`AcpProvider`） |
| 多 agent 并发 | ✅ `SubagentOperation` 默认并发 5 | `state_machine_builder.rs:206` |
| 每子任务指定 provider/model | ✅ `DelegateParams{provider,model}` | `summon.rs` |
| 驱动**桌面应用** | ❌ Windows 无底座 | `computercontroller.computer_control` 依赖 peekaboo，**仅 macOS** |

**所以：**
- "多 CLI 并行"——引擎有现成机制，**只要那个工具能当 ACP/CLI 接**。
- "桌面端当 CLI"——Windows 上 **Crane 没有现成能力**，这是真正的新建部分。

## 三、那个 "any-*cli" 工具：原理可复述，名称待锁定

我在本机检索条件下（web_search 余额不可用、DuckDuckGo 验证码、npm Cloudflare、GitHub 搜索 SPA 反爬）
**没能精确锁定该仓库名**（试过 `any-cli/any-cli`、`anything-cli/anything-cli`，均 404）。
但**这类工具的技术路线是清楚的，一共三条，可按需自建**：

| 路线 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| **A. 无障碍/AX 树桥接** | 读目标应用的 accessibility tree，暴露成 CLI/工具 | 结构化、较稳 | 各 OS API 不同，Windows 要 UIAutomation |
| **B. 截图 + computer-use** | 截屏 → 视觉模型给坐标 → 模拟点击/输入 | 通用、不挑应用 | 慢、贵、不稳，适合兜底 |
| **C. 应用自带接口/插件桥** | 用应用自己的本地 API/插件/MCP 暴露能力 | 最稳最快 | 依赖该应用提供接口 |

MCO 和常见"any-app-as-cli"基本都是 **A 或 B**：把桌面 UI 抽象成"一串可调用的命令/动作"。

## 四、给你的两条可行路线（按你的目标拆分）

### 路线 1：先把"有 CLI/ACP 的"并行跑起来（对标 MCO，改动小）
- **OpenCode**：官方 `opencode acp`，照 `pi_acp.rs` 加一个 `OpencodeAcpProvider`
  （`command:"opencode"`, `args:["acp"]`），注册后即是一个 provider，可进 summon 并行。
- **CodeBuddy Code**：是 CLI（`codebuddy`，支持管道/MCP），先 `codebuddy --help` 确认有无
  `-p/--headless/--output-format`；有则写一个 CLI-wrapper provider（读 stdout）。
- 结果：这两个进入 summon，与任意其他 provider 组成"并行小队"，这就是 MCO 式效果，
  且**不需要引入 MCO 这个 Python 依赖**。

### 路线 2：桌面端当 agent（WorkBuddy / AtomCode / 其他 GUI），需自建桥接
Windows 上 Crane 没有现成底座，要新建一个 **`desktop-agent` 桥**（相当于自研"any-app-cli"）：
- 外壳：一个 stdio MCP server 或 ACP agent 进程；
- 底层用 **Windows UIAutomation（AX 路线）** 优先，截图+坐标（computer-use 路线）兜底；
- 暴露工具：`list_windows / focus / click(path) / type / read_text / screenshot / ...`；
- 每台"桌面 agent"= 这个桥 + 一个目标窗口/会话；
- 再接进 summon 与 CLI agent 一起并行。
- 这是**真正的增量开发**（参考 `peekaboo` 的 macOS 思路翻译到 Windows UIAutomation），
  工作量远大于路线 1。建议先出 spike 验证 UIAutomation 能否稳定读/写一个目标应用。

## 五、一句话回答

1. **MCO 做得好的是"多 CLI 子进程并行 + 汇总"，这个内核 Crane 引擎已有更原生的等价物
   （ACP provider + summon 并发子 agent）。** 对能当 CLI/ACP 的工具（OpenCode、CodeBuddy），
   我们照 `pi_acp.rs` 加 provider 就能实现 MCO 式并行，不用装 MCO。
2. **MCO 本身不支持 workbuddy/codebuddy/atomcode，也不支持桌面端**，所以它解决不了你的完整诉求。
3. **"把桌面端当 CLI"在 Windows 上 Crane 没有现成能力**（现成的 computercontrol 只在 macOS 生效）。
   那个你记得的 any-*cli 工具的方向（UI 抽象成可调用动作）是对的，但要落地得自建
   Windows UIAutomation 桥——这是本项目的新增量，不是"接一个现成扩展"。

## 六、需要你拍板
- 若接受"先跑有 CLI 的"（OpenCode / CodeBuddy），我可以直接写第一个 ACP/CLI provider 的代码骨架。
- 若要"桌面端也纳入"，我先做一个 Windows UIAutomation 的最小 spike（读一个目标应用的控件树），
  验证可行后再谈编排集成。
- 方便的话，把你记得的那个 any-*cli 的链接或截图发我，我据此核对它的具体实现，避免我们重复造轮子。
