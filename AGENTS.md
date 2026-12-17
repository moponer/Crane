# AGENTS.md — Crane

给在本仓库工作的 agent 的常驻说明。**本仓库是全新重构项目（Crane），与存档的老项目
Hermix Desktop 无关**；老项目代码只在 `<存档目录>\hermix-desktop-archive\` 与
`<存档目录>\hermix-desktop` 里，不要从那里复制旧实现当参考默认值。

## 1. 项目一句话

Crane = Electron 外壳（fork goose `ui/desktop`）+ Rust 引擎 `crane-engine.exe`
（goose v1.61.1 源码编译），Windows 桌面、本地优先。扩展工具走 goose 原生 MCP 机制。

## 2. 布局与边界

| 路径 | 说明 |
|---|---|
| `apps/desktop` | 唯一主界面（Electron + React 19 + TS + Vite + Tailwind）。`package.json` 的 `name` 是 `crane-app`，版本号跟随底座 1.61.1 |
| `apps/goose-acp-client` | ACP 客户端类型，构建产物由 `pnpm install` 的 postinstall 生成 |
| `apps/goose-binary/*` | 平台二进制分发壳（darwin/linux 包在 Windows 上会有 platform 警告，正常） |
| `crates/hx-acp` | Rust 侧 ACP 客户端，改动要跑 `cargo check` |
| `crates/hx-shell` | GPUI 实验线，**非主路径**，改动前先确认是否值得 |
| `engine/goose` | goose v1.61.1 源码（含 Crane 补丁），**正式跟踪**；改引擎直接改这里 |
| `vendor/`、`target/` | 构建产物，全部 gitignore，不进库 |

## 3. 命令

```powershell
# 前端
cd apps; pnpm install
pnpm --dir apps/desktop run start-gui     # dev
pnpm typecheck                            # 在 apps/desktop 下
pnpm lint:check
pnpm test:run

# Rust
cargo check --workspace --all-targets

# 引擎（engine/goose → apps/desktop/src/bin + vendor）
pnpm --dir apps/desktop run engine:build
pnpm --dir apps/desktop run engine:check
```

- Node 26 可用但会报 engine 警告（要求 ^24.22.3）；pnpm 用 10.30+。
- `pnpm --dir apps/desktop run start` 依赖根部 `justfile`（当前不存在），别用它，用 `start-gui`。
- **启动 dev 前先退出安装版 Crane**：两者共用 userData，会抢 Chromium 缓存
  并报 `Unable to move the cache (0x5)`，dev 窗口起不来。

## 4. 提交门禁

- 改 TS/TSX：`pnpm typecheck` 必须过；涉及逻辑再补 `pnpm test:run`。
- 改 Rust：`cargo check --workspace --all-targets` 必须过。
- 改 `engine/goose`：`pnpm --dir apps/desktop run engine:build` 必须过；只改 UI 不需要重编引擎。
- 改 i18n：`pnpm lint:check` 里含 i18n 检查。
- 隐私：`pnpm lint:check` 里含 `scripts/check-privacy-leaks.js --all`；仓库是公开的，
  本机用户名/盘符路径、凭据、个人邮箱一律用 `<占位>`，不要写真实值。
- 首次克隆后执行 `node scripts/install-git-hooks.js`（或 `pnpm --dir apps/desktop run hooks:install`），
  它把 `core.hooksPath` 指向仓库内 `scripts/githooks/`，`git commit` 时自动只扫暂存区；
  `git commit --no-verify` 可绕过（确认是误报时用，不要习惯性用）。
- 不要提交 `node_modules/`、`target/`、`vendor/`、`out/`、`.env*`。

## 5. 前端约定

> 改动/开发「应用」（Apps 页的 HTML 应用）前，先读 `docs/developing-apps.md`：
> 应用迭代走数据目录 HTML + `app_updated` 热刷新链路，不要重启主程序、不要替换 app.asar。

- **主题令牌唯一来源**：`apps/desktop/src/theme/theme-tokens.ts`（light / dark 两套）。
  不要在组件里写死色值；语义 token 已经注册在 `styles/main.css` 的 `@theme inline` 里，
  直接用 `bg-background-info`、`text-text-primary` 这类工具类。
- **字体**：正文 Inter（`src/assets/fonts/InterVariable.ttf`），代码 IBM Plex Mono；
  中文按系统回退微软雅黑 / PingFang / Noto Sans CJK。不要在组件里另写字体栈。
- 浅色主题是 Notion 纸墨风：白纸内容区 + 暖灰栏架 + Notion 蓝（`#2383e2`）作主色；
  别把状态绿（`--color-*-success: #0f7b6c`）当主色调。
- 界面文案英文源 + i18n 编译产物；面向用户的新文案走 `defineMessages`，不要裸字符串。
- 组件名里保留 `Goose*`（`GooseLogo`、`GooseMessage` 等）是历史包袱，重命名要单独立项。

## 5.1 前端功能入口（改动前先定位）

- 截图：默认热键 `CommandOrControl+Shift+A`，默认值在 `src/utils/settings.ts`；
  主进程与覆盖层在 `src/screenshot/`，渲染层在 `src/components/screenshot/`。
- 权限规则：设置 → Chat → 权限规则（`PermissionRulesModal`）。工具权限写全局
  `permission.yaml`，不是会话级；`tools/permissions/set` 的 `default` 表示清除覆盖。
- 记忆：设置 → Memory；引擎侧常驻注入在 `engine/goose/crates/goose/src/agents/prompt_manager.rs`。
- 上下文透视（Xray）：`src/components/context_xray/`，分类文案与颜色在 `categories.ts`。
- Remote Host：`src/remote-host/`（桌面主动出站 Relay + loopback ACP，backend 固定 `crane`），
  接入配置与契约见该目录 `README.md`；主进程装配在 `src/remoteHostRuntime.ts`。

## 6. 引擎与底座

- goose 源码在 `engine/goose`（上游 v1.61.1 + Crane 补丁），**已纳入仓库**；改引擎直接改这里。
- 版本、feature、sha256、校验命令一律以 `goose.lock.json` 为准，升级上游先改它。
- 构建：`pnpm --dir apps/desktop run engine:build`。脚本会 cargo build，并把 `crane-engine` 拷到
  `apps/desktop/src/bin/`（开发 + 打包 extraResource）和 `vendor/goose/<version>/goose-package/`；
  `engine:build -- --update-lock` 会写回新的 size/sha256，`engine:check` 用于校验产物。
- 对上游行为有长期影响的改动，仍在 `patches/goose/NNNN-*.md` 留原文、重放步骤与日期。
- 本机工具链/镜像/链接器路径放仓库根的 `engine.local.toml`（gitignore），构建脚本会自动
  通过 `cargo --config` 传入，不要把它提交进来。

## 7. 远端

- `origin` → GitHub `moponer/Crane`（HTTPS，走本机代理 `127.0.0.1:7890`，
  git 需带 `-c http.proxy=... -c http.schannelCheckRevoke=false`）
- `gitee` → `git@gitee.com:cena926/crane.git`（**必须 SSH**，HTTPS 会 403）
- GitHub 偶发瞬断：单次 push/ls-remote 失败先重试，不要立刻判定失败；确需重写历史（如迁移仓库）才用 `--force`，并在回复里说明原因。
- 老仓库 `moponer/Hermix-Desktop`、`cena926/hermix-desktop` 已转私有，仅作档案，不要推东西过去。

## 8. 风格

- 回复、提交信息、文档默认中文；代码与路径保持原文。
- 提交信息用 conventional commits（`feat:` / `fix:` / `chore:` / `docs:`），一个提交一件事。
- 没有验证过的结论不要说成已验证；猜测要标成猜测。

## 9. 工具与检索

- **递归扫描坚决禁止 PowerShell**：不得使用 `Get-ChildItem -Recurse`、`gci -Recurse`、
  `dir /s` 或等价的 PowerShell 递归管道扫描目录。产品代码、脚本和 agent 操作都适用。
- 递归搜索文件内容用 grep 工具（走 ripgrep，自动跳过 `node_modules/`、`target/`、
  `vendor/`）；找文件用 glob。**不要在仓库根或大目录用
  `Get-ChildItem -Recurse` + `Select-String`**，几十万文件必然超时。
- 桌面端需要递归扫描时，在主进程用 ripgrep 或 `ignore` 语义的遍历，并设置深度/结果预算；
  禁止 spawn PowerShell 做扫描。
- PowerShell 只用于单路径/单层操作，以及进程、服务、端口、环境变量查询。
- 搜索 `crane-cloud/`、`engine/goose/` 这类大目录时同样优先用 grep/glob。
