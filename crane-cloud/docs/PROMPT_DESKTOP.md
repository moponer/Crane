# 桌面端优化任务（apps/desktop）

> 基线方案：`docs/notes/proposed/architecture/2026-12-03-account-first-product-architecture.md`
> 服务端已上线，接口以本文为准。
> 仓库规则见 `AGENTS.md`：改 TS/TSX 必须过 `pnpm typecheck`，改 i18n 要过 `pnpm lint:check`。

---

## 任务 0（🔴 最高优先级，已用生产环境精确复现）：冷启动时远程连接一律被拒绝

### 现象
云端 Worker / 手机端向桌面 Host 发起 `connect.request`，Host 立刻回：

```json
{"connectionId":"8e602135-...","code":"acp","message":"acp"}
```

设备在服务端显示 `online: true`，但**任何远程连接都连不上**。

### 根因（完整链路已逐行确认）
1. `hostService.ts:531` 在处理 `connect.incoming` 时调用 `await this.ensureAcp()`；
2. 失败则 `hostService.ts:534` 回 `rejectConnect(connectionId, 'acp')`；
3. `ensureAcp()` → `connectAcp()` → `connectLoopbackAcp()`（`hostService.ts:757`）；
4. `connectLoopbackAcp` 第一步就是 `const url = await resolveUrl()`，
   为空则 `throw new Error('The loopback ACP URL is not available.')`（`:761`）；
5. `resolveUrl` 来自 `remoteHostRuntime.ts:463` 的 `this.options.getAcpUrl()`；
6. `main.ts:1159` 的实现是 `gooseServeLeases.getAnyAcpUrl()`；
7. `gooseServeLeaseRegistry.ts:123-128` 只遍历**已有租约**：

```ts
getAnyAcpUrl(): string | null {
  for (const lease of this.uniqueLeases()) {
    if (!lease.exited && !lease.cleanedUp) return lease.acpUrl;
  }
  return null;   // ← 没有任何窗口开过会话时，这里恒为 null
}
```

**结论：`crane-engine` 进程活着、端口在听，但桌面端主进程拿不到 ACP URL，因为
租约是由"窗口打开会话"创建的。冷启动（或所有窗口关掉）时没有任何租约，
Remote Host 因此永远拒绝连接。**

实测佐证：`crane-engine` PID 152072 正常监听 `127.0.0.1:55700`，而 Remote Host
仍以 `code=acp` 拒绝。

### 要求
1. **Remote Host 应能自己拉起 engine**：`getAcpUrl()` 返回空时，主动 spawn 一个
   `crane-engine serve`（或调用已有的 lease 创建入口），而不是直接抛错。
   建议在 `gooseServeLeaseRegistry` 增加 `ensureAnyAcpUrl(): Promise<string>`，
   在无租约时创建一个专供 Remote Host 的租约。
2. 该租约的生命周期跟随 Remote Host 的启停，不要随窗口关闭而销毁。
3. 失败时把原因写进日志（当前 `catch {}` 吞掉了异常，只有一句 warn）。
4. 补单测：`getAnyAcpUrl()` 返回 null 时，`ensureAcp()` 仍能成功建立连接。

### 验收
关掉所有窗口、重启桌面端，不做任何操作，云端 `verify-acp-live.mjs` 能完成
`session/new` + `session/prompt`。

---

## 任务 1（🔴 阻塞，已定位）：Host 的 access token 过期后不刷新，导致拒绝所有连接

### 现象（已用生产环境复现）
云端 Worker 发起 `connect.request`，桌面 Host 立刻回 `connect.rejected`，且**不带任何 code**。

### 根因（已查证）
1. 桌面 Host 收到 `connect.incoming` 后，会调用 `GET /api/v1/devices/<clientDeviceId>` 校验对端身份（`hostService.ts:464`）。
2. 该请求用 Host 自己的 access token。
3. **Host 的 access token 已过期**：数据库里 `remote_credentials.access_expires_at = 1796295754289`（约 19:02），而当前已 19:16。
4. 服务端返回 **401**，Host 走 `hostService.ts:466-471` 的 catch，回 `rejectConnect(connectionId, 'membership')`。

