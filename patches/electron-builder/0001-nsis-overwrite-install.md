# electron-builder 补丁 0001 — 修复 NSIS 覆盖安装失败

- 目标：
  - `app-builder-lib/templates/nsis/include/installUtil.nsh`（`handleUninstallResult`）
  - `apps/desktop/electron-builder.nsis.nsh`（自定义 NSIS 宏）
  - `apps/desktop/scripts/patch-electron-builder-nsis.js`（可重放补丁）
- 应用时间：2026-11-30
- 触发：安装包二次安装时报
  `Failed to uninstall old application files. Please try running the installer again. : 2`

## 根因

1. 旧版卸载器在 `--updated` 模式下走 `customRemoveFiles`/`un.atomicRMDir`，
   把 `$INSTDIR` 重命名到 `$PLUGINSDIR\old-install`。
   `un.onInit` 没有调用 `InitPluginsDir`，`$PLUGINSDIR` 为空，
   重命名失败后生成脚本直接 `Abort`，卸载器退出码非 0。
2. 安装器的 `handleUninstallResult` 把任何非 0 退出码当成致命错误：
   弹出 `uninstallFailed` 消息框（**即使 `/S` 静默安装也弹**），然后
   `SetErrorLevel 2` + `Quit`。于是覆盖安装无限失败。

这就是“装过一次以后再装就装不上”的原因；对已经装着旧版的用户，
只修新版卸载器不够（旧卸载器仍然坏），安装器必须能降级继续覆盖。

## 改法

### 1. 自定义宏（`electron-builder.nsis.nsh`）

```nsis
!macro customUnInit
  InitPluginsDir
!macroend

!macro customRemoveFiles
  ${if} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${if} $R0 != 0
      DetailPrint "Old files are busy, falling back to non-atomic removal: $R0"
      SetOutPath $TEMP
      RMDir /r "$INSTDIR"
    ${endif}
  ${else}
    SetOutPath $TEMP
    RMDir /r "$INSTDIR"
  ${endif}
!macroend
```

- `customUnInit` 在 `un.onInit` 末尾执行，补上 `InitPluginsDir`。
- `customRemoveFiles` 替换模板里的同名块：原子重命名失败时**不 Abort**，
  退回 `RMDir /r`。模板本身有 `!ifmacrodef customRemoveFiles` 钩子，无需改上游文件。

### 2. 安装器继续覆盖（`scripts/patch-electron-builder-nsis.js`）

把 `handleUninstallResult` 的失败分支从

```nsis
${if} $R0 != 0
  MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
  DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
  SetErrorLevel 2
  Quit
${endif}
```

改成只记录日志并继续：

```nsis
${if} $R0 != 0
  DetailPrint `Old uninstaller failed (code $R0). Continuing with overwrite install.`
${endif}
```

脚本幂等（检测 `Crane: overwrite install fallback` 标记），
已接到 `pnpm run make:win32-installer` 的前置步骤，`pnpm install` 后无需手工执行。

## 冒烟

新增 `apps/desktop/scripts/smoke-windows-installer.ps1`：

```
pnpm --dir apps/desktop run smoke:installer
```

流程：静默安装 → 静默覆盖安装 → 断言两者 exit code 0、`Crane.exe` 存在且
`LastWriteTime` 前进、引擎 `--version` 正常 → 静默卸载清理。
脚本会拒绝在存在其它真实安装目录或 Crane 正在运行时执行（`-Force` 可跳过）。

## 重放步骤

1. `pnpm install`
2. `node apps/desktop/scripts/patch-electron-builder-nsis.js`
3. `pnpm --dir apps/desktop run package`
4. `pnpm --dir apps/desktop run make:win32-installer`
5. `pnpm --dir apps/desktop run smoke:installer`

## 备注

- 当前 `githubUpdater.ts` 对 installer 安装的目录**主动拒绝** ZIP swap
  （`isInstallerManaged`），所以 Windows 更新仍依赖 NSIS；本次修复是必经路径。
- 安装包仍未签名（没有证书），SmartScreen 会提示；见 TODO。
