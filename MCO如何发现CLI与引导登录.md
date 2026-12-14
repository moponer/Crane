# MCO 是怎么发现 CLI、怎么引导登录、怎么决定用哪个的

> 依据：MCO 仓库 `docs/archive/phase-2026-02/capability-probe-spec.md`、
> `docs/contracts/errors-v0.1.x.md`、`docs/reference/agent-compatibility.md`、
> `docs/reference/providers.md`、`docs/guides/workflows.md`（均已读原文）。

## 一、一句话答案

MCO **不猜**。它把"能不能用某个 CLI"拆成一套 **能力探针 C0–C6（capability probe）**，
从最基础的 **C0（可执行文件 + 认证检测）** 逐级往上升到 C6（权限控制）。
发现 = 从 PATH 解析二进制 + 读版本 + 跑一次**非破坏性认证检查**；
引导登录 = **不让 MCO 自己存凭据**，而是**把认证交给各 CLI 自己的登录命令**，
MCO 只负责在失败时给出明确的 `auth_required` 提示。

---

## 二、发现（detection）：C0 的三步

MCO 的能力分级 C0 就是"发现 + 认证"：

> **C0: Binary + Auth Detection**
> 1. Resolve binary from `PATH`（从 PATH 解析可执行文件）
> 2. Capture version（跑 `--version` 拿到确切 semver）
> 3. Run non-destructive auth check（跑一次**非破坏性**的认证检查）
>
> PASS = 二进制存在 + 版本可解析 + 认证检查通过；
> FAIL = 缺二进制 / 版本读不出 / 认证失败。

对应到每个 provider，MCO **内置的是"CLI 检测命令名"**（`providers.md` 的 "CLI detection" 列）：

| Provider | CLI detection 命令 |
|---|---|
| Claude Code | `claude` |
| Codex | `codex` |
| Gemini | `gemini` |
| OpenCode | `opencode` |
| Qwen | `qwen` |
| Copilot | `copilot` |
| Hermes | `hermes` |
| Pi | `pi` |
| Grok | `grok` |
| Cursor | `cursor` 或 `agent`（两个候选名） |
| Antigravity | `agy` |
| Kimi | `kimi` |

要点：
- **只从 PATH 找同名命令**，不扫盘、不猜路径（Cursor 例外，允许两个候选命令名）。
- 找到后再读 **version**，用于和"版本锁（version lock）"比对——MCO 会维护一张
  `provider_locks`：某 provider 在某 OS 上能用的**最低版本**，只有探针 PASS 过的版本才放行。
- 版本/OS 不一致就体现在锁表里（macos/linux/windows 分开），避免"装了个太老的 CLI 却以为能用"。

## 三、认证与登录引导（auth）：不托管凭据，只提示

这是关键设计，也是"成熟做法"里最该学的一点：

1. **MCO 自己不存任何凭据。** providers.md 明写："每个 Provider CLI 仍然独立负责安装、认证、模型权限和原生沙箱。"
2. **登录交给各 CLI 自己**：用户先在终端把那个 CLI 登好（如 `claude`/`codex`/`opencode auth login`…），
   MCO 的 C0 认证检查只是**探测"登没登"**（非破坏性，比如跑一个极小的请求或读它的 status）。
3. **失败时给结构化错误，不自己弹登录**：errors 契约里，认证失败会走到
   `error.category = runtime`，并在实际执行时由 CLI 返回 `auth_required`；
   `capability-probe-spec` 还专门规定："**auth failure 不可重试，除非凭据变了**"。
4. **对 ACP 类（如 OpenCode）**：认证走 ACP 协议里的 auth 方法——
   OpenCode 在 `initialize` 返回 auth method，MCO 若连上发现没登录，
   会收到 ACP 的 `auth_required` 错误；有些客户端支持 `terminal auth method`
   （即提示用户去终端跑 `opencode auth login`，或带 `--login` 启动）。
   **MCO 不做扫码/不做 OAuth 弹窗，只把"需要登录"如实上报。**

> 所以"引导登录"在 MCO 里不是"替你登录"，而是：**探测到未登录 → 明确告诉你该跑哪个登录命令 / 返回 auth_required**。

## 四、怎么决定"该用哪个 CLI"（routing）

MCO 的决策是**能力 + 显式选择**两层：