也就是说：**Host 的 WS 连接还活着（心跳正常），但它已经无法代表自己调用任何 REST API**。
用户看到的就是"设备显示在线，但谁也连不上"。

### 要求
1. **主动刷新**：在 `runLoop` 的每次迭代开始前，检查 access token 剩余有效期。若剩余 < 5 分钟，先调 `credentials.refresh()` 再建立 WS。
2. **被动刷新**：`ServerApiError` 且 `status === 401` 时，立即 refresh 并**重试该请求一次**，而不是直接 reject。当前 `hostService.ts:466` 把所有异常一律当成 membership 失败。
3. **区分拒绝原因**：`rejectConnect(connectionId, reason)` 的 `reason` 必须写进帧里：
   ```ts
   this.channel?.sendControl('connect.rejected', { connectionId, code: reason, message: reason });
   ```
   否则客户端和运维都无法判断是 token 过期、身份不匹配还是容量满。
4. **加日志**：reject 时把 `reason` 和底层错误码一起打出来。

### 验收
- Host 挂机超过 token TTL 后，新连接仍能成功。
- 人为把 token 改过期，Host 应自动刷新并恢复，而不是静默拒绝。

---

## 任务 2（🔴 已由服务端修复，需验证）：余额显示

### 问题
`apps/desktop/src/remote-host/serverApi.ts:189` 请求 `/v1/wallet`，但服务端原本只有 `/api/v1/account/wallet`，导致 `wallet()` 永远拿到 404、`AccountMenu` 余额恒显示 `--`。

### 服务端已做
新增 `GET /v1/wallet` 别名，返回：

```json
{ "balance": 9.999734, "balanceMicros": 9999734, "frozenMicros": 0, "availableMicros": 9999734, "currency": "CNY" }
```

`balance` 单位是**元**，可直接给 `formatBalance` 用。

### 要求
1. 重启桌面端，确认 `AccountMenu` 能显示真实余额。
2. 若仍显示 `--`，检查 `RemoteServerApi.wallet()` 的解析逻辑（`serverApi.ts:187-200`）是否只认 `balance` 字段。
3. 余额为空（0）和"拿不到"要能区分：前者显示 `¥0.00`，后者显示 `--`。

### 验收
已登录账号的菜单里显示 `余额 ¥9.99` 这类真实值。

---

## 任务 2（🟡）：确认 `connect.accepted` 的字段契约

### 事实
`apps/desktop/src/remote-host/hostService.ts:547` 只发送：

```ts
this.channel?.sendControl('connect.accepted', { connectionId });
```

没有 `relayEndpoint`、`relayTicket`、`relayNodeId`、`relayEpoch`。

而 `packages/remote-protocol` 的 `connectAcceptedPayloadSchema` 允许这些字段可选存在。

### 风险
云端 Worker 和手机端若假设 `relayEndpoint` 一定存在，会误判失败。

### 要求
1. 确认桌面端是**故意**不返回（因为 P0 只走协调器转发，不需要独立 relay 地址），在代码注释里写明。
2. 若确属故意，在 `remote-host/README.md` 的协议章节补一句：`connect.accepted` 只保证 `connectionId`，其余字段可能缺省，客户端不得依赖。

---

## 任务 3（🟡）：退出登录必须断开 Remote Host

### 方案要求（§4.3）
> 退出登录必须清除本地 token 并断开 Remote Host。

### 要求
1. 检查 `AccountMenu.tsx:147` 的 `logout()` 是否调用了 Remote Host 的断开。
2. 若没有，补上：清除 token 后调用 `remoteHostRuntime` 的停止方法，并确认 WS 连接已关闭。
3. **加测试**：断言 logout 后 `remoteHost` 状态为 stopped、token 存储已清空。

---

## 任务 4（🟡）：渲染层不得持有 token

### 方案要求（§4.3）
> 登录态存主进程安全存储，渲染层只拿"是否登录 + 昵称 + 余额"，不拿 token。

### 要求
1. 检查 `window.electron.account` 暴露的所有方法，确认**没有任何一个返回 token**。
2. 检查 preload 脚本，确认没有把 token 透传到渲染进程。
3. 检查渲染层是否有 `localStorage` / `sessionStorage` 存 token 的地方。

