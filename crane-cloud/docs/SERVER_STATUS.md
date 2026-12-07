# Crane Cloud 服务端现状与待办

更新：2026-12-03 · 对应 release `native-admin-trend-20261203-122700`

本文只写已经落地并可验证的能力，以及确认存在的缺口。

---

## 1. 已上线能力

### 账号

- Better Auth 邮箱密码登录/注册，`/api/auth/*`。
- Bearer token 同时用于账号接口与 OpenAI-compatible 调用。
- 密码最小长度 12（Better Auth `minPasswordLength`）。
- 登录失败锁定：同一 IP 10 次、同一账号 5 次，锁 15 分钟，返回 `429 LOGIN_LOCKED`。
  **计数在内存中，重启即清空**，用于联调解锁。

### 停用账号（三处入口都已覆盖）

| 路径 | 行为 |
|---|---|
| 登录 / 注册 | 403 `ACCOUNT_SUSPENDED` |
| 账号 session 接口 | 403 `ACCOUNT_SUSPENDED` |
| 设备 token 接口（`/api/v1/devices*`） | 403 `ACCOUNT_SUSPENDED` |
| Remote WebSocket hello | 拒绝握手 |
| 已建立的 WebSocket | 立即断开 |

### 钱包与计费

- `account_wallet` + `wallet_ledger`，账本只追加。
- 预扣 → 结算 → 失败释放，全部在事务内；余额不会为负。
- 计费：`ceil((prompt×inputPrice + completion×outputPrice) / 1_000_000)`。
- 免费模型只扣每日 token 额度；额度可按账户覆盖。
- 余额不足：402 `INSUFFICIENT_BALANCE`，带 `requiredMicros` / `balanceMicros` / `availableMicros`。
- 接口：`/api/v1/account/wallet`、`/wallet/ledger`、`/v1/models/pricing`。
- `/v1/config/models` 每个模型返回 `free` / `pricing` / `available`。

### Remote 设备

- 同账号自动发现，返回稳定的 `membershipId`（迁移 `003`）。
- 设备撤销、token 轮换、presence。
- Relay 只转发密文，不解析不落库。

### 管理后台

`https://hermix.cssso.com/admin/`

- 概览、设备（撤销）、账号与余额、模型目录（增删改启停）、用量与 14 天趋势、操作审计、Magpie 工作区（内嵌，单点登录）。
- 账号操作：停用/恢复、充值（幂等）、每日额度覆盖、重置密码、账本查看。
- 审计：所有高危操作留痕，独立页面可查。

---

## 2. 已知缺口

按影响排序。

### 2.1 Workflow Worker：传输层已实现，端到端**首次真实联调已做，发现协议 bug 并修复**

**`packages/remote-client`**（新增）

| 模块 | 内容 |
|---|---|
| `crypto.ts` / `noise.ts` | Noise IK（X25519 + HKDF + ChaCha20-Poly1305），与桌面端 `vendor/dsh-crypto` 字节级一致 |
| `relay.ts` | `/ws/v1/connect` 状态机：hello → connect.request → Noise → relay 双向；只请求 `relay` |
| `acp.ts` | ACP 调用，**必须用 DSH Remote 标准信封**（见下方协议修复） |
| `stepTransport.ts` | `RemoteStepTransport` 实现：建会话 → 幂等 prompt → 聚合流式文本 |

#### 首次真实联调发现并修复的 3 个协议 bug

2026-12-03 晚，用真实桌面 Host（`desktop-home`，在线）跑首次 `session/prompt`，发现三处**会让 Worker 永远跑不通**的错误：

