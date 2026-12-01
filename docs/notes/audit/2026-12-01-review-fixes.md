# Crane 复审修复记录（2026-12-01）

> 范围：`apps/desktop`、`crates/hx-acp`、`crates/hx-module`、发布/更新脚本与依赖。
> 方式：全量门禁 + 静态审查 + 针对性回归测试；未做真实桌面交互回归。
> 关联：`2026-11-30-crane-audit.md`、`2026-11-30-todo.md`。

## 门禁结果

| 检查 | 结果 |
|---|---|
| `pnpm lint:check` | 通过（typecheck + eslint + i18n，1855 条消息） |
| `pnpm test:run` | 通过（132 个文件，1122 通过 / 19 跳过） |
| `cargo check --workspace --all-targets` | 通过，无警告 |
| `cargo clippy --workspace --all-targets` | 通过，无警告 |
| `cargo fmt --all -- --check` | 通过 |
| `cargo test --workspace` | 通过 |

## 功能缺陷

- **`crane://` 深链被拒**：扩展深链协议校验写成 `goose:`，所有合法 crane 链接都被判为 Invalid Protocol。
- **自定义供应商请求头占位符**：输入框硬编码中文 `请求头名称`，其他语言用户也会看到中文。
- **更新源错误**：`githubUpdater`、`autoUpdater`、`forge.config.ts` 默认仓库为占位的 `crane/crane`，实际 release 在 `moponer/Crane`，自动更新永远查不到版本。
- **发布脚本命名**：macOS/Windows 清单脚本与校验脚本仍使用 Goose 产物名，Crane 构建会失败。
- **权限弹窗默认值**：工具未显式设置权限时固定显示 `Ask before`，现改为 `Default (follows mode)`。
- **截图原生对话框**：保存对话框与 macOS 屏幕录制提示固定英文，现跟随界面语言（中文/英文）。
- **调度提示**：调度表单补充“定时任务始终全自动运行、跳过审批”的说明。

## 安全加固

- **渲染层导航**：新增 `will-navigate` / `will-redirect` 防护，只允许应用自身文档树；其余 URL 交给系统浏览器，避免第三方页面拿到 preload 桥。
- **权限白名单**：Electron 权限请求从“全部放行”改为仅允许 `media`、`notifications`、剪贴板、`fullscreen`、`pointerLock`。
- **敏感 IPC**：`preview:*`、`write-file`、`ensure-directory`、`list-files` 增加来源窗口/主框架/URL 校验与参数类型校验。
- **`hx-module` 卸载路径穿越**：`uninstall(id)` 复用 manifest 的 id 校验，拒绝 `../`。
- **zip 解压**：限制条目数与实际解压字节数（512 MiB），防 zip 炸弹。
- **模块子进程管道**：Supervisor 不再保留无人读取的 stdout/stderr 管道，避免模块输出阻塞。
- **更新包大小**：更新下载增加 2 GiB 上限，超限取消流并返回错误。
- **CSP**：增加 `script-src-attr 'none'` 与 `frame-ancestors 'none'`。主题启动脚本已移到 `public/boot-theme.js`（外部脚本），生产构建移除 `script-src 'unsafe-inline'`；开发态保留以兼容 Vite React refresh 内联 preamble。
- **依赖**：覆盖 `path-to-regexp` 到 8.4.0，修复 ReDoS / 顺序可选组 DoS。

## `hx-acp` 审批桥

- 按 ACP v1 使用 `session/request_permission`（兼容旧驼峰）。
- 广播带 request id，新增 `respond` / `respond_permission` 回传选择。
- 无订阅方或 10 分钟未回传自动取消。
- 子进程退出时让所有等待中的请求立即失败；写入失败清理 pending。

## 依赖审计剩余项

- **zod（high）**：命中 `@mcp-ui/client` 的 zod 3.25.76；公告代码路径属于 zod v4，强升 v4 会破坏 MCP SDK 的 v3 接口，暂不处理。
- **katex（low）**：公告仅在 `trust: true` 时可用；项目未开启 trust，升 0.18 有 CSS class 前缀 breaking change，暂缓。

## 仍待决策

- `hx-module` 的 `fs/net/exec` capability 只能靠 OS 级隔离落地。
- 沙箱策略：已采用方案 B（新会话默认 `approve` + 设置页明示无沙箱，`patches/goose/0013`）。
- MCP App 代理 secret 仍在 iframe URL 查询串，属上游设计。
- 安装包无代码签名，更新无签名/哈希校验。
- `tools/permissions/set` 已支持 `default` 清除用户级覆盖（`patches/goose/0012`）；权限仍是全局 `permission.yaml`，不是会话级。

## 并发说明

本次复审期间另一个会话并行推进了记忆体检、全局提示编辑器等特性；相关提交与本轮修复交错，
最终门禁是在双方都收敛后重新全量跑通的结果。
