# 决策提案：账号即产品 —— 手机自主对话、账号密码登录与账户计费

Status: ready-for-implementation · 2026-12-03  
范围：账号体系、登录方式、手机端自主对话、设备切换、桌面账户菜单、服务端用户与余额管理。  
基线：`crane-cloud`（Fastify + PostgreSQL + Magpie）、`apps/desktop`（Crane 1.61.1）、`crane-mobile`（DSH Remote fork）。  
前身：`2026-12-02-account-cloud-orchestration-architecture.md`；本文修正其"手机只是遥控器"的定位。

---

## 0. 这一版改了什么

上一版把手机定义为"远程控制 + 通知"，因此手机没有自己的对话能力，只有设备列表。
这导致两个产品缺陷：

1. **登录后什么都做不了**：用户必须先在桌面端配好 Remote Host，手机才有意义。
2. **账号不是产品入口**：服务端只做设备撮合，没有账户资产（余额、用量、订阅）。

新定位：

> **账号是唯一入口。登录后，手机本身就是一个能对话、能执行任务的端；
> 桌面只是"可选算力"，从顶部下拉切换即可。**

### 0.1 六条产品决策

1. **账号密码登录，登录即注册。** 邮箱 + 密码，注册与登录同一入口，不设独立注册页。
2. **服务端必须是完整产品**：账户、余额、模型定价、计费、用量、设备、管理后台缺一不可。
3. **手机端有自主对话**：登录即可用免费模型；有余额可用付费模型；余额不足明确提示，不静默降级。
4. **手机端默认进入自主对话**，顶部可切换远程桌面；在线桌面可接收任务，体验与在桌面端一致。
5. **桌面端左下角改为账户菜单**：未登录显示"配置"，登录后显示语言、主题、设置、余额等。
6. **管理后台必须有用户管理**：停用账户、充值余额、调整额度、查看用量。

---

## 1. 登录：账号密码，登录即注册

### 1.1 决策

采用**邮箱 + 密码**，复用已上线的 Better Auth，不引入第三方 OAuth。
注册与登录合并为一个入口：用户输入邮箱和密码，账号不存在则自动创建。

理由：

- 服务端已跑通 Better Auth 邮箱密码，无需新增资质与外部依赖；
- 桌面端、手机端、Web 三处行为一致，没有额外的浏览器或客户端限制；
- 真机联调、自动化测试可以直接用固定凭据，不需要扫码或第三方授权。

代价与对策：

- 需要找回密码 → P0 由管理员在后台重置，P1 再接邮件；
- 撞库风险 → 登录限流 + 密码强度校验 + 失败次数锁定。

### 1.2 接口