| 级别 | 问题 | 修复 |
|---|---|---|
| 🔴 | **信封格式错误**：发的是扁平 `{rpcId,method,params}`，桌面端只认 `{v,id,type:'rpc.request',timestamp,payload}`。收到其它形状会**丢弃整条 Noise 隧道**，表现为"连上就掉线" | 改用 `createRpcRequest('agent.acp.call', {method, params})` + `parseRemoteMessage` |
| 🔴 | **`sessionUpdate` 层级错误**：读 `params.sessionUpdate`，真实位置是 `params.update.sessionUpdate` → 永远收不到文本和终止信号 | 改为 `params.update.sessionUpdate` |
| 🔴 | **`session/new` 缺 `cwd` 必然失败**：桌面端 `cwd` 必填，而 Worker 传 `undefined` | 缺省时先调 `dsh/workspaceList` 取第一个工作区 |

另外修正：终止事件是 `prompt_completed` / `prompt_failed`，**`turn_end` 不存在**。

修复后 30 个 remote-client 测试全部通过（含新增的 cwd 回落、prompt_failed 透传用例）。

#### 联调仍被阻塞在桌面端

修复后重试，Host 仍返回 `connect.rejected`。**根因已定位，不在服务端**，且是两层问题：

**第一层（已修，由桌面端完成）**：`connect.rejected` 原先不带 `code`，客户端无法判断原因。
现在已带上 `code`/`message`，实测收到 `{"code":"acp","message":"acp"}`。

**第二层（未修，当前阻塞点）**：`code=acp` 表示桌面端的 ACP 桥不可用。逐行追踪后确认：

1. `hostService.ts:531` 调 `ensureAcp()`，失败即 `rejectConnect(connectionId,'acp')`；
2. `connectLoopbackAcp()` 要求 `resolveAcpUrl()` 非空，否则抛错（`:761`）；
3. `main.ts:1159` 的实现是 `gooseServeLeases.getAnyAcpUrl()`；
4. `gooseServeLeaseRegistry.ts:123-128` **只遍历已有租约**，没有租约就返回 `null`。

租约由"窗口打开会话"创建。所以**冷启动或所有窗口关闭时，Remote Host 必然拒绝一切远程连接**。

实测佐证：`crane-engine` PID 152072 正常监听 `127.0.0.1:55700`，Remote Host 仍以
`code=acp` 拒绝——engine 是健康的，缺的是主进程侧的 ACP URL。

已写入 `docs/PROMPT_DESKTOP.md` 任务 0（最高优先级）。

#### 关于 Hatchet 部署（已尝试，受 PostgreSQL 版本阻塞）

Hatchet v0.120.24 的迁移包含 `create mirror trigger`，**PostgreSQL 13 不支持该语法**，
迁移在 `20260424190713_remove_olap_status_partitioning.go` 处失败。本机是 PG 13.23，
Hatchet 需要 14+。

已确认的事实（实测，非推测）：

| 事实 | 证据 |
|---|---|
| 镜像 entrypoint 是 `/bin/sh -c /hatchet/hatchet-${SERVER_TARGET}` | `docker image inspect` |
| 必须设 `SERVER_TARGET=engine` | 镜像内只有 `hatchet-engine` 二进制 |
| 迁移需单独的 `hatchet-migrate` 镜像 | engine 镜像内无迁移文件 |
| 队列后端变量是 `SERVER_MSGQUEUE_KIND=postgres` | 逐个候选实测，其余名称无效 |
| cookie 域名变量是 `SERVER_AUTH_COOKIE_DOMAIN` | 同上 |
| `SERVER_AUTH_COOKIE_SECRETS` 需空格分隔、每个 16/24/32 字节 | 报错信息明确 |
| 数据库时区必须是 UTC | `ALTER DATABASE hatchet SET TIMEZONE='UTC'` |

**结论**：Hatchet 不是本次联调的前置条件。真正要验证的链路是
`Worker → CraneRemoteStepTransport → 桌面 Host`，可绕开 Hatchet 直接用
`packages/remote-client/verify-acp-live.mjs` 验证。Hatchet 只在生产做定时任务
与持久化时才必需，届时需先把 PostgreSQL 升到 16（或单独跑一个 PG16 容器）。

已清理：`hatchet` 数据库与角色已删除，Docker 容器与镜像已移除，`crane_cloud` 完好
（6 条迁移记录）。

