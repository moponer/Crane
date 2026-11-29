# AGENTS.md — Crane

给在本仓库工作的 agent 的常驻说明。**本仓库是全新重构项目（Crane），与存档的老项目
Hermix Desktop 无关**；老项目代码只在 `F:\spiker\hermix-desktop-archive\` 与
`F:\spiker\hermix-desktop` 里，不要从那里复制旧实现当参考默认值。

## 1. 项目一句话

Crane = Electron 外壳（fork goose `ui/desktop`）+ Rust 引擎 `crane-engine.exe`
（goose v1.61.1 源码编译）+ `hx-module` 模块系统，Windows 桌面、本地优先。

## 2. 布局与边界

| 路径 | 说明 |
|---|---|
| `apps/desktop` | 唯一主界面（Electron + React 19 + TS + Vite + Tailwind）。`package.json` 的 `name` 是 `crane-app`，版本号跟随底座 1.61.1 |
| `apps/goose-acp-client` | ACP 客户端类型，构建产物由 `pnpm install` 的 postinstall 生成 |
| `apps/goose-binary/*` | 平台二进制分发壳（darwin/linux 包在 Windows 上会有 platform 警告，正常） |
| `crates/hx-acp`、`crates/hx-module` | Rust 侧 ACP 客户端与模块系统，改动要跑 `cargo check` |
| `crates/hx-shell` | GPUI 实验线，**非主路径**，改动前先确认是否值得 |
| `vendor/`、`target/`、`third_party/` | 产物/底座源码，全部 gitignore，不进库 |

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
```

- Node 26 可用但会报 engine 警告（要求 ^24.22.3）；pnpm 用 10.30+。
- `pnpm --dir apps/desktop run start` 依赖根部 `justfile`（当前不存在），别用它，用 `start-gui`。
- **启动 dev 前先退出安装版 Crane**：两者共用 userData，会抢 Chromium 缓存
  并报 `Unable to move the cache (0x5)`，dev 窗口起不来。

## 4. 提交门禁

- 改 TS/TSX：`pnpm typecheck` 必须过；涉及逻辑再补 `pnpm test:run`。
- 改 Rust：`cargo check --workspace --all-targets` 必须过。
- 改 i18n：`pnpm lint:check` 里含 i18n 检查。
- 不要提交 `node_modules/`、`target/`、`vendor/`、`third_party/`、`out/`、`.env*`。

## 5. 前端约定

- **主题令牌唯一来源**：`apps/desktop/src/theme/theme-tokens.ts`（light / dark / aura 三套）。
  不要在组件里写死色值；语义 token 已经注册在 `styles/main.css` 的 `@theme inline` 里，
  直接用 `bg-background-info`、`text-text-primary` 这类工具类。
- 浅色主题是 Notion 纸墨风：白纸内容区 + 暖灰栏架 + Notion 蓝（`#2383e2`）作主色；
  别把状态绿（`--color-*-success: #0f7b6c`）当主色调。
- 界面文案英文源 + i18n 编译产物；面向用户的新文案走 `defineMessages`，不要裸字符串。
- 组件名里保留 `Goose*`（`GooseLogo`、`GooseMessage` 等）是历史包袱，重命名要单独立项。

## 6. 引擎与底座

- goose 版本、sha256、编译命令、补丁清单一律以 `goose.lock.json` 为准，改版本先改它。
- 对 goose 源码的改动必须写成 `patches/goose/NNNN-*.md`（原文 + 重放步骤 + 日期）。
- 引擎二进制从 `vendor/goose/<version>/` 解析；`goose.lock.json` 里的 sha256 校验不过就不要跑。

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