沿用 Better Auth 既有端点，不新增：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/auth/sign-up/email` | 注册 |
| POST | `/api/auth/sign-in/email` | 登录 |
| POST | `/api/auth/sign-out` | 退出 |
| GET | `/api/auth/get-session` | 查询当前会话 |

**登录即注册**：端侧先调用 sign-in；若返回"账号不存在"，自动转 sign-up 并再次登录。
这段逻辑放在端侧，服务端保持两个独立端点，语义清晰。

所有 `/api/auth/*` 的 POST 必须带 `Origin`，值必须在 `TRUSTED_ORIGINS` 内。

### 1.3 安全约束

- 密码最少 8 位，必须包含字母与数字；由服务端校验，不只在端侧校验。
- 同一 IP 连续失败 10 次锁定 15 分钟；同一账号连续失败 5 次锁定 15 分钟。
- 登录成功返回的 Bearer token 只存在端侧安全存储，不写入日志。
- 停用账户后，登录直接返回 `ACCOUNT_SUSPENDED`，不签发 token。

### 1.4 联调与自动化

联调使用管理员在后台创建的测试账号，或直接注册。
不再需要设备码后门。

---

## 2. 服务端：从"撮合服务"变成"完整账户产品"

### 2.1 现状差距（已核对代码）

| 能力 | 现状 | 结论 |
|---|---|---|
| 账号 | Better Auth，邮箱密码 | 已可用，需补登录限流与停用校验 |
| 余额 | 无 | 全新 |
| 计费 | `BILLING_NOT_ENABLED` 硬编码抛错 | 需实现 |
| 模型定价 | 有字段 `inputPriceMicrosPerMillion` | 已有，未生效 |
| 用户管理 | 只有列表 | 需停用/充值/额度 |
| 设备发现 | **刚修复**：缺 `membershipId` 导致手机过滤掉全部 Host | 已修复并上线 |

### 2.2 数据模型新增

```sql
-- 账户资产
CREATE TABLE account_wallet (
  account_id     TEXT PRIMARY KEY,
  balance_micros BIGINT NOT NULL DEFAULT 0 CHECK (balance_micros >= 0),
  frozen_micros  BIGINT NOT NULL DEFAULT 0,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 账本（只追加，不可改）
CREATE TABLE wallet_ledger (
  id             BIGSERIAL PRIMARY KEY,
  account_id     TEXT NOT NULL,
  kind           TEXT NOT NULL,   -- topup / charge / refund / grant / adjust
  amount_micros  BIGINT NOT NULL, -- 正数入账，负数出账
  balance_after  BIGINT NOT NULL,
  request_id     TEXT,            -- 关联 model_usage
  operator       TEXT,            -- 管理员操作时记录
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 账户状态
ALTER TABLE "user" ADD COLUMN status TEXT NOT NULL DEFAULT 'active';  -- active/suspended
ALTER TABLE "user" ADD COLUMN suspended_reason TEXT;
```

**账本原则**：余额只能通过账本推导，任何直接 `UPDATE balance` 都必须同时写账本，且在同一事务内。

### 2.3 计费语义

```text
cost_micros = ceil(
  (prompt_tokens     × inputPriceMicrosPerMillion  +
   completion_tokens × outputPriceMicrosPerMillion) / 1_000_000
)
```

- 免费模型：`cost = 0`，只扣每日 token 额度。
- 付费模型：先校验 `balance_micros >= 预估成本`，调用成功后按实际 usage 扣费。
- **预估成本用 `prompt_tokens + max_tokens` 计算**，避免长输出透支；实际扣费以返回值为准。
- 余额不足：返回 `402 INSUFFICIENT_BALANCE`，附 `requiredMicros` 和 `balanceMicros`，端上直接展示"余额不足，需充值 X 元"。
- 调用失败：不扣费；已预扣的必须退款并写 `refund` 账本。

### 2.4 新增接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/v1/account/wallet` | 余额、今日消耗、免费额度 |
| GET | `/api/v1/account/wallet/ledger` | 账本分页 |
| GET | `/api/v1/models/pricing` | 公开定价（不暴露上游） |
| POST | `/api/v1/account/devices` | 登记当前端（手机/桌面统一） |

登录相关沿用 Better Auth 既有 `/api/auth/*`，不新增。

`/v1/config/models` 需返回每个模型的 `free`、`pricing`、`available`（余额是否够）三个字段，
让手机端在选模型时就能显示"余额不足"，而不是发出去才失败。

### 2.5 管理后台（用户管理）

现有控制台已有：概览、设备、账号目录、模型、用量、Magpie。

需要补：

- **账户状态**：停用 / 恢复，停用后所有 token 立即失效（拒绝新请求 + 关闭 WS）。
- **余额充值**：输入金额（元），写 `topup` 账本，幂等键防重复提交。
- **赠送额度**：调整每日免费 token 上限（按账户覆盖全局默认）。
- **账本查看**：按账户筛选，显示每笔来源。
- **用量趋势**：按天聚合，区分免费/付费。

充值必须是**管理员手工操作**，P0 不接支付渠道；支付接入单独立项。

---

## 3. 手机端：默认自主对话

### 3.1 信息架构

```text
┌─────────────────────────────────┐
│ [⌄ 本机对话 ▾]         [头像]   │  ← 顶部：切换目标
├─────────────────────────────────┤
│                                 │
│   对话流（默认本机）            │
│                                 │
├─────────────────────────────────┤
│ [模型 ▾]  [输入框]        [发送]│
└─────────────────────────────────┘
```

顶部下拉列表：

```text
● 本机对话            免费模型可用
─────────────────────────────
● desktop-home        在线
○ desktop-office      离线
```

- 选中"本机对话"→ 走云端 `/v1/chat/completions`，不依赖任何桌面。
- 选中在线桌面 → 走 Remote ACP，与现在行为一致。
- 选中离线桌面 → 输入框禁用并提示"该设备离线，切换到本机对话或等待上线"。

### 3.2 本机对话的实现路径

**不新建一套聊天 UI**。复用现有 `crane-mobile` 的会话、消息、流式和审批组件，
只替换"后端"：

| 层 | 远程设备 | 本机对话 |
|---|---|---|
| 传输 | Remote E2EE → 桌面 ACP | HTTPS → Crane Cloud `/v1/chat/completions` |
| 会话存储 | 桌面会话历史 | 云端 `mobile_sessions` 表 |
| 工具执行 | 桌面 `crane-engine` | **不执行本地工具**，仅纯对话 |
| 审批 | 桌面工具审批 | 无（本机对话不跑工具） |

P0 本机对话**只做纯对话**：能问答、能写作、能总结，但不在手机上跑 shell/文件工具。
理由：手机没有工程环境，强行跑工具会产生大量失败与安全风险。
后续若需要"手机端执行任务"，走"派发给桌面"的路径，而不是在手机上跑。

### 3.3 余额与模型的交互

```text
选择模型
  ├─ 免费模型 → 直接可用，显示"今日剩余 X tokens"
  └─ 付费模型
      ├─ 余额足够 → 显示单价与预估，可用
      └─ 余额不足 → 置灰 + "余额不足，需充值"
                    点击跳转余额页
```

发送前若余额不足，直接拦截并提示，不发出请求。

### 3.4 产物分享

P0 只做系统分享：把消息或生成的 Markdown/文本通过 `expo-sharing` / 系统 Share Sheet 发出，
目标由系统决定（微信、QQ、邮件等）。

**不做**微信 SDK 深度集成、不做公众号模板消息、不做小程序跳转。
理由：这些都需要额外资质与审核，且与"分享一个结果"的核心需求无关。

---

## 4. 桌面端：左下角账户菜单

### 4.1 改动位置

`apps/desktop/src/hooks/useNavigationItems.ts` 的 `SETTINGS_NAV_ITEM` 是侧边栏底部唯一入口。
把它从"直接跳设置"改为"打开账户菜单"。

### 4.2 两种状态

**未登录**

```text
┌──────────────────┐
│ ⚙ 配置            │  ← 点击展开菜单
└──────────────────┘
     ↓
┌──────────────────┐
│ 语言              │
│ 主题              │
│ 设置              │
│ ─────────────     │
│ 账号密码登录      │  ← 新增项
└──────────────────┘
```

**已登录**
```text
┌──────────────────┐
│ ◉ 昵称            │  ← 头像 + 昵称
│   余额 ¥12.40     │
└──────────────────┘
     ↓
┌──────────────────┐
│ 账户与余额        │
│ 语言              │
│ 主题              │
│ 设置              │
│ ─────────────     │
│ 退出登录          │
└──────────────────┘
```

### 4.3 实现约束

- 复用现有主题 token（`theme-tokens.ts`），不写死颜色。
- 新增文案走 `defineMessages`，不写裸字符串。
- 登录态存主进程安全存储，渲染层只拿"是否登录 + 昵称 + 余额"，不拿 token。
- 退出登录必须清除本地 token 并断开 Remote Host。

---

## 5. 设备发现：已修复的根因（记录）

**症状**：两端登录同一账号，手机看不到任何桌面。

**根因**：`crane-mobile` 把 `membershipId` 当作 Host 列表的必需字段，
而 `crane-cloud` 的 `/api/v1/devices` 和对端详情都没有返回它，导致客户端过滤掉全部设备。

**修复**：

- 新增 `remote_memberships.membership_id`（迁移 `003_membership_id.sql`）；
- 列表按 `(account, host, client)` 返回稳定且互不相同的 id；
- 对端详情返回同一个 id；
- 兼容端点 `/api/v1/devices/self/membership`、`/api/v1/auth/me`、OAuth 探测返回真实语义而非 404。

**已验证**（生产环境真实接口）：3 台 Host 全部返回 `membershipId`，且互不相同。

---

## 6. 实施顺序

| 阶段 | 内容 | 依赖 |
|---|---|---|
| P0-1 | 登录即注册、登录限流、停用校验 | 无 |
| P0-2 | 钱包表、账本、计费、余额不足错误码 | 无 |
| P0-3 | 管理后台：停用、充值、账本、额度 | P0-2 |
| P0-4 | 手机端：顶部切换、本机对话、模型与余额交互 | P0-2 |
| P0-5 | 桌面端：左下角账户菜单、登录弹窗 | P0-1 |
| P0-6 | 端到端验收：注册 → 手机对话 → 切桌面 → 余额耗尽提示 | 全部 |

P0-1 与 P0-2 可并行；P0-3、P0-4、P0-5 互不阻塞。

---

## 7. 明确不做

- 不做第三方 OAuth 登录（P0 只做邮箱密码）。
- 不做手机端执行 shell/文件工具。
- 不做支付渠道接入（P0 只做管理员手工充值）。
- 不做团队/多人工作区。
- 不在手机端做完整代码编辑器。