#### 其他未验证项

- Hatchet 服务端未部署，Worker 进程从未真实运行；
- ACP 会话创建之后的流式文本聚合，尚未在真实 Host 上跑通一次完整回合（被上面的 token 问题挡住）。

配置项（`apps/worker`）：`CRANE_RELAY_URL`、`CRANE_WORKER_DEVICE_ID`、
`CRANE_WORKER_ACCESS_TOKEN`、`CRANE_WORKER_PRIVATE_KEY`、`CRANE_WORKER_PUBLIC_KEY`、
`CRANE_DEFAULT_HOST_DEVICE_ID`、`CRANE_API_BASE_URL`、`CRANE_API_TOKEN`、`HATCHET_CLIENT_TOKEN`。

### 2.2 计费对账已落地

**不变式**：`account_wallet.frozen_micros` 必须等于该账号所有 `model_usage.reserved_micros` 之和。

对账做两件事：

1. 超过 10 分钟仍是 `running` 且有冻结的请求，视为进程崩溃遗留，释放冻结并标记 `ABANDONED_TIMEOUT`；
2. 冻结总额违反不变式时，以逐请求的 `reserved_micros` 为准回写。

运行方式：

- 进程内每 10 分钟自动跑一次（`main.ts`），有修正时打 warn 日志；
- 管理后台「操作审计」页可手动「预检」或「执行」；
- `POST /v1/admin/billing/reconcile`，支持 `dryRun` 与 `staleMinutes`。

幂等：重复执行不会重复释放。单实例用 advisory lock 串行，多实例时后到的实例直接跳过。

**已验证**（生产库真实数据）：人为把 `frozen_micros` 改成 777，预检识别 `correctedMicros: 777`，
执行后回写为 0，再次预检为 0。

**并发预扣已验证**（真实 PostgreSQL，非 pg-mem）。

脚本 `scripts/stress-billing.mjs`，需在 `app/` 目录下运行以解析 `pg`：

```bash
cd /www/wwwroot/crane-cloud/current/app
set -a; . /www/wwwroot/crane-cloud/.env; set +a
node /www/wwwroot/crane-cloud/current/scripts/stress-billing.mjs <并发> <轮数> <单笔金额>
```

实测结果：

| 场景 | 结果 |
|---|---|
| 50 并发 × 1000，余额 100000 | 50/50 授出，frozen 恒等于 reserved |
| 40 并发 × 8000，余额 100000（可负担 12 笔） | **精确授出 12 笔，拒绝 28 笔，无透支** |
| 第二轮（余额 52000，可负担 6 笔） | 精确授出 6 笔 |

每轮结算后 `frozen=0`，账本合计与余额一致，余额从不为负。

注意：PostgreSQL `max_connections` 是 100，压测并发不要超过 40，
否则会因连接耗尽报 `53300`（这是环境限制，不是计费逻辑问题）。

---

## 2.8 2026-12-03 审查修复记录

本轮代码审查发现并修复四个真实缺陷。

### 🔴 流式中断导致漏计费（已修）

**问题**：`models/routes.ts` 流式分支在客户端断开时走 `catch`，调用 `failUsage` + `releaseReservation`，
把整次调用当成失败全额退款。但此时上游已经消耗了 token。攻击者只要"发一半就断"，
就能无限白嫖免费额度，付费模型也会漏扣。

**修复**：中断时若已解析出 usage，按实际用量计费（状态记为 `interrupted`），不再退款；
只有完全没拿到 usage 才按失败处理。

**验证**：新增测试 `still charges tokens already consumed when the client aborts mid-stream`。

### 🟡 用量落库与扣款非原子（已修）

**问题**：`completeUsage` 先提交 usage 事务，再单独调用 `wallet.settle`。
两步之间进程崩溃会留下"记录成功但没扣钱"。对账任务只能兜住 frozen 泄漏，兜不住漏扣。

**修复**：新增 `WalletService.settleInTransaction`，把结算并入 usage 的同一事务。

