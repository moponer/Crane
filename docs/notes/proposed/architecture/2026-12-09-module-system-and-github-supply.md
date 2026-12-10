# 模块系统现状与「GitHub 作为最大模块来源」的落地路径

Status: proposed · 2026-12-09

> 范围：`crates/hx-module`、`hx-mcp-bridge`、桌面的模块页与安装 IPC。
> 结论基于当前代码，不含 GPUI 实验线（`hx-shell`）。

## 0. 结论先行

1. **模块系统本身的骨架是完整的**：清单校验、注册表、启用持久化、进程 RPC、
   崩溃重启/自动停用、单 MCP 出口、staging 安装与回滚、模块页都已落地。
2. **但供给端接近为零**：现在的 GitHub 安装要求上游 Release 里有一个**包含
   `module.json` 的 zip**。GitHub 上几乎没有任何项目会为 Crane 专门产出这种包，
   所以「从 GitHub 安装」目前只对我们自己适配过的仓库成立。
3. 要让 GitHub 成为最大的模块来源，方向不是「让上游适配我们」，而是
   **我们适配上游已有的产物**：MCP server、CLI 工具、npm/pypi 包、二进制 Release。
   模块清单应该是**宿主内部契约**，由导入器生成，而不是上游的义务。
4. 三个真正的断点，按优先级：
   - **协议**：`kind: "mcp"` 目前不按 MCP 协议通信，现成 MCP server 装进来也起不来；
   - **产物**：只认 zip + `module.json`，不支持 tar.gz/单文件/平台架构选择/校验和；
   - **发现与信任**：没有索引、没有更新检查、没有运行时能力隔离。

## 1. 现状盘点

### 1.1 已实现

| 能力 | 实现位置 | 说明 |
|---|---|---|
| 清单类型与校验 | `manifest.rs` | id/version/semver、process/mcp 必须有 entry、工具名合法且不重复、capabilities 形状校验 |
| 注册表扫描 | `registry.rs` | `modules/<id>/module.json`，非法清单记 warning 不阻断；`state.json` 损坏时全部按停用处理 |
| 启用/停用 | `registry.rs` + `hx-mod` | 持久化到 `state.json` |
| 宿主聚合与路由 | `host.rs` | 工具名 `模块.工具`；每次 `tools/list` 前 `refresh()`；单模块失败不影响其他模块 |
| 内部 RPC | `rpc.rs` | NDJSON JSON-RPC：`initialize`/`tools/list`/`tools/call`/`shutdown`；超时、进程退出唤醒等待方 |
| 崩溃处理 | `host.rs` | 5s 窗口内快速退出计数，超过 3 次自动停用 + `crash.json` 留痕 |
| 对引擎的唯一 MCP 出口 | `mcp.rs` + `hx-mcp-bridge.rs` | goose 只看到一个 stdio MCP server；工具错误按 `isError` 返回 |
| 安装管线 | `install.rs` | 本地目录 / zip / URL / GitHub Release zip；staging、路径穿越防护、sha256、旧版本备份与回滚、`installed.json` 记账 |
| 桌面集成 | `modulesSystem.ts`、`ModulesView.tsx`、`modules-bridge.ts` | 列表/启停/安装/卸载/打开目录/崩溃提示；桥注册进 goose 扩展 |
| 验收脚本 | `scripts/bridge_acceptance.py` | 安装→工具出现→停用→崩溃→升级只重启单模块 |

### 1.2 半实现 / 未实现

