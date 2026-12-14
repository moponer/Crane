# 国内本机 Agent/CLI 接入 Crane 的真实情况（workbuddy / codebuddy / opencode / atomcode）

> 前提修正：用户没有 claude/codex/gemini 的账号，只有国内这几家。本轮摸清
> "goose 已支持 → 有没有对应应用方法"，并逐一给每家定性。

## 一、必须先分清两类"接入"，它们走的通道完全不同

Crane/goose 里，"用上某个第三方"有两条互不相干的路：

| 类别 | 是什么 | 接入通道 | 你能得到什么 |
|---|---|---|---|
| **A. 作为模型 provider** | 只用它的**模型能力**（HTTP 推理） | OpenAI/Anthropic/Ollama 兼容端点，走 `custom_providers/*.json` 或 ACP 网关 | 一个可选的模型，替代/补充默认模型 |
| **B. 作为 CLI Agent** | 让它的**整个 agent 去执行任务**（自己带工具、会话、权限） | ACP（`xxx acp`）或 CLI wrapper | 一个可被 Crane 驱动/编排的"干活的 agent" |

用户要的"操作多台本机三方 CLI"属于 **B 类**；但要注意：B 类前提是那个 CLI 支持无头/ACP 模式。

## 二、结论：这几家在我们项目里**已经在用**，只是走的是 A 类

我查了本仓库自己的配置，不是理论：
- `crane-cloud/config/models.production.json`：
  - `atomcode/Qwen4-35B-A3B`（vendor: Qwen，描述 "via AtomCode"）
  - 以及 `opencode-zen-free/big-pickle`、`free-pi/*` 等
- `apps/desktop/src/remote-host/README.md` 实测记录（2026-12-02）：
  - 真实引擎轮次就是用 **`workbuddy/hy4flash-free`** provider 跑通的
- `docs/notes/...context-injection*` 多处：`workbuddy/deepseek-v4.1-flash`、
  `workbuddy/hy4flash-free` 已是线上路由

**也就是说：workbuddy / atomcode / opencode-zen 的"模型能力"已经通过 magpie 网关
（OpenAI 兼容）接进来当 provider 用了。** 这是 A 类，已验证。

但这**不等于**"能把它们当作 CLI Agent 并行编排"（B 类）。用户要的是 B 类。

## 三、逐家定性

### 1) OpenCode（anomalyco/opencode）—— ★最可接 B 类
- 官方支持 `opencode acp`：作为标准 ACP agent 跑（newline-delimited JSON-RPC over stdio），
  已被 Zed 等 ACP 客户端采用。
- 也支持 `opencode run "..."` 无头执行、`opencode auth login` 管凭据。
- **Crane 有现成的 ACP provider 通用模式**：`providers/pi_acp.rs` 就是
  `AcpProviderConfig { command, args, ... }` 拉起一个 `xxx acp` CLI 当 provider。
  照抄这个模式，加一个 `opencode_acp` provider（`command: "opencode"`, `args: ["acp"]`）
  即可把它当 B 类接进来，且能进 summon 多 agent 编排。
- 结论：**OpenCode 是四家里唯一"原生 ACP、可直接当 CLI Agent 并行驱动"的**。

### 2) CodeBuddy Code（腾讯，`@tencent-ai/codebuddy-code`）—— 可试，需验证
- 官方是 **AI CLI**：`npm install -g @tencent-ai/codebuddy-code`，命令 `codebuddy`。
- 支持管道：`git log --oneline | codebuddy "..."`、`cat error.log | codebuddy "..."`（Unix 风格）。
- 支持 MCP（文档明写）。
- 但**未见公开的 ACP 模式**；要作为 B 类接进来，只能靠 CLI wrapper（把 `codebuddy -p "..."` 式
  无头调用包一层），或看它是否提供 OpenAI 兼容网关（那样又退回 A 类）。
- 结论：**可作 CLI wrapper 接入候选，但先要确认有没有无头/非交互模式**（`codebuddy --help` 见分晓）。

