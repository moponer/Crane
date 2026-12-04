# P0 真实联调启动清单

## 云端已经启动

以下服务均为 active/enabled，不需要联调人员再启动：

- PostgreSQL 13；
- Crane Cloud：`127.0.0.1:3903`；
- Magpie 网关：`127.0.0.1:3904`；
- Magpie 管理页：`127.0.0.1:3905`；
- nginx HTTPS/WSS；
- ops-mcp：`127.0.0.1:3902`。

公网入口：

```text
https://hermix.cssso.com
```

健康检查：

```text
GET https://hermix.cssso.com/health
```

## 共享环境变量

桌面端和移动端统一使用：

```text
REMOTE_BASE_URL=https://hermix.cssso.com
```

`/api/auth/*` 的 POST 请求必须携带：

```text
Origin: https://hermix.cssso.com
```

Remote WebSocket：

```text
wss://hermix.cssso.com/ws/v1/connect
```

第一帧必须是 hello；设备 token 不放进 URL。

## E2E 账号

共享测试账号保存在本地，不提交仓库。各脚本按自己的方式读取：

- `scripts/verify-relay-live.mjs`：`node scripts/verify-relay-live.mjs <email> <password>`
- `scripts/smoke-models.mjs` / `scripts/smoke-remote.mjs`：环境变量 `SMOKE_EMAIL` 与 `SMOKE_PASSWORD`

把凭据安全交给联调人员，不贴到群聊。完成验收后由云端负责人删除该账号和测试设备。

## 桌面端启动

在至少两台电脑上分别执行。先退出安装版 Crane，避免共用 userData 导致开发窗口无法启动。

```powershell
cd F:\spiker\hermix-next
pnpm --dir apps/desktop run start-gui
```

然后：

1. 使用 E2E 账号登录；
2. 打开 Remote Host；
3. 使用 `REMOTE_BASE_URL=https://hermix.cssso.com`；
4. 确认 backend 固定为 `crane`；
5. Host 名称使用 `desktop-a`、`desktop-b` 等可区分名称；
6. 只允许 catalog 提供 workspaceId，不手工构造路径。

桌面端仍通过本机 loopback ACP 执行，不需要在本机运行 Magpie。

## Android 启动

在 `F:\spiker\crane-mobile` 使用真实 Android 手机：

1. 按仓库脚本执行 Android development build 或 Release APK；
2. 不使用 Expo Go 验收 `react-native-webrtc`；
3. 安装到真实手机并记录 APK SHA256；
4. 登录同一 E2E 账号；
5. 应立即可见两台 `backend=crane` Host。

至少执行：

```powershell
pnpm --filter @dsh-remote/android check
pnpm --filter @dsh-remote/android test
```

## 联调顺序

1. 云端健康检查通过；
2. 桌面 A 注册成功；
3. 桌面 B 注册成功；
4. Android 同时看到两台 Host；
5. 手机选择 Host A，完成 workspace、会话、流式回复、审批和取消；
6. 手机选择 Host B 重复一次；
7. 手机锁屏/切网后恢复，不重复 prompt；
8. 断开一台 Host，另一台继续工作。

## 当前只验证 Relay

P0 不验收 P2P/TURN、iOS、Workflow Worker、原生推送和多人协作。
手机必须使用 catalog 返回的不透明 `workspaceId`，旧 `path` 字段只能兼容展示。

## 完成标准

- 两台真实桌面 Host；
- 一台真实 Android 手机；
- 生产 PostgreSQL + Better Auth；
- Relay 下完成对话、审批、取消和断线恢复；
- 无 token、私钥或真实路径进入客户端日志；
- 提供录屏、设备 ID、APK SHA256、脱敏日志和未验证项。
