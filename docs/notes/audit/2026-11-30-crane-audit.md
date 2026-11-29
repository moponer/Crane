# Crane 项目审计（2026-11-30）

> 范围：`apps/desktop`（Electron + React）、`crates/hx-*`、`goose` 引擎侧行为。
> 方式：静态阅读 + 现有测试/typecheck + 对 `crane-engine.exe` 的只读字符串核对；
> 未在真实桌面上做交互回归（截图、审批弹窗、引擎替换后的运行时行为都以代码与构建结果为准）。
> 基线：本次工作开始前的 `pnpm test:run` 已有 28 个失败（i18n、desktopFileAccess、
> githubUpdater、ToolCallWithResponse、gooseServeLeaseRegistry、settings 相关），均为环境/历史问题，
> 与本次改动无关；改动后失败集合与数量一致。

## 1. 结论摘要

| 领域 | 结论 |
|---|---|
| grep / 文件搜索工具 | **原来没有**。goose v1.61.1 的 developer 扩展只有 write/edit/shell/tree/read_image；搜索靠 shell + findstr/Select-String（Windows）或 rg（非 Windows，但未打包 rg）。已在引擎侧新增 `grep` 工具（补丁 0005）。 |
| 主题 / 硬编码颜色 | 存在 **270 处 Tailwind 未生成的“悬空类”**（如 `text-text-muted`、`border-border-subtle`），实际没有任何样式；另有 600+ 处默认调色板与 `bg-black/50` 等硬编码。已修 265 处悬空类 + 新增 scrim/overlay/hover token。剩余调色板替换按文件列入 TODO。 |
| 截图 | 原本只有一份未接线的 WIP。已完成：热键/托盘/菜单入口、每屏冻结帧覆盖层、框选 + 8 向缩放 + 移动、矩形/椭圆/箭头/画笔/文字/马赛克、撤销/重做、复制/保存、Esc/Enter 快捷键、IPC 校验、macOS 权限引导、启动闪屏跳过。**未做**：窗口/控件级 hover 识别（需要 OS helper）、跨屏框选、遮罩下主窗口隐藏。 |
| 权限审批 | `auto`（放手）/`approve`（默认审批）/`smart_approve` 三种模式引擎侧齐全，审批卡 Allow once/Always allow/Deny 链路可用。**缺会话级切换**（引擎支持 `session/set_mode`，前端完全没接）。自动模式会忽略 `NeverAllow`，已在引擎侧修正（补丁 0006）。 |
| 沙箱 | **goose v1.61.1 全平台都没有 OS 级沙箱**（无 seatbelt/landlock/AppContainer）。Windows 上 shell 以当前用户权限执行；`hx-module` 的 `fs/net/exec` capability 只声明不校验；`hx-acp` 的权限回调直接 `cancelled`。 |
| 记忆 | 短期（compaction/context xray）基本完整；长期（memory 扩展/chatrecall/sessions.db）有后端但缺产品入口；经验记忆（recipes/skills/prompts/hints）可用但有目录作用域问题。已修 4 个可低成本修复的口子，其余列入 TODO。 |
| 死代码 | 删除 `EnvironmentBadge`、`ConversationLimitsDropdown`、`ConfigureApproveMode`、`CostTracker`（上一轮）。`hx-acp` 权限桥、`ConfigureApproveMode` 一类的“有代码无入口”仍存在。 |

## 2. grep / 文件搜索

现状（上游 v1.61.1 同样如此）：

- `developer` 扩展工具固定为 `write` / `edit` / `shell` / `tree` / `read_image`，没有 `read`、`glob`、`grep`。
- 模型提示词让 Windows 用 `findstr`/`Select-String`，非 Windows 用 `rg`；Crane 没有打包 rg，也没有设置 `GOOSE_SHELL`。
- 没有对应 feature flag 或被裁剪的实现。

已做：在 `developer` 扩展新增 `grep` 工具（unprefixed、默认启用、只读注解）：

- 参数：`pattern`、`path`、`glob`、`case_sensitive`、`fixed_strings`、`max_results`。
- 复用已有依赖 `ignore`（尊重 .gitignore/.ignore、跳过二进制/超大文件）+ `regex`。
- 输出 `相对路径:行号: 文本`，默认 200 行、上限 1000，超出给截断提示。
- 提示词改为优先使用 `grep`。
- 带 4 个单元测试（字面量、glob、二进制跳过、无匹配）。
- 补丁记录：`patches/goose/0005-developer-grep.md`；构建后更新 `goose.lock.json`。

## 3. 主题与硬编码颜色

### 3.1 最严重的问题：悬空 token 类

`main.css` 没有注册 `text-muted`、`border-subtle`、`background-default` 等颜色名，
Tailwind 不会生成对应规则，这些 class **完全无效**（268 处、34 个文件）。例如：