### 验收
在 DevTools 里 `JSON.stringify(window.electron.account)` 不应出现 token 字段。

---

## 任务 5（🟢）：ACP 流式事件名对齐文档

### 事实
`apps/desktop/src/remote-host/acp/host.ts:77`：

```ts
export const PROMPT_TERMINAL_UPDATES = new Set(['prompt_completed', 'prompt_failed']);
```

云端 Worker 之前误用 `turn_end` 判断结束，已修正为这两个值。

### 要求
在 `remote-host/README.md` 的 ACP 章节明确列出：

- `session/update` 的 `sessionUpdate` 取值至少包含：`agent_message_chunk`、`prompt_completed`、`prompt_failed`
- **`turn_end` 不存在**，客户端不要依赖
- `prompt_failed` 会带 `code` 字段

这样后续接 Worker 或第三方客户端不会踩同一个坑。

---

## 任务 6（🟢）：Remote Host 掉线后要能自愈

### 事实
`hostService.ts` 的重连逻辑是健全的（无限重试，`RECONNECT_MAX_DELAY_MS = 30_000`，只有 `DEVICE_REVOKED`/`AUTH_REQUIRED` 才退出）。

但实际观察：桌面端在 15:16 之后再无心跳，服务端显示 `online: false`，且没有自动恢复。

### 要求
1. 确认进程当时是否还在运行（可能被用户关闭，不是 bug）。
2. 若是进程存活但连接丢失，检查是否有"静默放弃"的路径。
3. 建议加一个可见状态：设置页或托盘显示"Remote Host：已连接 / 重连中（第 N 次）/ 已停止"，方便用户自查。

---

## 任务 3（🔴）：`runLoop` 异常会让重连循环永久死亡

### 问题
`hostService.ts:316` 在 catch 块内 `throw refreshError`，直接让 `runLoop()` 的 Promise reject。
而 `this.running = false` 写在 while 之后（`:356`），**不会执行**。

后果：`running` 恒为 true → `start()` 第一行 `if (this.running) return` 直接返回 → 永久不再重连，
且没有任何日志。用户只能手动点 Reconnect。

### 要求
1. `runLoop()` 整体包 `try/finally`，`finally` 里 `this.running = false`。
2. 删掉 `:316` 的 `throw`，改为记录日志 + `setState('reconnecting')` 后继续退避。
3. 补单测：refresh 抛 500 后仍能重连成功。

---

## 任务 4（🔴）：`CONNECTION_REPLACED` 后永久下线

### 问题
协调器在收到同一 deviceId 的新 hello 时，会以 4003 关闭旧连接（`gateway.ts:184`、`:94`）。
桌面端 `hostService.ts:277-280` 收到后直接 `break`，此后没有任何机制重新调用 `reconcile()`。

AGENTS.md 明确说 dev 版与安装版共用 userData —— 两个进程持有同一 deviceId 时会互相踢，
被踢的一方永久下线，UI 只显示 Error。

### 要求
1. 4003 视为**可重试**：记录次数，退避后重连；连续 3 次才置 error。
2. 或在 `main.ts` 加 `powerMonitor.on('resume')` + 定时 `reconcile()` 作为自愈兜底。

---

## 任务 5（🟡）：`session/new` 缺省 `cwd` 必然失败

### 问题
`acp/host.ts:409` 的 `resolveCwdParam(params.cwd)` 在 `cwd` 非字符串时直接抛 `ACP_WORKSPACE_UNAVAILABLE`。
桌面端测试全部显式传 `cwd`，所以没被发现。

### 说明
云端 `stepTransport` 已改为：调用方没给 `cwd` 时，先调 `dsh/workspaceList` 取第一个工作区。
但**桌面端仍应修**：`cwd` 缺省时回落到第一个 configured root，并在 `initialize` 返回值里补 `defaultWorkspaceId`。

---

## 任务 6（🟡）：`connect.accepted` / `connect.rejected` 缺少语义字段

### 问题
`hostService.ts:547` 只发 `{ connectionId }`；`:613-623` 的 reject 也只发 `{ connectionId }`。

