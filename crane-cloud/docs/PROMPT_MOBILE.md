# 手机端优化任务（crane-mobile）

> 基线方案：`hermix-next/docs/notes/proposed/architecture/2026-12-03-account-first-product-architecture.md`
> 服务端已上线，接口以本文为准。
> 当前仓库有 51 个未提交改动、5 个全新云端文件（`cloud-actions.ts`、`cloud-chat.ts`、`cloud-account.ts`、`cloud-balance-sheet.tsx`、`cloud-chat.test.ts`）。**动手前先确认这些文件的归属，避免覆盖同事工作。**

---

## 任务 1（🔴 阻塞，根因已确证）：SecureStore key 非法，导致本机对话永远打不开

### 现象
登录成功，但界面上没有对话输入区，看不到「本机对话」。

### 根因（已逐行确证）
`packages/app-core/src/services/cloud-chat.ts:340-342`：

```ts
function sessionsKey(account: string): string {
  return `${SESSIONS_KEY}:${account}`   // ← 含冒号，且 account 是邮箱含 @
}
```

Expo SecureStore 对 key 有严格校验（`node_modules/expo-secure-store/build/SecureStore.js:150-151`）：

```js
function isValidKey(key) {
  return typeof key === 'string' && /^[\w.-]+$/.test(key);
}
```

冒号 `:` 和 `@` **都不在允许字符集内**，所以 `setItemAsync` 必然抛
`Invalid key provided to SecureStore`。

### 失败链路
1. `cloud-actions.ts:145` 的 `await saveCloudSessionIndex(owner, sessions)` 抛出；
2. `saveCloudSessionIndex`（`cloud-chat.ts:367-369`）**没有 try/catch**，异常直接冒泡；
3. `selectLocalTarget()` 在 `openLocal()` **之前**中断 → `selectedDevice` 保持 undefined；
4. `ChatScreen` 只渲染空态，看不到对话界面。

附带影响：
- `loadCloudSessionIndex` 有 try/catch，所以永远返回 `[]` → **每次冷启动都新建会话，历史索引永不落盘**；
- `startCloudConversation()` / `selectCloudModel()` 同样抛错，`chat-screen.tsx:1795` 无 catch → "新对话"点了没反应。

### 要求
1. key 改成合法派生值，例如：
   ```ts
   const safe = account.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 40)
   return `${SESSIONS_KEY}.${safe}`
   ```
2. `saveCloudSessionIndex` 加 try/catch，失败只上报布尔，**不要打印 key 或账号**。
3. **把 `openLocal(sessions)` 移到写索引之前**，保证"索引写失败不影响进入对话"。
4. `createSession` / `startCloudConversation` / `selectCloudModel` 里的写索引统一加 `.catch(() => undefined)`。
5. **改测试**：`vitest.setup.ts` 的 SecureStore mock 要加与真实实现一致的 key 校验
   （`if (!/^[\w.-]+$/.test(key)) throw new Error(...)`），并补一条以 `crane@test.com` 为 account
   的 round-trip 用例——这条用例会立刻复现本 bug。

### 验收
登录后直接看到对话输入框，能发出一条消息收到回复；杀进程重启后历史会话仍在。

---

## 任务 2（🔴）：断网后本机对话进入不可恢复的离线态

### 问题
`cloud-local` 是合成设备，但 `setOffline()`（`connection-actions.ts:543-583`）会把
`connection.phase` 置为 `offline`。随后恢复状态机调 `reconnect()` → `connectDevice(cloudLocalDevice)`
→ `discoverHostGateway('cloud-local')` 必然 404，并把错误横幅写成"找不到这台设备"。

同时 `host-switcher-sheet.tsx:138-141` 在已选中「本机对话」时直接 `onClose()` 返回，
**没有重新 `selectLocalTarget`**。

结果：一次网络抖动后输入框永久禁用（`composerDisabled = !connected`），只能杀进程。

### 要求
1. `connectDevice` / `reconnect` / `ForegroundConnectionRecovery` 对
   `deviceId === CLOUD_LOCAL_DEVICE_ID` **直接短路**。
2. `setOffline()` 时若当前是本机目标，改用独立标志（如 `cloudUnreachable`），
   不要污染 `connection.phase`。
3. `host-switcher-sheet.tsx` 已选中时改为重新执行 `selectLocalTarget()`，失败用
   `ErrorBanner` 显示原因，不要 `.catch(() => undefined)` 静默。

---

## 任务 3（🔴）：切到桌面 Host 时云流不中止，迟到回调串扰全局状态

