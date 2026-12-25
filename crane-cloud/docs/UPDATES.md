# 桌面端内置更新

桌面端自动更新走自有服务器 `https://hermix.cssso.com/updates/`，**不使用 GitHub
Releases**：GitHub Release 只放安装包，没有 electron-updater 需要的 channel 清单，
GitHub provider 无法解析出版本。上游 goose 的更新源绝不能启用（会把用户升级回 goose）。

## 更新源

公开、无需登录：

| 接口 | 用途 |
|---|---|
| `GET /updates/installer.yml` | 安装包渠道清单（NSIS 安装版） |
| `GET /updates/latest.yml` | ZIP 版清单（内容同上） |
| `GET /updates/Crane-win32-x64-setup.exe` | 安装包本体 |

清单内容由服务端根据目录里的安装包即时计算 sha512/size，形如：

```yaml
version: "1.61.10"
files:
  - url: "Crane-win32-x64-setup.exe"
    sha512: "..."
    size: 123456789
path: "Crane-win32-x64-setup.exe"
sha512: "..."
releaseDate: "..."
```

## 发布新版本

1. 打包（产出 `apps/desktop/out/make/nsis/win32/x64/Crane-win32-x64-setup.exe`）：

   ```powershell
   pnpm --dir apps/desktop run make:win32-installer
   ```

2. 把安装包复制到服务器的更新目录，路径以服务端 `.env` 的 `UPDATE_ASSETS_DIR` 为准
   （生产为 `/www/wwwroot/crane-cloud/updates`）：

   ```bash
   scp Crane-win32-x64-setup.exe \
     <user>@<server>:/www/wwwroot/crane-cloud/updates/Crane-win32-x64-setup.exe
   ```

   文件名必须保持 `Crane-win32-x64-setup.exe`：清单里写的就是这个名字，改名后
   `/updates/<file>` 的严格白名单会 404。

3. 用管理员身份发布版本（会写入 `release.json` 并生成两个 yml）：

   ```bash
   curl -X POST https://hermix.cssso.com/v1/admin/updates/publish \
     -H 'Content-Type: application/json' \
     -H "x-crane-admin-key: $ADMIN_API_KEY" \
     -d '{"version":"<version>"}'
   ```

   也可以改用后台登录拿到的会话 Cookie（`-b 'crane_admin_session=<token>'`），
   但 `x-crane-admin-key` 不需要先登录，脚本里更省事。两者都在服务端
   `.env` 的 `ADMIN_API_KEY` / 管理账号下校验，见 `apps/api/src/admin/auth.ts`。

   返回 `version / installer / size / sha512`，核对 sha512 与安装包一致。

4. 客户端在设置 → 关于 → 检查更新，或下次启动自动检查。

## 服务端配置

`.env`：

```dotenv
UPDATE_ASSETS_DIR=/www/wwwroot/crane-cloud/updates
```

留空表示不提供更新源（所有 `/updates/*` 返回 404）。目录需对运行用户可写；
`release.json`、两个 yml 由发布接口生成，安装包由部署流程放置。

## 手机端（Android APK）更新源

同一 `UPDATE_ASSETS_DIR` 下的 `mobile/` 子目录存放 Android 安装包与清单，公开、无需登录：

| 接口 | 用途 |
|---|---|
| `GET /updates/mobile/latest.json` | 最新版本清单：`version`、`versionCode`、`apk`、`size`、`sha256`、`url`、`releasedAt`、`notes` |
| `GET /updates/mobile/Crane-mobile-<version>.apk` | 当前已发布的 APK（严格白名单，无缓存） |

发布新版本：

1. 修改 `crane-mobile/apps/android/app.json` 的 `expo.version` / `versionCode` 并打 Release APK。
2. 把 APK 上传到 `<UPDATE_ASSETS_DIR>/mobile/Crane-mobile-<version>.apk`（生产为 `/www/wwwroot/crane-cloud/updates/mobile/`）。
3. 带管理员会话 cookie 或 `x-crane-admin-key` 调发布接口：

   ```bash
   curl -X POST https://hermix.cssso.com/v1/admin/updates/mobile/publish \
     -H 'Content-Type: application/json' \
     -H "x-crane-admin-key: $ADMIN_API_KEY" \
     -d '{"version":"0.1.1","versionCode":2,"apk":"Crane-mobile-0.1.1.apk","notes":"..."}'
   ```

   接口会计算 size/sha256、写入 `mobile/release.json`，并删除上一版 APK。
4. 手机端默认检查 `https://hermix.cssso.com/updates/mobile/latest.json`（`EXPO_PUBLIC_CRANE_RELEASE_API` 可覆盖），启动自动检查一次，设置/关于页可手动检查；下载后交给 Android 系统安装器。

## 客户端覆盖

开发/测试可用环境变量指向任意更新源：

- `CRANE_UPDATE_URL`：完整 base（默认 `https://hermix.cssso.com`）
- `CRANE_REMOTE_BASE_URL`：远程服务 base，作为更新 URL 的兜底