- `text-text-muted`（68）、`text-text-default`（37）、`text-text-standard`（27）
- `border-border-subtle`（31）、`border-border-default`（5）
- `bg-background-default`（13）、`bg-background-muted`（13）、`bg-background-subtle`（5）
- `text-destructive`（12）、`bg-muted`（6）、`ring-destructive`（4）等

已按无歧义映射批量替换 265 处为真实语义 token（`text-text-secondary` / `text-text-primary` /
`border-border-primary` / `bg-background-tertiary` 等），视觉上这些文字会**第一次**真正变灰/变淡，
属于“修复后显形”，需要人工过一遍重点页面。

### 3.2 其余硬编码

- Tailwind 默认调色板约 522 处（`text-red-500` 65、`border-red-500` 46、`ring-blue-500` 16…），
  语义上多为危险/成功/警告/focus，可机械替换，但状态色色值会变化，需要逐屏确认。
- `bg-black/50` 等遮罩 11 处：已新增 `--color-background-scrim` 并替换弹窗类。
- `bg-white/10`、`text-white`、`bg-black/40` 等叠加用法仍大量存在（MCP App 悬浮控件、搜索栏）。
- `main.css` 里深色聊天气泡的 `#0f1628`/`#171d30`/`#d2dae6` 等仍是字面量，aura 主题会同时命中 `.dark`，出现紫底配蓝灰文字。
- 合理例外：品牌图标、工具图标、语法高亮主题、`ANNOTATION_COLORS`（canvas 像素色）、Electron 窗口背景色。

新增 token（`main.css`）：`--color-background-scrim`、`--color-background-overlay`、
`--color-background-hover`、`--color-text-on-overlay`，light/dark 各自取值。

## 4. 截图

### 4.1 已完成

- 入口：全局热键（默认 `Ctrl+Shift+A`，设置里可改）、托盘 `Take Screenshot`、File 菜单。
- 采集：每屏一次 `desktopCapturer`，按物理像素冻结；每屏一个无边框置顶覆盖窗（`screen-saver` 层级）。
- 交互：拖拽框选、8 向缩放、拖动移动；矩形/椭圆/箭头/画笔/文字/马赛克；撤销/重做；
  Enter/Ctrl+C 复制、Ctrl+S 保存、Esc 先取消选区再退出。
- 输出：按 `scaleFactor` 导出 PNG；复制用 Electron 45 的 `ClipboardItem`；保存默认到图片目录，毫秒级文件名。
- 安全：只接受来自覆盖层的 IPC、校验 action 与图片大小；macOS 屏幕录制权限引导。
- 隔离：`showWindow`/`focusWindow`/`create-chat-window`/托盘聚焦都会过滤截图窗口；
  renderer 在 `ConfigProvider` 之前分流 `#/screenshot`，不会触发 ACP/会话副作用；`index.html` 跳过启动闪屏。
- 测试：`src/screenshot/geometry.test.ts` 10 个用例。

### 4.2 未做 / 风险

- 窗口/控件级自动识别（微信/QQ 的“鼠标下窗口高亮”）：Electron 不提供窗口屏幕坐标，
  需要 Windows PowerShell（`WindowFromPoint` + `DwmGetWindowAttribute`）或原生模块；列为 TODO。
- 跨显示器框选：当前每屏独立覆盖层，不支持一次选区跨两块屏。
- 截图时会把 Crane 自身窗口也截进去（可接受，按 Region 选择）；“隐藏自身再截图”列为 TODO。
- 未在真实桌面验证：多屏混合 DPI、Windows 圆角、剪贴板图片能否被 `ChatInput` 的粘贴逻辑读到。
- 保存/错误对话框文案目前是英文（主进程无 i18n 机制），可后续通过请求体传入标题/过滤器名。

## 5. 权限审批与沙箱

### 5.1 模式现状

| 模式 | 引擎行为 | UI 入口 |
|---|---|---|
| `auto`（Autonomous，放手） | 直接放行所有工具；本次修正后仍尊重 `NeverAllow` | 设置 → Chat → Default Mode |
| `approve`（Manual，默认审批） | 所有未显式 `AlwaysAllow` 的工具都要审批 | 同上 |
| `smart_approve`（Smart） | read-only 注解自动放行 + LLM 判断 | 同上 |

- 审批链路：引擎 `session/request_permission` → `acp/permissionRequests.ts` → `ToolApprovalButtons`
  → 选项回传 `allow_once/allow_always/reject_once/reject_always`。拒绝会生成错误响应，工具不会执行。
- 工具级 allowlist 存在：`permission.yaml` 的 `always_allow/ask_before/never_allow`。

### 5.2 已修

- 审批卡新增「永不允许」（`always_deny`），此前只能去设置页配置。
- 审批回放缓存加 200 条上限。
- 设置 → Chat 新增「权限规则」入口，原先 `/permission` 路由无法从 UI 到达。
- 引擎：`auto` 模式先检查 `NeverAllow` 再放行（补丁 0006），避免“设了永不却照跑”。

### 5.3 缺口

