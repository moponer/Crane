# 三端完成度审查与优化清单

审查时间：2026-12-03 · 基线方案：`docs/notes/proposed/architecture/2026-12-03-account-first-product-architecture.md`

审查方式：逐文件核对代码 + 生产接口实测。**未验证的一律标注"未验证"，不写成已验证。**

---

## 一、服务端（crane-cloud）—— 已完成优化

### 1.1 完成度

| 方案要求 | 状态 | 证据 |
|---|---|---|
| 邮箱密码登录（Better Auth） | ✅ | `/api/auth/*` 已上线 |
| 登录即注册 | ✅ | 端侧实现（服务端保持两个端点，符合方案 §1.2） |
| 密码最少 8 位 | ✅ | `auth.ts` `minPasswordLength: 8` |
| 登录限流 | ⚠️ 已实现但**当前关闭** | `LOGIN_LOCKOUT=off`（联调期），对外前必须改回 `on` |
| 停用账户拦截 | ✅ | 登录 / session / 设备 token / WS 握手 / 已建连接 全部覆盖 |
| 钱包 + 账本 | ✅ | `account_wallet`、`wallet_ledger`，只追加 |
| 计费公式 | ✅ | `ceil((p×in + c×out)/1e6)` |
| 余额不足 402 | ✅ | 带 `requiredMicros`/`balanceMicros`/`availableMicros` |
| 失败退款 | ✅ | 上游失败、无 usage 均释放冻结 |
| 管理后台用户管理 | ✅ | 停用/恢复、充值（幂等）、额度、账本、审计 |
| 用量趋势 | ✅ | `/v1/admin/usage/trend` |
| 计费对账 | ✅ | 每 10 分钟自动 + 后台手动 |
| 公开定价 | ✅ | `/v1/models/pricing` |
| 模型 `free`/`pricing`/`available` | ✅ | `/v1/config/models` |

### 1.2 本轮修复的缺陷

| 级别 | 问题 | 修复 |
|---|---|---|
| 🔴 | **流式中断漏计费**：客户端断开时全额退款，上游 token 已消耗 → 可无限白嫖 | 有 usage 时按实际用量计费，状态记 `interrupted` |
| 🟡 | 用量落库与扣款非原子，崩溃会漏扣 | 新增 `settleInTransaction`，并入同一事务 |
| 🟡 | `allow_paid` 默认 false，**充值后仍无法用付费模型** | 迁移 `006` 改默认 true + 回填；`settings()` 无记录按 true |
| 🟢 | 免费额度按 UTC 零点重置（中国用户早 8 点） | `quotaDate()` 固定 UTC+8 |
| 🟡 | 桌面端调 `/v1/wallet`，服务端只有 `/api/v1/account/wallet` → **余额永远显示 `--`** | 新增 `/v1/wallet` 别名，返回元为单位 |
| 🟡 | 云端 Worker 用 `turn_end` 判断结束，桌面端实际是 `prompt_completed`/`prompt_failed` → **永远等不到结束** | 已改正事件名 |

### 1.3 验证结果

- typecheck 通过（5 个包）
- 测试：contracts 64 / remote-client 27 / worker 4 / api 28 = **123 passed**
- 生产实测：`/v1/wallet` 返回 `balance: 9.999734`；付费模型调用 200、扣 266 微元、冻结归零
- 生产环境：`https://hermix.cssso.com/health` 正常，release `native-audit3-20261203-185800`

### 1.4 服务端仍存在的缺口

| 级别 | 缺口 | 说明 |
|---|---|---|
| 🔴 | **登录锁定当前是关闭的** | `LOGIN_LOCKOUT=off`。账号可被暴力破解，仅受每分钟 20 次限制。对外前必须改回 `on` |
| 🟡 | Worker 未部署 | 传输层代码已完成并通过 27 个测试，但 **Hatchet 服务端未部署，从未真实运行** |
| 🟡 | 无用户自助找回密码 | 只能管理员重置 |
| 🟡 | 限流为单实例内存态 | 多实例部署失效，重启丢失 |
| 🟢 | 无支付渠道 | 按方案 P0 只做手工充值 |
| 🟢 | 多时区未支持 | 当前固定 UTC+8 |

---

## 二、手机端（crane-mobile）—— 功能完成度

### 2.1 完成度

| 方案要求 | 状态 | 证据 / 说明 |
|---|---|---|
| 邮箱密码登录 | ✅ | `password-channel.ts` |
| 登录即注册 | ✅ | `api.ts:258-268`，401 后自动 sign-up 再登录 |
| 默认进入本机对话 | ⚠️ **存疑** | 代码链路完整，但用户实际看不到对话界面，见 2.2 |
| 顶部下拉切换目标 | ✅ | `host-switcher-sheet.tsx` |
| 离线设备置灰 | ✅ | `hostStatus()` 第 242-243 行 |
| 免费模型可用 | ✅ | `cloud-chat.ts` |
| 付费模型 + 余额不足提示 | ✅ | `chat-screen.tsx:1665`、`prompt-actions.ts:492` |
| 发送前拦截 | ✅ | 同上 |
| 产物分享 | ✅ | `message-actions.tsx` 使用系统 Share |
| 纯对话不跑工具 | ✅ | 本机对话无工具路径 |

### 2.2 必须修的问题