### 要求
1. accept 帧补注释说明「P0 复用 control socket，无独立 relay 端点」，避免后人误以为漏了。
2. reject 帧补 `{ connectionId, code: reason, message: reason }`（与任务 1 的要求 3 相同）。
3. 在 `remote-host/README.md` 的协议章节写明：`connect.accepted` **只保证 `connectionId`**，客户端不得依赖其余字段。

---

## 任务 7（🟡）：渲染层仍能拿到引擎 token

### 问题
`preload.ts:465-466` 把 `getSecretKey()` / `getAcpUrl()` 暴露给渲染层，而 `getAcpUrl()` 返回值里带 `?token=<引擎密钥>`。
虽然**不是账号 token**，但任意 XSS 即可拿到本地引擎 ACP token。

### 要求
若 `McpAppRenderer.tsx:105-106` 是唯一消费者，改为主进程代理调用，只回结果不回密钥。

---

## 任务 8（🟡）：`session/load` 的 sink 会被误清

### 问题
`acp/host.ts:141` 的 `this.loadSinks.clear()` 会清掉**所有**连接的 sink。
A 连接在 `session/load` 期间，B 连接断开 → A 的回放帧走错路径，可能重复或错序。

### 要求
把 `loadSinks` 的 key 改成 `${connectionId}\0${nativeId}`，`detachPeer` 只删自己的。

---

## 任务 9（🟢）：清理死代码与补测试

1. `useNavigationItems.ts:41-46` 的 `SETTINGS_NAV_ITEM` 已无消费者，删除（含 `:83-86` 文案）。
2. `hostService.ts:252-255` 的 `logoutLocal()` 从未被调用；登出应改用它，只有「解除绑定」才用 `revoke()`。
   当前每次登出都会在云端多一个设备记录。
3. `acp/host.ts:30` 声明了 `agent.acp.stream.closed` / `agent.acp.catalog.changed` 但从不发布，删除或实现。
4. 补 `AccountMenu.test.tsx`：未登录菜单项、登录后显示昵称+余额、退出后 remoteHost 被 stop。
5. `AccountMenu.tsx:75-79` 硬编码 `¥`，改用 `Intl.NumberFormat` + `wallet.currency`。
6. `AccountMenu` 每 30s + 每次 focus 触发两次网络请求，无去重；一次抖动就把 UI 闪成未登录。
   建议下沉到主进程定时推送（`remoteHostRuntime.ts:103-106` 已有 `subscribeAccount`/`emitAccount`）。

---

## 服务端接口参考（已上线）

| 用途 | 接口 | 说明 |
|---|---|---|
| 登录 | `POST /api/auth/sign-in/email` | 需带 `Origin` |
| 钱包 | `GET /api/v1/account/wallet` | 微元 + 免费额度（推荐） |
| 钱包（兼容） | `GET /v1/wallet` | `balance` 单位元，桌面端已在用 |
| 账本 | `GET /api/v1/account/wallet/ledger` | |
| 模型目录 | `GET /v1/config/models` | 含 `free`/`pricing`/`available` |
| 设备注册 | `POST /api/v1/devices/register` | 返回 token 对，**不回显 deviceId**，需自己保留 |
| Remote WS | `wss://hermix.cssso.com/ws/v1/connect` | hello 需声明 `transport.relay` |

### 关键错误码
| code | HTTP | 含义 |
|---|---|---|
| `ACCOUNT_SUSPENDED` | 403 | 账号停用，所有 token 立即失效 |
| `INSUFFICIENT_BALANCE` | 402 | 带 `details` |
| `HOST_OFFLINE` | — | 目标 Host 不在线 |
| `CAPABILITY_NOT_SUPPORTED` | — | 未声明 `transport.relay` |

---

## 约束

- 不改服务端代码（服务端由我负责）
- 颜色只用 `theme-tokens.ts` 的 token，不写死色值
- 新增文案走 `defineMessages`
- 提交前跑 `pnpm typecheck`、`pnpm lint:check`
- 若改了 `engine/goose`，还要跑 `pnpm --dir apps/desktop run engine:build`

---

## 交付要求

1. 每个任务单独一个 commit（conventional commits）
2. PR 描述逐条对应任务编号
3. **真机没验证就写没验证**，不要声称"已测试"
