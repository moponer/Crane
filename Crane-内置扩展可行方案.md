# Crane 内置扩展可行方案调研

> 目标：从开源生态里找出**能直接内置进 Crane** 的扩展（走 goose 原生 MCP，不需要像 MCO 那样写包壳），
> 并区分"已经在引擎里、只差暴露"和"要新打包进来"两类。

## 一、先厘清 Crane 的"内置"有几层含义

Crane 现状（`apps/desktop/src/bundled-extensions.json`）暴露了 5 个 bundled 扩展：
`developer`(builtin)、`computercontroller`(builtin)、`autovisualiser`(builtin)、
`memory`(builtin)、`chatrecall`(builtin)。

这些 `builtin` 不是"空配置"——它们的代码**已经编译进 `crane-engine.exe`**。
证据：`goose.lock.json` 的构建命令里带 `--features "...,bundled-mcp,..."`，
而 `goose-mcp/Cargo.toml` 的 `bundled-mcp = [autovisualiser, computer-controller, document-tools, memory-server, tutorial-server]`。

引擎里 `BUILTIN_EXTENSIONS`（`engine/goose/crates/goose-mcp/src/lib.rs:90`）实际注册了 4 个 server：
`autovisualiser` / `computercontroller` / `memory` / `tutorial`。
（`peekaboo`、`subprocess` 是 computer-controller 的内部依赖；`document-tools` 是挂在 computer-controller 上的 PDF/docx/xlsx 能力，都不是独立扩展。）

**由此得到一个零成本结论：`tutorial` 已经在引擎里，但 `bundled-extensions.json` 没列它。**
加一条 JSON 就能内置一个官方扩展，不需要改引擎、不需要重打包。

| 引擎内置 server | Crane 是否已暴露 | 动作 |
|---|---|---|
| autovisualiser | ✅ | 已内置 |
| computercontroller | ✅ | 已内置（含 document-tools） |
| memory | ✅ | 已内置 |
| **tutorial** | ❌ 未列出 | **可直接加 JSON 内置** |
| developer | — | 独立 `builtin`（goose 核心工具集，不是 goose-mcp crate 的 server） |
| chatrecall | — | 独立 `builtin`（`chat-recall` feature） |

## 二、哪些是"真正该内置"的开源扩展

判断标准（内置 = 随 Crane 分发、默认可用、无厂商账号门槛、可离线/本地跑）：
1. **协议对齐**：必须是标准 MCP server（stdio 可 `cmd+args`，或 `streamable_http`）。
2. **本地/轻量**：能打成单二进制（Rust/Go 优先），避免依赖用户机器上的 npx/uvx/Python。
3. **无敏感凭据**：不强制登录、不绑第三方云账号。
4. **官方维护**：优先 MCP 官方 reference servers 或 goose 上游已在用的实现。

按这个标准，社区 awesome-list 里绝大多数是云服务/付费/需 API key 的（不适合内置），
真正符合的是 **MCP 官方 reference servers**（`github.com/modelcontextprotocol/servers`）那一小撮：

| 官方 server | 语言 | 用途 | 内置价值 | 备注 |
|---|---|---|---|---|
| **fetch** | Python(mcp-server-fetch) | 抓网页转 Markdown | ★★★★ | Crane 目前联网抓取弱，内置一个本地 fetch 很实用；可 Rust 重写 |
| **git** | Python(mcp-server-git) | 读/搜/操作 Git 仓库 | ★★★★★ | 桌面 AI 编程刚需，无凭据、纯本地；最该内置 |
| **filesystem** | TS | 受控文件读写 | ★★★ | 注意：goose `developer` 已覆盖文件操作，需评估是否重复 |
| **sequentialthinking** | TS | 结构化思维链 | ★★★ | 纯本地、无依赖，适合当"推理辅助"工具 |
| **time** | Python | 时区/时间换算 | ★★ | 小工具，模型已基本会算，价值有限 |
| **memory（知识图谱）** | TS | 图谱式持久记忆 | ★★ | Crane 已有自己的 memory 扩展，**功能重叠**，不推荐再内置 |