1. **用户/调用方显式指定团队**（最重要）：
   - `--providers claude,codex`（每 provider 用一个默认模型）
   - 或 `--agent [alias=]provider:model`（精确到模型，可同 provider 多模型）
   - **没有显式指定 + 没存默认 → 直接报 `provider_selection_required`，不猜。**
   - 原文："MCO does not infer a provider/model team from installed binaries."
     （**不因为"装了这个 CLI"就自动选它**——这点和很多人想当然相反。）
2. **能力门槛**：任务需要某能力 Cx（如结构化 JSON=C2、流式=C3、续会话=C4、权限=C6），
   该 provider 必须在该能力上 `PASS`；`CONDITIONAL_PASS` 只有在任务策略显式允许时才用。
3. **版本锁**：provider 必须 ≥ 锁表里的 `min_version`（分 OS）。
4. **失败不静默降级**：某个 provider 不满足，不会偷偷换一个，而是记录并报错/partial。

## 五、完整的 C0–C6 能力分级（决定"这个 CLI 能干什么"）

| 级别 | 能力 | 判定要点 |
|---|---|---|
| **C0** | 二进制 + 认证检测 | PATH 可解析 + 版本 + 非破坏性认证 |
| **C1** | 非交互执行 | 无头跑一次，exit 0 且在超时内 |
| **C2** | 结构化 JSON 最终输出 | 输出可解析为 JSON，必需字段齐 |
| **C3** | 流式结构化事件 | 至少 2 个合法结构化事件 |
| **C4** | 跨进程重启续会话 | kill 后新进程能续上下文 |
| **C5** | Schema 约束输出 | 合法 schema 遵守、非法 schema 拒绝 |
| **C6** | 策略/权限控制 | 只读/拒绝工具的 profile 生效且被记录 |

启用某个 provider 的**最低门槛 = C0 + C1 + C2**；C3–C6 按路由策略 opt-in。

## 六、把 MCO 这套做法搬到 Crane（具体映射）

| MCO 机制 | Crane 对应 | 我们该怎么做 |
|---|---|---|
| C0 从 PATH 解析二进制 + 读版本 | `SearchPaths::builder().resolve("x")`（引擎已有） | provider 里先解析命令，失败给清晰 setup 提示 |
| C0 非破坏性认证检查 | 各 CLI 的 `status`/`whoami`/极小请求 | 做一个 `doctor` 式自检：探测每个 CLI 是否已登录 |
| 登录交给 CLI 自己 | 各 CLI 原生登录 | **不托管凭据**；未登录就提示"去终端跑 `xxx login`/扫码" |
| 版本锁（min_version per OS） | 可在 provider metadata 里加 | 解析 version，低于门槛时提示升级 |
| 不因装了就自动选 | 用户显式选 provider/团队 | 复用现有 provider 选择 UI，不要静默自动挑 |
| 显式团队 → 执行前给用户确认 | 现有 provider/模型选择 | 照 MCO："执行前向用户展示解析出的团队" |
| C1–C6 分级 | 各 CLI 能力不同 | 接入前先探这个 CLI 到 C2（能无头+JSON）才敢进并行 |
| 失败不静默降级 | summon 子会话独立状态 | 单路失败记录，不吞 |

### 对我们三个工具的具体落地（照 MCO 做法）
- **AtomCode**：PATH 里能 `atomcode`（本机在 `AppData\Local\AtomCode`，需补 PATH）；
  `atomcode --version` → 5.2.10；认证查 `atomcode status`（已登录 Messao）；
  能力：C1 ✅（`-p`）、C2 ✅（`--output-format jsonl`/`review --json`）。
  → **满足 C0+C1+C2，可启用**。
- **OpenCode**：命令是桌面自带的 `opencode-cli.exe`（不在 PATH），需 provider 里特判路径；
  `--version` → 2.4.2；认证 `opencode auth login` / ACP `auth_required`；
  能力 C1 ✅（`run`）、C2 ✅、另有原生 ACP。
- **CodeBuddy**：待 C0——先确认二进制名/路径 + 认证方式 + 有无无头(C1)/JSON(C2)。

## 七、给用户的一句话
MCO 不"自动发现后就自动用"，而是：
**（1）从 PATH 找到命令 →（2）读版本 →（3）跑非破坏性认证检查（C0）→（4）按需探到 C1/C2 无头+JSON →
（5）完全由用户显式指定用哪几个 →（6）登录永远交给各 CLI 自己，MCO 只报 auth_required。**
我们照这套做，就能既不托管凭据、也不会"装了个 CLI 就莫名其妙被选中"。