### 问题
- 只有 `disconnect()` 会中止云流（`connection-actions.ts:489-490`），`connectDevice` 不会；
- 云 XHR 最长挂 10 分钟（`cloud-chat.ts:321`）；
- 结束时 `prompt-actions.ts:289-311` 会**无条件** `busyAction: undefined`。

结果：切到 Host 后立刻发消息，云流结束可能把 `busyAction` 清掉，导致 Stop 按钮消失或重复发送。

### 要求
1. `connectDevice` 开头加 `runtime.cloudStream?.abort(); runtime.cloudStream = undefined`。
2. `busyAction: undefined` 改为只在当前确实是 `'send-message'` 时清。
3. `runtime.cloudStream` 从单槽位改成 `Map<sessionId, abort>`。

---

## 任务 4（🟡）：离线设备未置灰，且"当前设备离线"分支缺失

### 问题
`host-switcher-sheet.tsx:237-244` 的 `hostStatus()`：

```ts
if (connected) ...online
if (connecting) ...waiting
if (device.online) ...online     // ← 只信快照
return ...offline
```

**缺少 `isCurrent && phase === 'offline'` 分支**——连过又断时，只要 `device.online` 还是 true
就仍显示绿点"在线"。这正是"显示在线但连不上"。同样问题见 `chat-screen.tsx:2140-2144`。

另外离线行没有 `disabled`、没有置灰样式，点击仍会进入离线历史视图。

### 要求
1. 在 `device.online` 判断**之前**加：`if (isCurrent && phase === 'offline') return offline`。
2. 离线行传 `disabled` 或加透明度样式，`detail` 补"离线，可查看历史"。
3. `'cloud-local'` 字面量全部替换为 import 的 `CLOUD_LOCAL_DEVICE_ID`。

---

## 任务 5（🟡）：presence 失败静默回退陈旧快照

### 问题
`services/device-directory.ts:74`：

```ts
const presence = await api.getPresence(membership.deviceId).catch(() => undefined)
const online = presence?.online ?? membership.online === true
```

presence 明确返回 `online:false` 时不会误判（这点是对的），但请求**失败**时会回退到
`listDevices()` 那一刻的快照，可能已过期；且失败连日志都没有（`deviceFor` 失败会被上报，presence 不会）。

### 要求
1. presence 失败计入 `connectionLog`，与 `lookupFailedDeviceIds` 对称。
2. `online` 回退时打标记（如 `onlineSource: 'membership'`），UI 用空心点表示"状态未知"。
3. 顺带修 N+1：`device-directory.ts:61-110` 在 for 循环里串行 await，设备多时刷新很慢。

---

## 任务 6（🟡）：模型/钱包响应零校验，错误状态从不渲染

### 问题
- `cloud-chat.ts:162-175` 直接 `return body as T`，无校验；
- `cloud-chat.ts:179` 直接解引用 `state.freeQuota.remainingTokens`，字段缺失即 TypeError；
- `cloudModelsError`（`cloud-actions.ts:189-194`）**全仓无人读取**。

结果：`/v1/config/models` 少字段 → 崩溃；请求失败 → 模型选择器打不开、发送被拦，
但**界面上没有任何错误提示和重试入口**。

### 要求
1. 加轻量校验：`freeQuota` 缺失时补默认值并标记 degraded。
2. `chat-screen.tsx` 在 `cloudModelsError` 存在时渲染 `ErrorBanner` + 重试按钮。
3. 顶栏模型入口从 `sessionModels !== undefined` 放宽为"有错误也可点开重试"。

---

## 任务 7（🟡）：付费模型判定与文案耦合

### 问题
- `cloud-chat.ts:180-181`：`available` 缺失即视为 false；
- `cloud-chat.ts:195`：任何不可用都拼"余额不足"；
- `cloud-actions.ts:178-181`：默认选 `defaultModelId`，即使它不可用。

结果：服务端不返回 `available` 时付费模型永久置灰且**谎报"余额不足"**。

### 要求
区分三种原因分别出文案：`noBilling` / `unknownAvailability` / `insufficientBalance`。
默认选中改为"`defaultModelId` 可用则用，否则第一个可用模型"。

---

## 任务 8（🟡）：余额页标签错位、硬编码 ¥、流水失败静默为 0

### 问题
- `cloud-balance-sheet.tsx:56-71`：三行 label 与 detail 互相错位（余额行 detail 写"今日消费"）；
- `:13-15`：`¥` 写死，忽略 `wallet.currency`；
- `cloud-actions.ts:228-235`：`fetchCloudLedger(...).catch(() => ({ items: [] }))` 后今日消费算成 0。