goose 上游 AGENTS.md 明确：**不再向 `documentation/static/servers.json` 添加第三方 server**，
转向上游 MCP 官方 Registry（`registry.modelcontextprotocol.io`）。
所以"从 goose 的旧 servers.json 里抄内置清单"这条路，上游已经关掉，别指望它。

## 三、落地路线（按性价比排序）

### 路线 1：立刻可做（零引擎改动）—— 暴露 tutorial
- 在 `apps/desktop/src/bundled-extensions.json` 加一条：
  ```json
  {
    "id": "tutorial",
    "name": "tutorial",
    "display_name": "Tutorial",
    "description": "Interactive guided tours of Crane features.",
    "enabled": false,
    "type": "builtin",
    "env_keys": [],
    "timeout": 300
  }
  ```
- 验证：`pnpm --dir apps/desktop run engine:check` 不需要重编；
  启动 dev，设置页能看到 Tutorial，开启后 agent 能 `load_tutorial`。
- 成本：一条 JSON + 一次手测。风险：极低（server 已编译在二进制里）。

### 路线 2：高价值内置（需打包，但收益大）—— git / fetch
- 这两个官方 server 是 Python，直接内置要解决运行时。两条子路线：
  - **2a. 用 Rust 重写**：用 `rmcp`（引擎已在用）写一个轻量 git/fetch server，
    编进 `goose-mcp` 作为一个新 `builtin`（如 `git-tools`），跟 memory/tutorial 同级。
    优点：零外部依赖、和引擎同生命周期；缺点：要写 Rust + 加 feature + 更新 goose.lock。
  - **2b. 打成独立单二进制**：用 PyInstaller/Go 包一个 `crane-git-mcp.exe`，
    以 `type: stdio` 的 bundled 扩展分发（打包进 extraResource），跟 `googledrive-mcp` 同构。
    优点：不动引擎；缺点：多一个二进制要维护/签名。
- 建议先做 **git**（刚需、纯本地、无凭据），fetch 次之。

### 路线 3：观察区（不急着内置）
- sequentialthinking / time：价值小，且模型能力已覆盖，可作为"用户自行添加"的可选项，不必内置。
- memory 知识图谱：与 Crane 自有 memory 重叠，不重复造。
- 各类云服务 MCP（GitHub/Slack/Notion…）：一律走"用户自行添加 + 填凭据"，不内置，
  符合上游"Registry 发现安装"的方向。

## 四、判定表：这个开源项目能不能内置？

以后看到任意一个 MCP 开源项目，用这张表快速判：

| 检查项 | 通过条件 | 不通过则 |
|---|---|---|
| 是标准 MCP server？ | stdio 或 streamable_http | 不能内置（如 MCO 需包壳） |
| 能否打成单二进制/离线跑？ | 无需用户装 npx/uvx/Python | 走"用户自行添加"而非内置 |
| 是否需要用户凭据/账号？ | 否 | 只能作为可选扩展，非默认内置 |
| 与现有 builtin 功能是否重叠？ | 不重叠 | 不重复内置 |
| 官方/可信维护？ | 官方 reference 或成熟上游 | 谨慎，仅作可选 |

## 五、一句话结论

**能自己内置，而且有两层做法**：
1. **最省事**：`tutorial` 官方扩展其实已经在 `crane-engine.exe` 里了（`bundled-mcp` feature 已编入），
   只是 `bundled-extensions.json` 没暴露——加一条 JSON 就能内置。
2. **最有价值**：从官方 reference servers 里挑 **git / fetch** 这类"本地、无凭据、轻量"的 server，
   用 Rust（`rmcp`，和引擎同栈）重写成一个新 `builtin`，或打成单二进制走 `stdio` bundled。
3. **不要碰的**：云服务类、需要登录/API key 的、与自有 memory 重叠的——都走"用户自行添加"，
   不要内置；goose 上游也已关闭 `servers.json` 收录第三方 server 的路子，改走官方 Registry。