| 缺口 | 证据 | 影响 |
|---|---|---|
| `kind: "mcp"` 没走 MCP 协议 | `host.rs:78/159` 只排除 `Native`，随后一律用 `ModuleClient`（内部 RPC） | 任何现成 MCP server 都会在 `initialize` 形状校验处失败 |
| `lazy` / `autostart` 只声明不生效 | `host.rs` 未读取这两个字段；`connect_enabled` 启动即连接 | 模块多时启动开销与内存不可控 |
| GitHub 只取 `releases/latest` | `install.rs:389` | 不能锁版本/回滚到指定 tag；上游发新版即漂移 |
| 只支持 zip | `Source::Github` 最终走 `install_zip` | tar.gz、单文件二进制、`*.tar.zst` 都不行 |
| 资产选择只有 glob | `pick_asset` | 不区分 os/arch/libc，没有优先级，容易选错 |
| 无校验和来源 | 只有调用方手填 `sha256` | 从索引/URL 安装时无法强制校验 |
| 无 GitHub 鉴权/限流处理 | `HttpDownloader` 只有 UA | 匿名 API 60 次/小时，批量浏览/更新检查会打满 |
| 台账丢失来源 | GitHub 安装最终记为 `source: "zip"` | 无法据此做「检查更新」，只能手工重装 |
| 卸载不清理状态 | `install.rs:225-236` 只删目录与台账 | `state.json`/`crash.json` 残留，重装后带着旧崩溃标记 |
| 模块 cwd 是壳的 cwd | 交接文档已记录 | 依赖模块目录内资源的模块必须写绝对路径 |
| capabilities 不执行 | `manifest.rs` 只做形状校验 | 任意社区代码以当前用户权限运行，不能对 GitHub 长尾开放 |
| 清单缺元数据 | Rust `ModuleManifest` 无 `description`/`license`/`repository`/`source`；模块页读的是原始 JSON | 壳与 Rust 的 schema 已经开始漂移；市场需要的字段没有承载 |
| 无索引 / 无市场 | 交接文档明确「安装源仍是手动」 | 发现成本极高，谈不上「最大来源」 |

## 2. 为什么现在 GitHub 还不是模块来源

1. **供给悖论**：要求上游在 Release 里附带 `module.json`，等于要求别人为我们的宿主
   做适配。愿意做的是极少数；能覆盖的长尾几乎为零。
2. **产物不兼容**：GitHub 的 AI 工具大多是 MCP server（npm/pypi 包）、CLI、单文件
   二进制或 Docker 镜像，极少是 zip 模块包。
3. **协议不兼容**：即使把 MCP server 的包塞进 zip，`kind: "mcp"` 也只是枚举值，
   宿主仍按自有 RPC 握手。
4. **信任不可扩展**：没有能力隔离和签名，只能人工白名单；人工白名单没法成为
   「最大来源」。

## 3. 目标模型：三层供给金字塔

| 层 | 来源形态 | 接入方式 | 上游是否要改 | 覆盖量 | 优先级 |
|---|---|---|---|---|---|
| A | 现成 MCP server（stdio / HTTP） | 导入器生成 `kind: "mcp"` 清单，宿主内置 MCP 客户端 | 否 | **最大** | P0 |
| B | CLI 工具、npm/pypi 包 | 声明式 `kind: "cli"`（argv 模板）或固定版本 `npx`/`uvx` 启动 | 否 | 大 | P1 |
| C | 愿意深度集成的项目 | 模块 SDK + GitHub Action 产出多平台包 | 是 | 长尾 | P2 |

核心判断：**A 层决定供给量，C 层决定体验上限**。先把 A 层打通，再谈「模块市场」。

## 4. 关键改造

### 4.1 清单 v2（向后兼容）

在 `module.json` 增加可选字段，旧清单继续有效：

```json
{
  "schemaVersion": 2,
  "id": "playwright",
  "name": "Browser (Playwright)",
  "description": "Drive a real browser through Playwright MCP.",
  "version": "0.0.35",
  "kind": "mcp",
  "transport": { "type": "stdio" },
  "entry": {
    "command": "npx",
    "args": ["-y", "@playwright/mcp@0.0.35"],
    "cwd": "module"
  },
  "runtime": { "node": ">=20" },
  "source": {
    "type": "github",
    "repo": "microsoft/playwright-mcp",
    "tag": "v0.0.35",
    "asset": "playwright-mcp-{os}-{arch}.zip",
    "sha256": "…",
    "mirror": ["gitee:…"]
  },
  "contributes": { "tools": ["*"] },
  "capabilities": { "fs": ["workspace"], "net": ["localhost"], "exec": ["npx"] },
  "license": "Apache-2.0",
  "homepage": "https://github.com/microsoft/playwright-mcp",
  "publisher": { "verified": false }
}
```