1. **会话级模式切换未接线**：引擎 `NewSessionResponse` 带 `modes`/`configOptions`，支持
   `session/set_mode` 与 `set_config_option("mode")`；前端丢弃这些字段，`Session.goose_mode`
   永远 undefined。改设置只影响新会话。
2. **默认模式是 `auto`**：首次使用即全自动 + 无沙箱。
3. **没有沙箱**：Windows 上 `cmd /C` 以当前用户权限执行；macOS/Linux 同样无 seatbelt/landlock。
4. `hx-acp`（GPUI 实验线）收到 server request 一律回 `cancelled`，方法名也写错，跨端审批不可用。
5. `hx-module` 的 `fs/net/exec` capability 只声明不校验。
6. 审批卡没有超时；`auto` 下 PermissionModal 把 `null` 权限显示成 “Ask before”，有误导。
7. 损坏的 `permission.yaml` 会让引擎 panic（上游行为）。

## 6. 记忆能力

### 6.1 短期

- 自动压缩阈值/上限、手动 `/compact`、`Context Xray` 都在。
- 已修：阈值允许 0（关闭）、Compact 按钮跟随 `GOOSE_SLASH_COMMANDS_ENABLED` 禁用、
  provider 自管上下文时隐藏 Compact。
- 缺口：无法设置 `GOOSE_CONTEXT_LIMIT`；Xray 没有 memory 分类；压缩点没有消息分隔标记。

### 6.2 长期

- memory 扩展（`remember_memory`/`retrieve_memories`/…）和 `chatrecall` 都编译在引擎里，
  memory 默认关闭、chatrecall 默认关闭且原先不在 bundle 清单里（已加入，默认关闭）。
- **已知缺陷**：`goose-mcp` 的 `APP_STRATEGY` 仍是 `Block/goose`，全局记忆可能落在旧目录
  （`%APPDATA%\Block\goose\config\memory`），与 Crane 目录迁移不一致。需要引擎补丁 + 实机验证。
- 没有记忆管理界面（查看/编辑/删除、local/global 区分）。
- 本地记忆不会自动注入，只有全局记忆进系统提示；工具可以检索。

### 6.3 经验

- Recipes/Skills/Prompts 可用；`.goosehints` 编辑的是窗口初始工作目录，不是当前会话目录；
  全局 hints 没有入口。
- 没有“把当前会话保存为 Recipe”的入口；没有自动学习/会话总结写回记忆。

## 7. 死代码 / 重复实现 / 半截功能

已清理：

- `CostTracker`（上一轮，定价功能整体移除）
- `EnvironmentBadge`、`ConversationLimitsDropdown`（无任何 import）
- `ConfigureApproveMode`（`isDialogOpen` 永远为 false，组件不可达）

仍存在：

| 类型 | 位置 | 说明 |
|---|---|---|
| 重复清单 | `src/built-in-extensions.json` 与 `components/settings/extensions/bundled-extensions.json` | 两份内容近似、已出现文案漂移；应合并或生成 |
| 半截功能 | `hx-acp` 权限回调 | 一律 cancelled、方法名错误、广播缺 id |
| 半截功能 | `session.goose_mode` / `sessionInfo.gooseMode` | 有类型定义，无生产者/消费者 |
| 半截功能 | `hx-module` capability | 只读 manifest，不执行 |
| 文档缺失 | `patches/goose/0004-windows-console-gbk-output.md` | `goose.lock.json` 记了补丁但没有补丁文档（本次补上） |
| 未跟踪目录 | 仓库根 `.tmp-nsis-test/` | 测试残留，未纳入 git，建议清理 |

## 8. 前后端对接检查

| 链路 | 状态 |
|---|---|
| 聊天/会话/模型 | 通 |
| 审批请求 | 通；缺会话级模式 |
| 截图 → 剪贴板 → 聊天粘贴 | 代码链路存在，未实机验证 |
| 记忆扩展 → UI | 只有扩展开关，无管理界面 |
| chatrecall → UI | 只有开关（新加入 bundle 清单），无专门入口 |
| `.goosehints` | 通，但作用域是窗口初始目录 |
| 模块 capability → 执行侧 | 未接线 |
| 定价/费用 | 已整体移除（上一轮） |

## 9. 验证与基线

- `pnpm typecheck`：通过。
- 改动文件 `eslint --max-warnings 0`：通过。
- `pnpm test:run`：失败集合与改动前一致（28 个，均为历史/环境问题）；截图几何与 Hub 等新增相关测试通过。
- `pnpm i18n:check`：`en.json` 一致性通过；语言目录校验仍因历史缺口失败（de/es/… 缺 `modulesView.*` 等），与本次无关。
- 引擎：`cargo check` / `cargo test developer::` 通过；release 构建与替换记录见补丁文档与 `goose.lock.json`。
- 未做：真实桌面交互回归（截图、审批、剪贴板、三主题视觉），引擎替换后的端到端会话。