### 要求
修正 label 配对；按 `currency` 映射符号；ledger 失败时显示"—"并给重试，不要显示"今日消费 ¥0.00"。

---

## 任务 9（🟡）：Cloud token 过期无处理

### 问题
Cloud 请求 401 只落成一句 error（`cloud-actions.ts:189-194`），
`requireReauth`（`account-actions.ts:191-210`）**不清** `cloudAccessToken`/`cloudAccount`。

结果：token 失效后本机对话静默降级为"没有模型"，UI 仍显示"已登录"。

### 要求
Cloud 请求 401/403 时清 token + `clearCloudAccountSession()`，并在本机对话顶部给"重新登录"入口。

---

## 任务 10（🟡）：本机对话仍暴露拍照/相册/文件入口

### 问题
`action-menu.tsx:133-167` 三张卡片无条件渲染，选完到发送时才被 `attachmentsUnsupported` 拒绝。

### 要求
`ChatActionMenu` 增加 `attachmentsAvailable` 属性，本机对话时不渲染这三张卡片。

---

## 任务 11（🟢）：清理与测试

1. 删除未使用导出：`cloudModelLabel`、`isCloudSession`、`cloudWorkspaceId`、`cloudModelDisplayName`。
2. 删除 11 个未使用的 `cloud.*` i18n key。
3. 新增 `clearCloudSessionIndex(account)`，在 `signOut` / `resetLocalData` 调用。
4. `cloud-chat.ts:368` 的 `slice(0, 50)` 静默丢历史，加提示。
5. `cloud-actions.ts:138` 同毫秒可撞 id，改用 `createSession` 的随机后缀。

---

## 任务 12（🟡）：统一密码长度文案

### 问题
服务端已把 `minPasswordLength` 从 12 改为 **8**（与方案 §1.3 一致），但手机端 10 个语言文件里
仍写"至少 12 位"。

### 位置
`packages/app-core/src/locales/*.ts` 中 `PASSWORD_TOO_SHORT` 一条，共 10 个语言。

### 要求
全部改为 **8 位**，保留"需包含字母和数字"的说明。检查是否有硬编码 `length < 12` 一并改。

---

## 服务端接口参考（已上线，可直接用）

| 用途 | 接口 | 说明 |
|---|---|---|
| 登录 | `POST /api/auth/sign-in/email` | 需带 `Origin` |
| 注册 | `POST /api/auth/sign-up/email` | 登录 401 后自动调用 |
| 钱包 | `GET /api/v1/account/wallet` | 返回微元 + `freeQuota` |
| 账本 | `GET /api/v1/account/wallet/ledger` | |
| 模型目录 | `GET /v1/config/models` | 每项含 `free`/`pricing`/`available`/`wallet` |
| 公开定价 | `GET /v1/models/pricing` | 不含上游模型名 |
| 对话 | `POST /v1/chat/completions` | OpenAI 兼容，支持 `stream` |
| 设备列表 | `GET /api/v1/devices` | **需设备 token**，返回 `online`/`membershipId` |
| 账号设备 | `GET /api/v1/account/devices` | **需账号 token** |

### 错误码
| code | HTTP | 端上应有行为 |
|---|---|---|
| `INSUFFICIENT_BALANCE` | 402 | 展示"余额不足，需充值 X 元"，带 `details.requiredMicros`/`balanceMicros` |
| `FREE_QUOTA_EXHAUSTED` | 429 | 提示今日免费额度用完 |
| `ACCOUNT_SUSPENDED` | 403 | 提示账号已停用，引导联系管理员 |
| `MODEL_NOT_FOUND` | 404 | 刷新模型列表 |
| `LOGIN_LOCKED` | 429 | 提示稍后再试（**注意：当前生产环境已关闭该限制**） |

---

## 约束

- 不改服务端代码（服务端由我负责）
- 不引入微信/QQ SDK（方案 §3.4 明确不做）
- 本机对话**不执行 shell/文件工具**（方案 §3.2）
- 新增文案走 i18n，不写裸字符串
- 提交前跑 `pnpm check` 和 `pnpm test`

---

## 交付要求

1. 每个任务单独一个 commit（conventional commits）
2. PR 描述里逐条对应上面的任务编号，写明"已改/未改/为何不改"
3. **不要声称验证过没有验证的东西**——真机没跑就说没跑