### 3) WorkBuddy（腾讯，桌面工作台）—— 只能 A 类 / 或不接
- 是**桌面应用**（全场景 AI 工作台，多任务并行、本地文件、连接器），不是 CLI。
- 没有可供外部驱动的 ACP/CLI 接口（至少公开文档没有）。
- 我们项目里用它的方式就是 **A 类**：`workbuddy/<model>` 走网关当模型 provider。
- 结论：**不能当 B 类 CLI Agent 驱动**；当模型 provider 用即可，已在用。

### 4) AtomCode（atomcode/Qwen4-35B-A3B）—— 只能 A 类
- 我们项目里是 `atomcode/<model>` 作为 provider 的模型路由，A 类。
- 未见其作为独立 CLI Agent 的公开接入面。
- 结论：**当模型 provider 用（已在用），不能当可编排的 CLI Agent**。

## 四、所以"操作多台本机三方 CLI"到底能不能做，怎么做

能，但要看每家是否提供"无头 CLI / ACP"这一层：

| 家 | 有 CLI? | 有 ACP/无头? | 能否 B 类并行编排 | 我们的接入动作 |
|---|---|---|---|---|
| OpenCode | ✅ `opencode` | ✅ `opencode acp` | ✅ 可以 | 照 `pi_acp.rs` 加 `opencode_acp` provider |
| CodeBuddy Code | ✅ `codebuddy` | ❓ 待验证有无 `-p`/headless | 有条件 | 先 `codebuddy --help` 探无头模式；有则 CLI wrapper |
| WorkBuddy | ❌ 桌面应用 | ❌ | ❌ | 仅 A 类：`workbuddy/<model>` provider（已在用） |
| AtomCode | ❓ | ❌（公开无） | ❌ | 仅 A 类：`atomcode/<model>` provider（已在用） |

**真正能"多台并行驱动"的目前只有 OpenCode**；CodeBuddy 看无头支持；WorkBuddy/AtomCode
只能作为模型供给，不能当干活的 CLI agent。

## 五、"goose 已支持 → 应用方法在哪"

用户直觉是对的，goose 确实支持，方法有两条：

**方法 1（A 类，零代码，已在用）—— 声明式 provider**
- 在 `custom_providers/<name>.json` 写：
  ```json
  {
    "name": "custom_xxx",
    "engine": "openai",
    "display_name": "XXX",
    "api_key_env": "XXX_API_KEY",
    "base_url": "https://<网关>/v1/chat/completions",
    "models": [{"name": "xxx-model", "context_limit": 200000}],
    "requires_auth": true
  }
  ```
  （结构见 `declarative_providers.rs` 与测试里的 `custom_deepseek` / `kimi-k2.5` 样例）
- 或走我们的 magpie 网关：`workbuddy/<model>`、`atomcode/<model>` 这种路由名直接用。
- 适用：只有"模型能力"的工具（WorkBuddy、AtomCode 当模型供给）。

**方法 2（B 类，需小改引擎）—— ACP provider**
- 照 `providers/pi_acp.rs` 的模板：`command: "opencode"`, `args: ["acp"]`，
  注册一个 `OpencodeAcpProvider`，`RUNS_OWN_TOOL_LOOP = true`。
- 接上后它就是一个正常 provider，能进 `summon` 被主 agent 并行派生（`max_concurrency` 默认 5）。
- 适用：有 ACP 的 CLI（OpenCode 确定有）。

## 六、给建议的下一步（都需要你先确认）

1. **摸清 CodeBuddy 无头能力**：你本机若装了 CodeBuddy Code，跑 `codebuddy --help`，
   看有没有 `-p/--print/--headless/--output-format` 之类（决定它能不能 B 类接入）。
   有的话我给你写 wrapper 接入方案。
2. **OpenCode 是确定的 B 类入口**：如果你本机装了 `opencode`，我可以照 `pi_acp.rs`
   写 `opencode_acp` provider 的骨架，并在 dev 里验证能否被 summon 并行派生。
3. **确认你的目标**：是想"把这几家的模型接进来用"（A 类，多数已能）还是
   "让多个 CLI agent 并行干活"（B 类，目前实质只有 OpenCode 可行）。

> 需要你回答：本机实际装了哪几个？分别是 `opencode` / `codebuddy` 命令行，
> 还是 WorkBuddy / AtomCode 的桌面客户端？装了什么我就按对应路径继续。
