# MCO 能否作为 Crane 的扩展 — 可行性分析

> 分析对象：掘金文章《让 Agent 指挥 Claude Code、Codex、Gemini 同时给你打工》提到的
> [mco-org/mco](https://github.com/mco-org/mco)（Multi-CLI Orchestrator，MIT，Python 3.10+）。
> 对照：Crane 扩展机制（goose 原生 MCP）。

## 一、先对齐两个东西是什么

### MCO 是什么
- 一个 **Python CLI 程序**（`pip install -e .` / `npx @tt-a1i/mco@latest install`），核心命令 `mco run` / `mco review` / `mco doctor`。
- 干的事：把你给的 prompt **并行分发给多个外部 AI 编程 Agent 的 CLI 子进程**
  （`claude`、`codex`、`gemini`、`opencode`、`qwen`、`copilot`、`pi`、`cursor`、`kimi` 等），
  收集各自的原始输出，汇总成 JSON / JSONL / Markdown / SARIF。
- 它是**编排层**：自己不提供模型、不做推理，靠 `subprocess` 拉起本机已装好的各家 CLI。
- 关键契约：**适配器 = 检测 / run / poll / cancel / 解码**（"添加新 Agent 只需实现 3 个钩子"）。
  也就是说，它面向的是"能跑 shell 命令的 CLI Agent"，而不是 MCP 协议。

### Crane 的扩展位是什么
Crane 扩展工具走 **goose 原生 MCP 机制**。扩展配置类型（`RecipeExtensionDto`，
见 `apps/goose-acp-client/src/generated/types.gen.ts:1674`）只有四类：

| type | 形态 |
|---|---|
| `builtin` | goose 内置能力 |
| `platform` | 平台注入 |
| `stdio` | 启动一个 **MCP server 子进程**（`cmd` + `args`，如 bundled 的 `googledrive-mcp`） |
| `streamable_http` | 连一个 **MCP server**（HTTP/SSE，`uri`） |

即：**Crane 能"插"进来的东西，必须是遵守 MCP 协议的 server，对外暴露 tools。**
它期望的是一个说 JSON-RPC/MCP 的子进程或服务，而不是一个"自己再去拉别的 CLI 干活"的编排器。

## 二、结论：不能"直接"作扩展，需要一层适配

**MCO 本身不是 MCP server，所以不能像 `googledrive-mcp` 那样配一条 `stdio` 扩展就接进来。**
两者层级不对齐：

```
Crane (goose) ──MCP──> 扩展 server ──tools──> 模型调用
MCO                        └─ 它不走 MCP，而是反过来去 spawn claude/codex/... CLI
```

但 MCO 的能力（多 Agent 并行 + 交叉验证）对 Crane 是**有真实价值的补位**——
Crane 是单引擎（`crane-engine.exe`）本地优先，天然缺"多视角交叉验证"。
所以值得接，只是要选对接法。

## 三、三种接法对比

| 方案 | 做法 | 工作量 | 风险/代价 | 推荐度 |
|---|---|---|---|---|
| **A. MCP 包壳（推荐）** | 写一个薄 MCP server（`stdio`），内部把工具调用转成 `mco run/review` 子进程调用，把结果原样回给模型 | 中（一个 ~200 行的 stdio MCP server + 结构化输出解析） | MCO 是 Python 依赖，需要随包分发或要求本机装 Python；MCO 会自己去拉起 claude/codex，等于 Crane 会话里套了外部 Agent，权限/沙箱要额外约束 | ★★★★ |
| **B. 作为外部工具/Skill 直接调用** | 不碰 MCP，靠 Crane 的 shell/terminal 能力或 Skill 直接跑 `mco run`，读它的 JSON | 低（文档 + 一个 Skill 说明） | 只在有 shell 工具、且 `write` 档位可控时成立；属于"模型自己会用 CLI"，不算"扩展工具"，体验弱、易被权限规则拦 | ★★★ |
| **C. Fork 进引擎（builtin）** | 把 MCO 逻辑挪进 goose Rust 引擎自成一个 provider 编排能力 | 高 | 违背 MCO"中立编排层"的定位，且要重写 Python 适配器；维护双份 | ★ |

### 为什么推荐 A（MCP 包壳）
- 完全贴合 Crane 现有扩展模型：一条 `stdio` 扩展即可，和 bundled extension 同构，
  复用现有 `extensions.ts` / 设置页 / 权限规则，**不用改引擎、不用改前端架构**。
- 暴露成 tool 后，模型在对话里能直接 `mco_review(repo, prompt, providers)`，
  结果作为 tool 输出回到上下文，与 Crane 的单引擎结果并列，正好对上"多视角交叉验证"的使用场景。
- 风险可控：MCP server 侧实现 `read_only`（review）与 `write`（run）两档，映射到 MCO 的
  `--execution-mode`，再由 MCO 下发到各 Provider；能对齐 Crane 的权限理念。

### A 方案要注意的坑
1. **Python 运行时**：MCO 是 Python 包。Crane 是 Electron + Rust，跨 Windows 分发时要么
   bundle 一个嵌入式 Python + MCO，要么声明依赖、`mco doctor` 自检。
   这跟 `googledrive-mcp`（Go 单二进制）不一样，是额外成本。
2. **外部 Agent 的存在性**：MCO 只有在本机装了 `claude`/`codex`/`gemini` 时才有意义。
   在 Crane 用户机器上大概率没装 → tool 会大面积失败。需要 `mco doctor` 前置自检，
   并在 UI/工具描述里明确"这是可选增强，不是默认能力"。
3. **沙箱边界**：`--allow-paths` **不是操作系统级沙箱**（MCO 官方明说）。
   Crane 会话里的 MCO 调外部 Agent 时，实际沙箱强度取决于底层各 CLI，等于在 Crane 的
   安全模型之外又开了一道口子，必须在扩展描述与权限里写清楚。
4. **输出契约**：MCO 明确"把回答正文当作不透明内容，不从自然语言推断 finding/严重度/共识"。
   所以包壳的 MCP server 应当**原样透传结构化 JSON**，不要在中间层自作聪明地"解读"，
   这点与文章宣传的"自动去重/共识"要区分——去重是 MCO 自己按 `detected_by` 做的结构化合并，
   不是 LLM 臆测。
5. **并发/资源**：并行拉起多个 CLI Agent 吃内存与 CPU，桌面端要限制 provider 数量上限。

## 四、给 Crane 的落地建议（若要做）

1. **先做 Spike，不直接排期**：写一个最小 stdio MCP server（Node 或 Rust 皆可，尽量避开 Python 分发问题），
   只暴露 3 个 tool：`mco_doctor` / `mco_review` / `mco_run`，内部 `spawn mco ... --json`，原样回 JSON。
2. **定位为"可选增强扩展"**，进 `bundled-extensions` 但默认 `enabled: false`，
   首次启用时引导 `mco doctor` 自检、缺 Provider 时给出提示。
3. **权限映射**：`mco_review` → `read_only`；`mco_run` → `write`；`yolo` 不默认开启。
4. **命名与边界写清**：扩展描述里点明"会调用你本机安装的第三方 Agent CLI，超出 Crane 默认沙箱"。
5. 若 Spike 证明 Python 分发成本过高，退回到 **B 方案（Skill + shell 调用）**，
   用文档 + Skill 让模型按需调用，不占用扩展槽。

## 五、一句话答复

**MCO 不是 MCP server，不能像 bundled 扩展那样直接插进 Crane；但它的"多 Agent 并行 + 交叉验证"
能力对单引擎的 Crane 是有效补位。可行的做法是写一层薄 MCP server 把 `mco run/review` 包成 tool，
以"可选增强扩展"接入**——前提是解决 Python 运行时分发、本机第三方 CLI 是否存在、
以及绕过 Crane 沙箱这三件事。直接把它当现成扩展装，是不成立的。