| 级别 | 问题 | 位置 | 说明 |
|---|---|---|---|
| 🔴 | **SecureStore key 非法 → 本机对话永远打不开** | `cloud-chat.ts:340-342` | key 是 `${SESSIONS_KEY}:${account}`，含冒号；账号是邮箱含 `@`。Expo SecureStore 只接受 `/^[\w.-]+$/`（`expo-secure-store/build/SecureStore.js:150-151`），`setItemAsync` 必然抛错。`saveCloudSessionIndex` 无 try/catch，异常冒泡使 `selectLocalTarget()` 在 `openLocal()` 之前中断 → `selectedDevice` 保持 undefined → 只渲染空态。**这是"看不到对话界面"的确切根因** |
| 🔴 | 断网后本机对话不可恢复 | `connection-actions.ts:543-583` | `cloud-local` 是合成设备，但 `setOffline()` 污染 `connection.phase`，恢复状态机随后去连它必然 404 → 输入框永久禁用，只能杀进程 |
| 🔴 | 切 Host 时云流不中止 | `connection-actions.ts:36-99` | 云 XHR 最长挂 10 分钟，迟到回调无条件清 `busyAction`，导致 Stop 失效或重复发送 |
| 🔴 | 选中设备 `online` 不同步 | `account-actions.ts:474-477` | 只更新 `name`（**我已修，需重新构建 APK**） |
| 🟡 | 离线设备未置灰 + 缺"当前设备离线"分支 | `host-switcher-sheet.tsx:237-244` | `hostStatus()` 无 `isCurrent && phase === 'offline'` 分支，连过又断仍显示绿点 |
| 🟡 | presence 失败静默回退陈旧快照 | `device-directory.ts:74` | 失败无日志，与 `deviceFor` 失败的上报不对称 |
| 🟡 | 模型/钱包响应零校验，错误状态从不渲染 | `cloud-chat.ts:162-175`、`cloud-actions.ts:189-194` | `cloudModelsError` 全仓无人读取，失败时界面无提示无重试 |
| 🟡 | 付费模型判定谎报"余额不足" | `cloud-chat.ts:180-195` | `available` 缺失即 false，所有不可用都拼同一句文案 |
| 🟡 | 余额页标签错位、硬编码 ¥、流水失败静默为 0 | `cloud-balance-sheet.tsx:56-71` | 展示错误的金额语义 |
| 🟡 | Cloud token 过期无处理 | `cloud-actions.ts:189-194` | 401 不清 token，UI 仍显示"已登录" |
| 🟡 | 密码提示与服务端不一致 | `locales/*.ts`（10 个语言） | 文案写"至少 12 位"，服务端已是 8 位 |
| 🟡 | 5 个云端文件未提交 | `cloud-actions.ts` 等 | 全部是 `??` 未跟踪，随时可能丢失 |

**已确认做得对的部分**：登录即注册（`api.ts:252-293`，401 → sign-up → 再登录）、
余额不足**真·发送前拦截**（`prompt-actions.ts:46-71`，在乐观行插入之前）、
分享（`message-actions.tsx:206-212`）、纯文本约束（`prompt-actions.ts:57-60`）、
token 只进 SecureStore 且不进日志。

### 2.3 说明

`crane-mobile` 当前有 **48 个未提交改动**，其中 5 个是全新云端文件。这部分是并行开发的半成品。
**改动前务必先确认归属，避免覆盖他人工作。**

---

## 三、桌面端（apps/desktop）—— 功能完成度

### 3.1 完成度

| 方案要求 | 状态 | 证据 |
|---|---|---|
| 左下角账户菜单 | ✅ | `AccountMenu.tsx`（13KB）已实现 |
| 未登录：语言/主题/设置/登录 | ✅ | `defineMessages` 已定义 |
| 已登录：头像+昵称+余额 | ⚠️ 余额拿不到 | 见 3.2 |
| 菜单项：账户与余额/语言/主题/设置/退出 | ✅ | `accountBalance`、`logout` 等已定义 |
| 渲染层不拿 token | ✅ | 走 `window.electron.account` |
| 退出登录清 token + 断 Remote Host | ⚠️ 未验证 | `logout()` 存在，断开逻辑未实测 |
| Remote Host 声明 `transport.relay` | ✅ | `constants.ts:26` |
| 重连 | ✅ | 30s 上限无限重试，认证类错误才退出 |
| ACP 流式事件 | ✅ | 终态 `prompt_completed`/`prompt_failed`（`PROMPT_TERMINAL_UPDATES`） |

### 3.2 必须修的问题

| 级别 | 问题 | 位置 | 说明 |
|---|---|---|---|
| 🔴 | 余额永远显示 `--` | `serverApi.ts:189` | 请求 `/v1/wallet`，服务端原本没有该路由。**服务端已加别名，桌面端重启即可显示** |
| 🟡 | `connect.accepted` 只返回 `connectionId` | `hostService.ts:547` | 没有 `relayEndpoint`。若端侧依赖该字段会误判，需确认 |
| 🟡 | 未登录/已登录切换未实测 | `AccountMenu.tsx` | 代码存在，缺真机验证 |

---

## 四、跨端联调的关键阻塞

**当前两端都连不上，根因是桌面端进程未运行**（服务端 `online: false`，最后心跳 15:16）。

服务端已用真实 host/client 双端完整验证：`connect.request` → `connect.incoming` → `connect.accepted` → Noise 握手 → relay 加密传输，全部通过。

所以联调阻塞在**客户端侧**，不在服务端。

---

## 五、优先级建议

1. **立刻**：把 `LOGIN_LOCKOUT` 改回 `on`（安全）
2. **立刻**：手机端修 `online` 同步 + 重新构建 APK
3. **高**：手机端修"看不到对话界面"（2.2 第一条）
4. **高**：桌面端重启验证余额显示
5. **中**：手机端 presence 改 fail-closed
6. **中**：手机端统一密码长度文案
7. **中**：部署 Hatchet + Worker，做首次真实 `session/prompt` 联调