### 🟡 付费模型被隐藏开关锁死（已修）

**问题**：`account_model_settings.allow_paid` 默认 `false`，且 `settings()` 在无记录时也返回 `false`。
结果是**用户充值后仍然无法使用付费模型**，返回 `PAID_MODEL_NOT_ENABLED`，
与方案"有余额可用付费模型"直接冲突。

**修复**：迁移 `006_allow_paid_default.sql` 把默认值改为 `true` 并回填历史数据；
`settings()` 无记录时按 `true` 处理。付费能力由余额决定，需要限制时管理员显式关闭。

**验证**（生产真实接口）：临时加一个付费模型，调用返回 200，扣 266 微元，冻结归零，随后删除。

### 🟢 免费额度按 UTC 切分（已修）

**问题**：`quota_date` 用 `toISOString()`，即 UTC 零点。中国用户在早上 8 点重置，不是自然日。

**修复**：`ModelService.quotaDate()` 固定按 UTC+8 切分。多时区需求需把时区存进账户设置。

---

## 2.9 服务端前端（落地页 + 管理后台）修复记录

服务端自带两个服务端渲染页面：落地页 `/` 和管理后台 `/admin/`。本轮一并审查并修复。

### 🔴 落地页把 Bearer token 存在 localStorage（已修）

**问题**：登录后 `localStorage.setItem('crane_cloud_token', token)`，之后所有请求带
`authorization: Bearer <token>`。任何一次 XSS 都能直接读走凭据；且 token 长期驻留在
可被脚本访问的存储里。

**修复**：改用 Better Auth 的 **HttpOnly Cookie**。已验证 `getSession({headers})` 同时支持
Cookie 与 Bearer，因此 `credentials:'same-origin'` 即可完成认证，页面里**不再出现任何
`localStorage` 调用**。

**验证**（生产）：`/api/auth/sign-in/email` 返回 `set-cookie`；仅带 Cookie 请求
`/api/v1/account/devices`、`/api/v1/account/wallet`、`/v1/config/models`、
`/v1/config/models/usage` 全部 200。

### 🔴 全站缺少安全响应头（已修）

**问题**：落地页、管理后台、API 均无 CSP、`X-Frame-Options`、`X-Content-Type-Options`。

**修复**：新增 `onSend` 钩子，仅对 `text/html` 响应注入：

```
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'self';
form-action 'self'; base-uri 'none'; object-src 'none'
```

外加 `x-frame-options: SAMEORIGIN`、`x-content-type-options: nosniff`、`referrer-policy: same-origin`。

`unsafe-inline` 是必要的：两个页面都是内联 `<script>` 的服务端渲染，没有构建步骤。
`frame-src 'self'` 也是必要的：管理后台用同源 iframe 嵌入 Magpie。

**验证**（生产 `curl -D-`）：三个头都在；`/health` 这类 JSON 响应**不含** CSP。

### 🟡 管理后台 `openModel` 会崩溃（已修）

**问题**：`m.capabilities.includes(c.value)` 在 `capabilities` 缺失时抛 TypeError，
导致模型编辑对话框**打不开**。

**修复**：先 `Array.isArray` 校验，缺失时按"全选"处理。

### 🟡 管理后台错误提示直接把 JSON 怼给用户（已修）

**问题**：`throw new Error(text)`，失败时界面显示整段原始 JSON。

**修复**：优先解析 `error.message`，并附上 `error.code` 便于排障。

### 🟡 落地页区块一损俱损（已修）

**问题**：四个数据接口用 `Promise.all`，任一失败整页空白。

**修复**：改用 `Promise.allSettled`，单个区块失败只降级该区块。

### 🟡 落地页信息缺失（已修）

新增「余额与额度」区块（可用余额 / 今日免费额度进度条 / 冻结金额）、模型可用性标记、
用量成本列；登录表单补"登录即注册"语义与密码规则提示。

### 🟡 迁移缺少版本门控（已修）