要点：

- `contributes.tools: ["*"]` 只对 `mcp` 导入模块开放，表示「以握手结果为准」；
  自研模块仍须显式声明（保持「清单是唯一契约」）。
- 变量替换：`{os}` / `{arch}` / `{moduleDir}` / `{dataDir}`，安装时解析。
- `runtime` 只做提示与预检，不负责安装运行时（npx/uvx shim 已有兜底）。
- `source` 是更新检查的依据；首次安装时由导入器写入。

### 4.2 真正的 MCP 客户端（P0，最高优先级）

在 `hx-module` 增加 `mcp_client.rs`：

- 传输：stdio（`Command` + NDJSON）与 Streamable HTTP；
- 握手：`initialize` → `notifications/initialized` → `tools/list`；
- 调用：`tools/call`，结果映射到现有 `CallResult`；
- 复用 `rpc.rs` 的 pending/reader 线程模型与超时策略，错误枚举保持结构化；
- `Host::connect_one` 按 `manifest.kind` 分派：`process` → 现有 RPC，`mcp` → MCP 客户端。

验收：不写一行适配代码，直接把 `@modelcontextprotocol/server-filesystem`、
Playwright MCP、Serena 装成模块并完成一次工具调用。

### 4.3 安装器升级（P0/P1）

| 改造 | 说明 |
|---|---|
| 产物类型 | zip / tar.gz / 单文件；按魔数或扩展名探测 |
| 平台选择 | `asset` 支持 `{os}`/`{arch}` 与候选列表；先精确后通配 |
| 版本解析 | `latest` / 指定 tag / commit；记录解析结果 |
| 校验和 | Release 的 `SHA256SUMS`/digest；索引安装强制校验 |
| 网络 | 可选 GitHub token、ETag 缓存、镜像回退（raw/jsDelivr/gitee/代理） |
| 台账 | 记录 repo/tag/asset/最终 URL/digest/license，支持「检查更新」 |
| 卸载 | 同步清理 `state.json`、`crash.json`、`.old/` |
| 运行环境 | cwd = 模块目录；注入 `CRANE_MODULE_DIR`、`CRANE_DATA_DIR` |
| 桌面集成 | `modules:check-updates`、`modules:update`，模块页显示「可更新」 |

### 4.4 发现：把 GitHub 当注册表

两条腿走路，缺一不可：

1. **官方索引仓（可审计）**
   - 独立 repo：`crane-modules`，根目录 `index.json`（schema 版本 + 模块条目）；
   - CI 对每个条目做：干净环境安装、`tools/list` 快照、冒烟调用、许可扫描、
     密钥扫描、sha256 复核；
   - 桌面端拉 raw/jsDelivr，失败回退 gitee 镜像；
   - 好处：可以做「已验证」徽章、更新检查、批量下架。

2. **GitHub 直连导入（长尾）**
   - 粘贴仓库 URL → 解析器读取：
     - `server.json`（MCP Registry 描述）
     - `package.json` 的 `bin` / `mcp` 关键字
     - `pyproject.toml` / `smithery.yaml` / `glama.json`
     - Release 资产清单
   - 生成清单预览（将要执行的命令、参数、能力、许可），用户确认后安装；
   - 没有描述文件时，允许用户手动选择「npm 包 / pypi 包 / Release 资产」。

3. **候选池自动发现**
   - GitHub topic：`mcp-server`、`model-context-protocol`、`crane-module`；
   - 定时 Action 抓取 → 去重 → 静态检查 → 生成待审核 PR；
   - 人工只审「进入索引」这一步，不审「能否被发现」。

UI 顺序：详情页（命令/能力/许可/来源）→ 一键安装 → 安装结果与首次调用；
「市场」只是索引的展示层，不是前置条件。

### 4.5 信任与能力（P1/P2）

这是把 GitHub 长尾真正开放的前提：

- **运行时隔离**：Windows Job Object（进程树/资源）+ AppContainer（文件/网络）；
  网络默认拒绝，按 `capabilities.net` 放行；
