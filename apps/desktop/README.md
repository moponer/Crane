# Crane Desktop

Crane 的桌面壳：Electron + React 19 + Vite + Tailwind 4。

> **基于 goose v1.61.1 (Apache-2.0) 二次开发** —— 上游仓库
> [aaif-goose/goose](https://github.com/aaif-goose/goose)，fork 范围与修改摘要见
> [NOTICE](./NOTICE)。引擎（goose）不在此仓库构建，由 `next/goose.lock.json` 钉版本。

## 开发运行

```powershell
cd next/apps
$env:GOOSE_BINARY = "F:\spiker\hermix-next\next\vendor\goose\1.61.1\goose-package\goose.exe"
pnpm --filter crane-app run start-gui
```

- `GOOSE_BINARY` 仅开发态生效（打包版从 `resources/bin/goose(.exe)` 解析）。
- 首次 `pnpm install` 后如缺 `node_modules/electron/dist/electron.exe`：
  `node node_modules/electron/install.js`（需代理）。
- 窗口在 React ready 后才显示，冷启动到可见约 40-60s，属正常。

## 打包

```powershell
pnpm --filter crane-app run make            # electron-forge（zip/dmg/deb/rpm/flatpak）
pnpm --filter crane-app run make:win32-installer  # NSIS 安装包（electron-builder）
```

Windows 安装包 appId 为 `dev.crane.desktop`（见 `electron-builder.nsis.yml`），
与上游 goose 安装互不覆盖。自动更新已关闭（`src/updates.ts`），自有发布通道建立后在
`src/utils/autoUpdater.ts` 恢复。

## 已知上游保留项

- 引擎内部命名（`goose serve`、`GOOSE_*` 环境变量、`.goosehints` 约定）保持上游原名，
  属功能面而非品牌面。
- 代码级组件名（`GooseLogo`、`LoadingGoose` 等）保留以减少 fork 合并冲突，其视觉已是
  Crane 字形。