**问题**：`db/migrate.ts` 每次启动都重跑**全部** SQL 文件，靠"每个文件自己写成幂等"
来保证安全。这是约定而不是机制——只要有人写一个不幂等的迁移
（`ALTER COLUMN SET NOT NULL`、无条件 `UPDATE`），第二次启动就会失败或改坏数据。

**修复**：按 `schema_migrations` 里的版本记录跳过已应用的迁移，同时保留 advisory lock
避免多实例并发。`appliedVersions()` 对"表不存在"（全新库）返回空集合，让 001 有机会建表。

**验证**（生产）：连续执行两次 `node dist/db/migrate.js`，两次都输出
`Crane Remote migrations applied.` 但没有任何 SQL 实际生效，`schema_migrations` 仍是 6 条。

**测试**：新增 3 个用例——全新库应用全部迁移、已记录的迁移被跳过（用 006 的
`UPDATE allow_paid=TRUE` 作为可观测副作用）、全部记录后重复执行为 no-op。

### 回归测试

新增 2 个测试：落地页不含 `localStorage` 调用且四个区块齐全；HTML 响应带齐安全头而
JSON 与 `/magpie/*` 响应不带。api 测试从 28 增至 **33**。

### 2.3 登录限流是单实例内存态

多实例部署会失效，且重启丢失。P0 单实例可接受，扩容前必须换成 PostgreSQL 或 Redis。

### 2.4 没有找回密码

用户忘记密码只能由管理员处理。**管理员后台已有「重置密码」**：用 Better Auth 自己的
`hashPassword` 写入，同时自增 `session_version`、删除现有 session、断开 WebSocket，
旧 token 立即 401，旧密码立即失效。

仍缺的是**用户自助找回**（邮件验证码）。当前需要联系管理员。

### 2.5 审计日志已落地

`admin_audit` 表记录操作人、动作、目标账号/设备、详情、IP、时间。
覆盖：停用、恢复、充值、改额度、重置密码、撤销设备。
后台有独立「操作审计」页，只追加、不提供修改或删除接口。

写入失败不会阻断主操作，但会打 error 日志——排查时以日志为准。

### 2.6 支付渠道未接入

按方案 P0 只做手工充值。真实售卖前必须接支付与对账。

### 2.7 免费额度按 UTC 日期切分

`quota_date` 用 `toISOString()`，即 UTC 零点。中国用户会在早上 8 点重置，不是自然日。
若产品要求按北京时间，需要改时区。

### 2.7.1 免费额度提升至每日 1000 万 token（2026-12-07）

产品决定把默认每日免费额度从 10 万提到 1000 万。

- 代码默认值：`config.ts` 的 `FREE_DAILY_TOKEN_QUOTA` 默认 `10000000`
- 生产 `.env`：同步改为 `FREE_DAILY_TOKEN_QUOTA=10000000`（改前备份为 `.env.bak-quota`）
- 账号级覆盖（`account_model_settings.daily_free_tokens`）优先于全局默认，当前生产无覆盖记录

生产验证：`/api/v1/account/wallet` 与 `/v1/config/models` 均返回
`freeQuota.dailyTokens = 10000000`。

注意：上限仍是 `max(1000000000)`（10 亿），若要继续提高需同时放宽该约束。

---

## 3. 运维要点

- 部署：`releases/` + `symlink_swap` 原子切换，迁移在新 release 内先跑。
- `crane-cloud` 用户需要对 `/www/wwwroot/crane-cloud` 有写权限（模型目录写入），
  当前是 `root:crane-cloud 775`。
- 服务：`crane-cloud.service`、`magpie-cloud.service`、nginx。
- 健康检查：`GET /health`。
- 日志不记录 token、密钥、prompt 全文。

## 4. 验证命令

```bash
pnpm -r typecheck
pnpm --filter @crane/cloud-api test
pnpm -r build
```

当前：typecheck 通过，122 个测试通过（contracts 64 / remote-client 27 / worker 4 / api 27），build 通过。