- **安装即同意**：首次安装展示 fs/net/exec 与将执行的完整命令；
- **更新即 diff**：权限或命令变化必须重新确认；
- **分级**：官方认证 / 社区（索引内）/ 未验证（URL 直装，默认停用）；
- **许可门禁**：GPL/AGPL 只允许进程边界调用；包内附 SBOM 与 NOTICE；
- **签名**：P2 再上 Sigstore/cosign，先保证 sha256 + 索引复核。

在没有隔离之前，索引只收「可审计 + 许可清晰」的模块，URL 直装必须二次确认并默认停用。

### 4.6 作者工具链（P2，但决定长期供给）

- `hx-mod new <lang>`：Rust / TypeScript / Python 模板；
- `hx-mod validate`：清单 + 协议一致性；
- `hx-mod pack`：按平台产出 zip/tar.gz + `SHA256SUMS`；
- `hx-mod dev`：文件变更自动重启 + 日志；
- GitHub Action `crane-module-release`：校验 → 打包 → 附到 Release → 向索引仓提 PR；
- 模板仓 + 徽章 + 文档；topic 统一为 `crane-module`。

没有作者工具链，C 层供给起不来；但 A 层不需要它，所以排在 P2。

## 5. 路线图与验收

### P0（1–2 周）打通「装了就能用」

- [ ] MCP 客户端（stdio 优先，HTTP 次之）
- [ ] `kind: "mcp"` 分派 + `contributes.tools: ["*"]`
- [ ] GitHub 安装支持 tar.gz / 单文件 / 指定 tag
- [ ] 卸载清理 `state.json`/`crash.json`
- [ ] 内置 5 个真实模块：filesystem、git、fetch、playwright、serena
- [ ] 验收脚本扩展：安装真实 MCP server → 工具调用成功

**验收**：从模块页粘贴一个 GitHub 仓库地址，3 分钟内完成安装并调用成功。

### P1（2–3 周）让供给可发现、可更新

- [ ] 清单 v2 元数据 + Rust/壳 schema 对齐
- [ ] `crane-modules` 索引仓 + CI 校验
- [ ] 模块页：搜索/分类/详情/许可/能力/更新按钮
- [ ] 更新检查与回滚（按 `source`）
- [ ] cwd/env 注入；`lazy`/`autostart` 生效
- [ ] CLI 适配器（声明式 argv 模板）与 3 个 CLI 模块示例
- [ ] 镜像回退与 GitHub token 配置

**验收**：索引内 30 个模块，一键安装成功率 ≥ 90%，更新不需要重装。

### P2（3–4 周）把长尾安全地放进来

- [ ] 能力运行时隔离（Job Object + AppContainer，网络默认拒绝）
- [ ] 安装/更新权限确认 UI
- [ ] 作者工具链 + GitHub Action + 模板仓
- [ ] topic 自动发现 → 候选 PR
- [ ] 可选 Sigstore 签名

**验收**：社区模块可以在不信任代码的前提下安装；恶意样本无法越权读写/联网。

## 6. 关键取舍

1. **模块系统 vs goose extensions 不要做成两套 MCP 管理。**
   extensions 是用户自己加的 MCP；模块是受管、可审计、可聚合的供给层。
   模块的价值在权限、生命周期、启停、台账与统一出口，而不是「又一个 MCP 列表」。
2. **不要要求上游改代码。** `module.json` 由导入器生成；索引仓和 Action 是给
   愿意深度集成的项目准备的加分项，不是入场券。
3. **先协议与安装成功率，后市场 UI。** 没有可安装的供给，市场页只是空壳。
4. **运行时依赖要固定。** `npx -y pkg@version` / `uvx pkg==version`，禁止浮动
   `latest`；预打包二进制优先。
5. **能力隔离是开放 GitHub 长尾的闸门。** 在此之前，索引宁小勿滥。

## 7. 一句话

> 模块是宿主内部契约，GitHub 是外部物料；真正要做的是一个**导入器 + 索引 +
> 信任层**，而不是要求开源项目为我们产出模块包。
