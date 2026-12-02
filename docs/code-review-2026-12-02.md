# Crane 全面代码审查报告

- **日期**：2026-12-02
- **方法**：[code-review-skill](https://github.com/awesome-skills/code-review-skill)（已安装到 `C:\Users\Administrator\.agents\skills\code-review-skill`），按其四阶段流程（上下文收集 → 高层审查 → 逐行审查 → 汇总结论）执行；三个并行子代理分别覆盖 Rust 侧、Electron 主进程/安全、React 渲染层；主代理补充门禁、构建脚本与仓库卫生检查。
- **范围**：`apps/desktop`（React 19 + TS，558 文件，覆盖主进程全量 + 核心渲染模块）、`crates/hx-*`（Rust，16 文件全量）、`engine/goose` 的 14 个未提交改动文件、`scripts/`、`goose.lock.json`。
- **严重度**：🔴 blocking（必须修） / 🟡 important（应修） / 🟢 nit（可选） / 💡 建议 / 🎉 praise。

## 门禁结果（客观信号）

| 门禁 | 结果 |
|---|---|
| `pnpm typecheck` | ✅ 通过 |
| `pnpm lint:check`（eslint + i18n，16 locale 1898 条） | ✅ 通过 |
| `pnpm test:run`（vitest，1171 用例） | ⚠️ 4 失败 → 已归因：1 个过时测试（已修，见下）；其余为 F 盘满导致（ENOSPC / 超时） |
| `cargo check --workspace --all-targets`（根） | ✅ 通过（1m29s） |
| `cargo check -p goose --all-targets`（engine） | ✅ 通过（磁盘清理后重跑，6m31s，仅测试代码 dead-code 警告） |

**环境阻塞（已解决）**：F 盘 0 字节可用导致 engine 编译与部分测试失败。已清理约 **142 GB** Rust 构建缓存（明细见文末）。

## 🔴 Blocking

### E1. `shell.openPath` 打开渲染层任意路径 = 任意程序执行原语
- [main.ts:3468-3475](../apps/desktop/src/main.ts#L3468)（`open-directory-in-explorer`）、[main.ts:2035-2041](../apps/desktop/src/main.ts#L2035)（`preview:open`）
- Windows 上 `openPath` 走 ShellExecute "open"，对 `.exe/.bat/.cmd` 就是执行。渲染层大量渲染 LLM 输出的 Markdown/扩展内容，一旦被 XSS 击穿即获得"启动任意可执行文件"原语，与 E2 组成完整 RCE 链。
- 修复：① 两处过 `requireRegularRendererWindow`（`open-directory-in-explorer` 目前完全没有 sender 校验）；② 先 `fs.stat` 确认 `isDirectory()`；③ 拒绝可执行扩展名。

### E2. IPC 文件桥接面允许任意路径读写，与 `.cranehints` 沙箱严重不对称
- [main.ts:2743-2755](../apps/desktop/src/main.ts#L2743)（`write-file` 任意绝对路径写）、[main.ts:2758-2789](../apps/desktop/src/main.ts#L2758)（`ensure-directory`/`list-files`）、[main.ts:2095-2139](../apps/desktop/src/main.ts#L2095)（`preview:read` 任意读，含 `.env`/密钥）
- 仅校验"来自已注册窗口"，不校验路径在窗口绑定工作目录内。对比 [desktopFileAccess.ts](../apps/desktop/src/desktopFileAccess.ts) 为 `.cranehints` 做的 dev/ino + O_NOFOLLOW + realpath 硬化，落差明显。
- 修复：通用文件 IO 引入同级目录白名单（工作目录 + userData + 显式选择路径），至少 `write-file` 收紧到 userData/工作目录。

### R1. hx-acp 把 JSON-RPC error 响应静默当作成功
- [crates/hx-acp/src/lib.rs:130-152](../crates/hx-acp/src/lib.rs#L130-L152)：`classify_line` 只看有无 `method` 分类，`{"id":N,"error":{...}}` 被归为 `Response{id, result: Null}`，错误码/消息全丢。`prompt()` 返回 `Ok(Null)` 无法区分"无返回值"和"服务端报错"。
- 修复：检查 `value.get("error")`，新增 `Incoming::Error` 变体，`request()` 映射为 `Err`。

## 🟡 Important

### Electron 主进程 / 安全
1. **权限白名单挂错 session**：[main.ts:2922-2935](../apps/desktop/src/main.ts#L2922) 的 permission handler 只设在 `session.defaultSession`，而所有窗口实际用 `persist:goose`——权限最小化对真实 UI session 完全未生效。对 `persist:goose` 同样设置两个 handler。
2. **`close-window` 双 handler 语义冲突**：[recipeHash.ts:41-46](../apps/desktop/src/utils/recipeHash.ts#L41)（import 副作用注册，关"焦点窗口"）+ [main.ts:3355-3360](../apps/desktop/src/main.ts#L3355)（关 sender 窗口）。多窗口下可能关错窗口。删除 recipeHash 中的历史遗留注册。
3. **`get-setting` 无来源校验即可取回后端密钥**：[main.ts:2167-2170](../apps/desktop/src/main.ts#L2167)，截图覆盖层等低信任窗口也能读到 `externalGoosed.secret`；对比 `get-secret-key` 的租约模型。加 `requireRegularRendererWindow` 或脱敏。
4. **热键持久化值无格式校验**：[settings.ts:111-131](../apps/desktop/src/utils/settings.ts#L111) merge 无 accelerator 校验，[main.ts:3043](../apps/desktop/src/main.ts#L3043)/3188 的菜单构建无 try/catch——settings.json 损坏可能导致启动即崩（菜单路径，**猜测**）。加正则白名单过滤 + 回退默认值。
5. **deeplink `crane://recipe?config=...` 接受任意外部配置**：[main.ts:493-509](../apps/desktop/src/main.ts#L493)，仅靠 recipe hash 首次确认兜底（渲染层行为未审，**猜测**）。强制走与文件导入相同的确认 UI 并标注来源。

### Rust crates（hx-module / hx-acp）
6. **权限请求注册/广播竞态**：[hx-acp/src/lib.rs:252-261](../crates/hx-acp/src/lib.rs#L252) 先广播后 insert，用户应答可能被拒（"服务端请求已结束"）→ 卡到 10 分钟超时。先 insert 再广播。
7. **读循环吞 IO 错误**：[hx-acp/src/lib.rs:231](../crates/hx-acp/src/lib.rs#L231) `while let Ok(Some(...))` 管道破裂静默退出。改 `loop + match` 并 `tracing::warn!`。
8. **"坏文件即丢状态"三连击**（同一反模式）：
   - [install.rs:216-221](../crates/hx-module/src/install.rs#L216)：installed.json 损坏 → 下次写入静默清空全部安装记录；
   - [registry.rs:131-137](../crates/hx-module/src/registry.rs#L131)：state.json 损坏 → 所有模块复活为默认启用（含自动停用的）；
   - [host.rs:283-309](../crates/hx-module/src/host.rs#L283)：crash.json 读写错误全静默。
   - 统一改为：解析失败备份 `.bak` + warn + 拒绝用空表覆盖。
9. **`HttpDownloader` 无超时无大小上限**：[install.rs:31-43](../crates/hx-module/src/install.rs#L31)，慢速服务器可永久挂起；zip 全量读入内存（512MB 解压上限在下载后才生效）。用 `AgentBuilder::timeout_*` + 流式限额。
10. **字符串匹配识别"进程死亡"**：[host.rs:203](../crates/hx-module/src/host.rs#L203) `error.contains("写入模块失败")`——错误文案一改重试逻辑就失效。改结构化错误 enum。

### engine/goose（未提交的 14 文件改动）
11. **压缩后 subdir hints 永久丢失**：hint 消息会作为 conversation effect 持久化，但压缩判定 `is_archived`（[compaction/mod.rs:157-159](../engine/goose/crates/oi-kit-agent/src/compaction/mod.rs#L157)）只豁免 turn_context 不豁免 subdir_hints；归档后 `agent_visible=false` 而 [ops_subdirectory_hints.rs:56-63](../engine/goose/crates/goose/src/agents/state_machine/ops_subdirectory_hints.rs#L56) 的去重不看 `agent_visible` → 目录"已发射"永不重发。修复：`is_archived` 同样豁免 `is_subdir_hints()`，或去重时过滤 `is_agent_visible()`。
12. **hints 正文可伪造"已覆盖目录"**：[load_hints.rs:38-46](../engine/goose/crates/goose/src/hints/load_hints.rs#L38) 按标题行文本回解目录集合，hint 文件内容里出现同格式行即可**抑制**该目录真实 hints 注入。修复：已发射目录存消息 metadata，文本解析仅作 legacy 回退。
13. **subdir hints 内容绕过注入扫描**：[adversary_inspector.rs:202-240](../engine/goose/crates/goose/src/security/adversary_inspector.rs#L202)、[scanner.rs:382-386](../engine/goose/crates/goose/src/security/scanner.rs#L386) 都按 metadata 跳过 subdir hints。被诱导触碰的目录里的恶意 `.goosehints` 将以 agent-visible user 消息注入且不扫描。建议首次发射处对 `hint_parts` 跑一次注入扫描。
14. **patch 文档脱节**：[0014](../patches/goose/0014-subdir-hints-dedup-memory-budget.md) 描述的 extras-key 去重机制已被本次 diff 整体改为尾随消息机制。按仓库规约补 0015 或更新 0014；`goose.lock.json` 的 patches 数组也缺 0014 记录，且 note 内路径写的是 `next/patches/...` 应为 `patches/...`。

### React 渲染层
15. **截图自动预选窗口在预热复用后失效**：[ScreenshotOverlay.tsx:219-246](../apps/desktop/src/components/screenshot/ScreenshotOverlay.tsx#L219) `autoSelectedRef` 一次性不复位，`applyPayload` 重置其他状态唯独不重置它 → 同一预热窗口第二次截图不再自动预选。回归来自 6106512。修复：`applyPayload` 中复位。
16. **死 token 类名，样式静默失效**：`text-info`/`decoration-info/40`/`prose-a:text-info`（[MarkdownContent.tsx:397,492](../apps/desktop/src/components/MarkdownContent.tsx#L397)、[MessageQueue.tsx:260,307](../apps/desktop/src/components/MessageQueue.tsx#L260)）、`text-iconStandard`（7 处，含 [PermissionRulesModal.tsx:45](../apps/desktop/src/components/settings/permission/PermissionRulesModal.tsx#L45)）——`--color-info`/`iconStandard` 未在 `@theme` 注册，不生成任何样式。改为 `text-text-info`/`text-text-secondary`。
17. **工具结果形状防护缺失**：[ToolCallWithResponse.tsx:177-189](../apps/desktop/src/components/ToolCallWithResponse.tsx#L177) `value.content.filter(...)` 无 `Array.isArray` 防护，畸形数据 TypeError 打穿唯一一层 ErrorBoundary → 整个聊天视图 fallback。`Array.isArray(value?.content) ? ... : []`；根因是 `toolResult: JsonObject` 弱类型，建议判别联合。
18. **写死色值违反 token 约定**（最近改动的核心文件）：[ToolCallWithResponse.tsx:1163](../apps/desktop/src/components/ToolCallWithResponse.tsx#L1163) `bg-blue-400`、[GooseMessage.tsx:236](../apps/desktop/src/components/GooseMessage.tsx#L236) `text-yellow-600`、[ContextXrayDialog.tsx:265](../apps/desktop/src/components/context_xray/ContextXrayDialog.tsx#L265) `text-orange-500`、[ToolCallStatusIndicator.tsx:27-29](../apps/desktop/src/components/ToolCallStatusIndicator.tsx#L27) `bg-green-500/bg-red-500`。全仓约 100 处（多为上游遗留），建议"改哪清哪"。
19. **裸英文文案绕过 defineMessages**：[useChatSession.ts:123,388](../apps/desktop/src/hooks/useChatSession.ts#L123)（toast 标题）、useFileDrop.ts:123,136、useAudioRecorder.ts:280。zh-CN 用户会看到英文。
20. **PermissionRulesModal 异步无错误处理**：[PermissionRulesModal.tsx:99-104](../apps/desktop/src/components/settings/permission/PermissionRulesModal.tsx#L99) floating promise，失败静默空列表无重试；41-44 行 `<h3>` 嵌 `<button>` 不符合 HTML 内容模型。

## 🟢 Nit（精选）

- [hx-acp lib.rs:262-276](../crates/hx-acp/src/lib.rs#L262)：每个权限请求 spawn 10 分钟 sleep，已应答也不取消。
- [hx-module host.rs:245-250](../crates/hx-module/src/host.rs#L245)：自动停用文案写死 `MAX_QUICK_RESTARTS`(3)，实际触发是第 4 次，差一。
- [hx-module install.rs:344-368](../crates/hx-module/src/install.rs#L344)：`glob_match("*.zip","zip")` 误匹配；163-173 回滚 rename 失败被忽略。
- [main.ts:269-273](../apps/desktop/src/main.ts#L269)：settings.json 非原子写（引擎 permission.yaml 已是 temp+rename，可照抄）。
- [main.ts:2982-2985](../apps/desktop/src/main.ts#L2982)：`Origin: http://localhost:5173` 硬编码且挂错 session（defaultSession），生产也生效。
- [main.ts:1563-1573](../apps/desktop/src/main.ts#L1563)：生产保留 Cmd+R / Cmd+Alt+I。
- [preload.ts:433-447](../apps/desktop/src/preload.ts#L433)：通用 `on/off/emit` 转发削弱通道白名单纪律。
- [ToolCallWithResponse.tsx:1094-1096](../apps/desktop/src/components/ToolCallWithResponse.tsx#L1094)：`ToolContentTabs` 初值只算一次，流式场景结果晚到不切 tab。
- [renderer.tsx:47-48](../apps/desktop/src/renderer.tsx#L47)：截图路由未包 ErrorBoundary。
- [MarkdownContent.tsx:297](../apps/desktop/src/components/MarkdownContent.tsx#L297)：`useMemo` 内 `console.log`；439-459 硬编码中文本地化层绕过 i18n。
- [fetch-goose.ps1:26-29](../scripts/fetch-goose.ps1#L26)：注释称"已存在且校验通过时退出"，实际不校验已存在文件。
- [layout-debug.spec.ts](../apps/desktop/tests/e2e/layout-debug.spec.ts)（未提交）：无断言、硬编码本地会话名，不能作回归门禁。
- [build-engine.js:41-45](../scripts/build-engine.js#L41)：sha256 全量 readFileSync 145MB，可用流。

## 🎉 Praise

- **Electron 基线安全配置教科书级**：全窗口 nodeIntegration:false + contextIsolation:true，fuses 全开（RunAsNode:false、asar 完整性、OnlyLoadAppFromAsar），导航硬化 + 协议黑白名单；引擎 TLS 证书指纹双重核对。
- **hx-module zip 解压三重防护**（enclosed_name + 条目数 + 饱和总量上限）+ uninstall 前置 id 校验 + 对应负向测试。
- **subdir hints 尾随消息设计**：从前缀缓存稳定性出发的架构选择清晰完整，配套边界测试。
- **渲染层并发/生命周期处理成熟**：ScreenshotOverlay 的 payload 序号守卫、useAudioRecorder 的代际对象管理、MessageList 显示上限策略、theme-tokens.ts 的编译期 token 完整性检查。
- **测试密度**：1171 个前端用例、crates 侧真实子进程端到端测试。

## 已执行的修复

- [GooseMessage.test.tsx:88-94](../apps/desktop/src/components/GooseMessage.test.tsx#L88)：工具消息用量显示为**有意移除**（936c5c4，用户决策：执行命令/工具无需展示 token 用量），过时断言已改为 `queryByText('1.5k tok')).not.toBeInTheDocument()`，该文件 5/5 通过。

## 建议修复顺序

1. 🔴 E1 + E2（Electron RCE 链）——先收 `openPath` 校验，再收文件 IO 白名单；
2. 🟡 engine #11（压缩后 hints 永久丢失）——当前未提交改动的正确性问题，合入前修；
3. 🔴 R1（hx-acp JSON-RPC error）——独立小改；
4. 🟡 Electron 权限 session 错位 + close-window 双注册——各几行的小改；
5. 🟡 #8 三连击"坏文件即丢状态"——统一模式一次修；
6. 其余按顺手推进。

## 附记：F 盘清理结果

清理前 0 字节可用 → 清理后 **142.15 GB 可用**。已删除（全部为 gitignored 可重建的构建缓存/测试残留）：

| 路径 | 释放 |
|---|---|
| `F:\spiker\hermix-desktop\target` | 49.77 GB（老项目 Rust 缓存） |
| `F:\spiker\hermix-desktop-archive\...\goose\target` | 47.15 GB |
| `F:\spiker\hermix-desktop-archive\...\goose-target` | 3.27 GB |
| `F:\spiker\hermix-next\target` | 1.99 GB |
| `F:\spiker\hermix-next\engine\goose\target`（大部分） | ~14.3 GB |
| `F:\tmp-rustc`（大部分） | ~0.2 GB |

未动的候选（需要你决定）：
- `F:\下载专区` 53.33 GB、`pagefile.sys` 18 GB（可迁 C: 或限大小）、`devhome` 13.98 GB、`vtools` 11.84 GB、`F:\tmp`（历史 scratch：dsh-spike、hermix-scratch 等）4.13 GB、`.pnpm-store` 4 GB（`pnpm store prune`）、老项目剩余源码约 16 GB（hermix-desktop ≈ 8 GB + 归档 ≈ 8 GB，若确认不再需要可整目录删）。
- `engine/goose/target` 残留 1.84 GB 与 `tmp-rustc` 少量文件被正在运行的构建进程占用，结束后可再清。
