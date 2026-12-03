# 决策提案：账号云、多桌面编排与 React Native 移动端

Status: superseded by `2026-12-03-account-first-product-architecture.md` · 2026-12-02  
范围：Crane 账号云、模型充值计费、多桌面设备互联、对话式工作流和移动端。  
基线：`engine/goose` v1.61.1 + `apps/desktop`，不替换现有桌面引擎。  
前身：`2026-12-02-cloud-mobile-architecture.md`；本文按最新产品目标重新划分云端职责。

---

## 0. 已确认的产品决策

1. **云端不卖用户工作区算力**：不做每用户云容器、云桌面或工作区托管。
2. **云端提供账号服务及模型计费**：免费模型额度、付费模型路由、充值余额、配额、市场数据和在线更新。
3. **所有端通过 Crane 账号立即互联**：桌面登录后注册为 Host；手机登录同一账号即可看到全部桌面，不逐台绑定。
4. **代码和工具在桌面执行**：手机可发送消息让任意已授权桌面编码，但手机不做完整代码编辑器。
5. **对话生成计划，而非手填 cron**：模型通过对话生成工作流，经校验、测试运行和用户确认后发布；云端定时触发并派发到桌面。
6. **移动端可查看全部状态**：设备、任务、工作流、节点、审批、失败和产物状态均可查询。
7. **不做团队多人工作区**：账号内单用户、单写者，不引入组织、成员角色或 CRDT。
8. **飞书/QQ不是账号级消息中枢**：它们只能作为单独桌面端的消息渠道插件，后置，不进入云端 MVP。
9. **移动端以 DSH Remote Android 为底座**：复用 React Native / Expo 聊天、审批和 Remote 能力，使用 Crane 自己的品牌；DSH Go 仅作交互参考，不复制其 AGPL 代码或受限素材。

---

## 1. 总体结论

采用三个代码库、四类职责：

| 代码库 | 职责 |
|---|---|
| `Crane`（当前仓库） | 桌面 UI、`crane-engine`、ACP、Remote Host 连接器、本地安全策略 |
| `crane-cloud`（新建） | 多账号、Remote 协调、工作流、Magpie 接入、钱包、市场、更新和客户端 API |
| `crane-mobile`（新建，fork ds-harness-remote） | React Native / Expo 手机端，设备任务、对话规划、审批、状态和资产页面 |

核心技术选择：

- **设备互联复用 `ds-harness-remote` 的协议与 Client/Host 代码**；
- **工作流复用 Hatchet**，不自研持久队列、重试、cron、DAG 和运行历史；
- **手机复用 DSH Remote Android** 的 React Native / Expo UI、Remote Runtime、protocol、crypto 和 client-core；
- **模型继续复用 Magpie**，Crane 云只补账号映射、额度、计量和账本；
- **桌面仍通过 loopback ACP 驱动 `crane-engine`**，不将引擎端口暴露到公网。

这不是把 DSH 替换成 Crane，而是复用成熟的 Remote 传输和移动展示层，在其 ACP 数据面上增加 Crane 后端。

---

## 2. 总体架构

```text
┌──────────────────────────── Crane Cloud ────────────────────────────┐
│ API：账号、设备、钱包、模型、工作流、市场、更新                    │
│ Remote Coordinator：多账号 membership、presence、信令、密文 Relay   │
│ Workflow Worker：Hatchet worker、规划、测试、调度、审批和状态聚合   │
│ PostgreSQL：业务数据 / Remote 数据 / Hatchet 数据（分 database）    │
│ Magpie：免费与付费模型提供方路由                                   │
└───────────────┬───────────────────────────────┬───────────────────┘
                │                               │
       HTTPS / WSS / SSE               Remote Client + Noise
                │                     （Workflow Worker 也是客户端）
       ┌────────▼────────┐                     │
       │ Crane Mobile    │                     │
       │ RN / Expo fork  │                     │
       │ 对话/设备/审批  │                     │
       └────────┬────────┘                     │
                │ E2EE Remote                  │
                ├───────────────────┬──────────┤
                │                   │          │
       ┌────────▼────────┐ ┌────────▼────────┐ │
       │ Desktop Host A  │ │ Desktop Host B  │ │
       │ Remote Connector│ │ Remote Connector│ │
       │ loopback ACP    │ │ loopback ACP    │ │
       │ crane-engine    │ │ crane-engine    │ │
       │ 本地代码和工具  │ │ 本地代码和工具  │ │
       └─────────────────┘ └─────────────────┘ │
                                               │
                                     定时或事件触发的工作流任务
```

### 两条数据路径必须区分

1. **实时设备任务**：手机 → Remote E2EE → 桌面 ACP。Relay 只转发密文。
2. **云端计划任务**：Hatchet → Workflow Worker → Remote E2EE → 桌面 ACP。Worker 是账号内的受限 Client，保存工作流运行状态。

云端计划不依赖手机在线，也不要求桌面开放公网端口。

---

## 3. 复用调研与边界

### 3.1 DSH Remote Android

上游：<https://github.com/liguobao/ds-harness-remote>  
客户端说明：<https://github.com/liguobao/ds-harness-remote/blob/main/apps/android/README.md>

已核实：

- React Native / Expo + TypeScript + Zustand，主仓库 MIT；
- 同账号 Host 列表、SecureStore 设备私钥和账号凭据；
- Noise IK、WebRTC P2P/TURN 和 Relay fallback；
- ACP 工作区、历史、Prompt、流式消息、取消和单次审批；
- 断线恢复不重发结果未知的请求；
- Android Foreground Service、后台恢复和任务通知；
- Host automation tasks 的现有查看入口；
- 文件预览和工具结果展示基础。

保留 `apps/android` 及 `packages/protocol`、`crypto`、`webrtc`、`client-core`、`app-core`。云端、桌面和移动端可共享 TypeScript DTO、Remote protocol、ACP 类型、Workflow Schema、状态枚举、错误码和测试 fixtures。

DSH Go 的 Flutter UI 可作为交互参考，但不作为代码底座，不复制其 AGPL 代码、名称、标识、吉祥物或其他受限素材。Happy 可作为推送、通知深链及原生后台策略参考。

Expo 包含 WebRTC 原生代码，不能使用 Expo Go 作为验收环境，必须生成 development build 或 Release APK。Android 首发；iOS、系统推送和厂商后台能力分别验证，不从 Android 实现推导。

### 3.2 ds-harness-remote

上游：<https://github.com/liguobao/ds-harness-remote>  
协议：<https://github.com/liguobao/ds-harness-remote/blob/main/docs/protocol.md>  
ACP 接入：<https://github.com/liguobao/ds-harness-remote/blob/main/docs/acp-remote.md>

可直接复用或适配：

- 同账号 Host/Client membership；
- Host 主动出站，不需要公网 IP；
- LAN → P2P → TURN → Relay；
- `Noise_IK_25519_ChaChaPoly_SHA256` 端到端加密；
- 设备撤销、token 轮换及连接隔离；
- ACP catalog、history、prompt、stream、cancel 和单次审批；
- Client 断线只释放订阅，不必取消正在运行的上游回复；
- React Native Client 已内置 Remote transport 和 ACP 工作区/会话投影。

**关键限制：开源 `apps/server` 只是单账号、单进程、JSON 持久化的参考 Server。** 它不能原样承载 Crane 多用户服务，完整托管 Server 也不是该仓库承诺开放的部分。

因此 Crane Cloud 需要实现生产版 Remote Coordinator：

- 多账号与 Better Auth 账号统一；
- PostgreSQL 持久化；
- membership、设备撤销和 token 恢复；
- 水平扩展时的 presence、连接路由和 Relay；
- 协议 conformance 测试；
- 不记录或解析 Relay ciphertext。

优先复用 `packages/protocol`、Client/Host transport 和 ACP adapter，而不是重新设计 Noise 或 WebSocket 协议。

### 3.3 Hatchet

上游：<https://github.com/hatchet-dev/hatchet>，MIT。

复用：

- 持久任务、重试和并发策略；
- cron、scheduled run、event wait；
- DAG、worker label/affinity；
- 运行历史、日志、监控和限流。

不让桌面直接持有高权限 Hatchet worker token。桌面连接仍走 Remote；Hatchet worker 在云端，通过 Remote Client 向指定桌面派发步骤。

Temporal 作为复杂编排备选，首版不引入。Windmill 的 Community Edition 商业包装限制及 AGPL 边界不适合直接作为本产品底座。

---

## 4. 仓库与部署边界

### 4.1 `crane-cloud`

```text
crane-cloud/
├─ apps/
│  ├─ api/                 # 账号、设备、钱包、工作流、客户端 API
│  ├─ remote-coordinator/  # 多账号 Remote 服务端，独立扩缩容
│  └─ worker/              # Hatchet worker、规划、调度和结算
├─ packages/
│  ├─ contracts/           # OpenAPI、事件和状态 Schema
│  ├─ workflow-schema/     # 声明式 WorkflowDefinition
│  ├─ remote-protocol/     # 复用/跟踪上游协议
│  ├─ remote-client/       # Worker 使用的 Remote Client
│  ├─ remote-host/         # 发布给 Crane 桌面集成的连接器
│  ├─ model-gateway/       # Magpie 适配和用量归一化
│  └─ billing/             # 预留、结算、账本和价格版本
└─ infra/
   └─ compose/             # PostgreSQL、Hatchet、Remote、API、Worker
```

首版是模块化系统，不拆大量微服务。`remote-coordinator` 因 WebSocket 和扩缩容方式不同而独立部署，其余业务先保持简单。

技术建议：TypeScript + Fastify/NestJS + Better Auth + PostgreSQL + Zod/OpenAPI + Hatchet SDK。最终框架以 P0 与上游 Remote TypeScript 包的集成便利为准。

### 4.2 当前 Crane 仓库

新增一个桌面 Remote Host 连接器：

```text
Remote transport（复用上游）
  → Crane ACP adapter
  → loopback crane-engine serve
```

不引入 DSH runtime，不把 `src/acp` 搬上手机，不将 `crane-engine` 监听地址改为公网。

桌面本地保存设备私钥和 Remote 凭据，使用系统安全存储。桌面设置中提供：

- 是否允许账号远程任务；
- 允许远程访问的工作区；
- 是否允许云端计划任务；
- 允许的工具和审批策略；
- 是否允许 Workflow Worker 身份；
- 撤销设备与清空授权。

### 4.3 `crane-mobile`

保留：

- React Native / Expo 外壳、聊天 reducer、流式渲染和工具卡；
- Remote Host 列表、Remote Runtime、Noise、WebRTC/Relay；
- 系统安全存储、Foreground Service、断线恢复、通知及深链；
- ACP 工作区/会话投影。

新增或修改：

- Crane 品牌、登录和 API 配置；
- `crane` ACP backend ID、catalog/history 和 capability；
- 云端规划对话 `kind=planner`；
- 设备任务对话 `kind=device_task`；
- 工作流列表、草案、测试、发布、启停和运行详情；
- 云端持久审批页；
- 钱包、额度、用量和充值页面。

首版通过构建配置隐藏 Bot、DSH 专属功能、无关后端和社区入口，不做破坏性大删除，保持上游同步能力。修改集中在 backend adapter、登录与品牌配置、新页面及共享类型，不重写现有 chat reducer 和 Remote Runtime。Android 先行；iOS 按真实能力单独验收。

---

## 5. 核心领域模型

### 5.1 账号和设备

```text
Account
Device(id, account_id, role, platform, identity_key, revoked_at)
Workspace(id, device_id, name, host_path_alias, capabilities)
Membership(host_device_id, client_device_id, account_id, scopes)
```

不向手机暴露桌面绝对路径；客户端使用云端 workspace ID 和别名。

### 5.2 工作流

```text
WorkflowDefinition(id, account_id, version, schema_version, definition, status)
WorkflowRun(id, workflow_id, version, trigger_id, status, current_step)
StepRun(id, run_id, step_id, device_id, session_id, attempt, status)
Approval(id, step_run_id, remote_request_id, status, expires_at)
OutboxEvent(id, aggregate_id, sequence, type, payload, delivered_at)
```

状态至少包括：

- 定义：`draft / testing / published / paused / archived`；
- 运行：`queued / waiting_device / running / waiting_approval / retrying / succeeded / failed / cancelled`；
- 节点：同类状态另加 `dispatching / cancelling`。

### 5.3 钱包和计费

不卖云算力，但允许充值余额用于模型和明确的增值服务。

```text
Wallet(account_id, currency)
LedgerEntry(id, wallet_id, type, amount, reference_id, created_at)
PaymentOrder(id, account_id, channel, status, amount)
ModelPrice(id, provider_model, input_price, output_price, effective_at)
UsageRecord(id, account_id, request_id, usage, price_version, cost)
QuotaPolicy(id, account_id, free_allowance, rate_limit, concurrency)
```

付费调用：

```text
检查余额 → 原子预留 → Magpie 调用 → 获取实际 usage
→ 幂等结算 → 释放多余预留 → 追加不可变流水
```

支付只接官方微信支付/支付宝；回调验签、去重。余额是流水投影，不用单个字段直接加减充当审计记录。

---

## 6. 对话式工作流

### 6.1 模型只生成声明式数据

禁止模型直接生成并执行任意 TypeScript/Python。模型输出经 Schema 校验的 JSON：

```text
WorkflowDefinition
  trigger: manual | cron | event
  target: device_id | required_capabilities
  inputs
  steps[]
    type: agent | approval | condition
    prompt
    workspace_id
    allowed_tools
    timeout
    retry
  on_offline: skip | run_once | expire
  concurrency: forbid | queue | replace
```

Hatchet 注册固定的 `workflow-v1` 通用执行器解释该数据。模型发布的是新数据版本，不是向云端上传代码。

### 6.2 发布闭环

```text
用户对话
→ 模型追问目标、设备、周期和审批边界
→ 生成 WorkflowDefinition draft
→ Schema、权限、额度、设备和工具校验
→ 创建 test WorkflowRun
→ 用户检查结果
→ 明确确认发布
→ 固化不可变版本
→ 注册 Hatchet cron/event trigger
```

修改定义生成新版本，不改变正在运行的旧实例。扩大目录、工具、外发或自动审批权限时必须重新确认。

### 6.3 云端调度身份

Workflow Worker 不是 Relay 管理员，而是账号内受限 Remote Client：

- 使用独立的 orchestrator device identity；
- Host 只接受用户明确授权的 orchestrator 公钥；
- 每个 workflow 绑定允许的 device/workspace/tool scope；
- Worker 只能读取自己发起任务的结果，不能借 Relay 读取用户其他会话；
- 撤销 workflow/device 授权后，Host 拒绝后续连接和任务。

当前 goose 审批请求只发送到执行 turn 的单个 ACP 连接。MVP 中，由 Workflow Worker 持有该连接，所以计划任务审批经 Worker 持久化后交给手机处理；暂不承诺桌面与手机同时收到同一审批广播。

---

## 7. API 与协议划分

### 客户端业务 API（非 E2EE）

用于账号、设备目录、工作流定义/状态、钱包、市场和更新：

```text
POST   /v1/auth/...
GET    /v1/devices
GET    /v1/workflows
POST   /v1/workflows/drafts
POST   /v1/workflows/{id}/test
POST   /v1/workflows/{id}/publish
POST   /v1/workflows/{id}/pause
GET    /v1/runs
GET    /v1/runs/{id}
POST   /v1/approvals/{id}/resolve
GET    /v1/wallet
POST   /v1/payments/orders
GET    /v1/events              # SSE 状态通知
```

### Remote ACP 数据面（E2EE）

用于实时设备会话、流式消息、工具过程和单次审批，复用 `agent.acp.*`，增加 `backend=crane`，P0 能力契约为 `agent.acp.crane.v1`。工作区使用 `crane:cwd:` 前缀，会话使用 `crane:` 前缀。不开放任意 ACP 方法透传，沿用固定 allowlist 和 capability。

### 桌面内部

继续使用 loopback ACP。Remote、云端业务 API 和 ACP 各自有清晰职责，不把账号、钱包或 cron 塞进 ACP custom method。

---

## 8. 分阶段开发计划

以下按 2–3 名 TypeScript 开发者、1 名 React Native/桌面兼顾开发者估算；时间不含支付资质和应用商店审核。

### P0 — 协议垂直验证（2 周）

目标：先证明现成组件确实能拼起来，再建设完整业务。

- 启动多账号 Remote Coordinator 原型；
- 桌面 Remote Connector 驱动 loopback Crane ACP；
- DSH Remote Android 新增 `crane` backend，看到两个桌面 Host；
- 手机向指定桌面对话、流式接收、取消和单次审批；
- Relay 抓包确认业务明文不可见；
- Hatchet cron 经 Workflow Worker 到桌面执行；
- 桌面断线重连后不重复 prompt。

验收：同一账号两台桌面、一个手机，Relay 路径完成编码任务和定时任务。

### P1 — 账号、设备与品牌裁剪（2 周）

- Better Auth、设备注册/撤销、workspace alias；
- PostgreSQL Remote 持久化、token refresh/recovery；
- Crane 桌面授权设置；
- DSH Remote Android 替换为 Crane 品牌，通过构建配置隐藏无关功能；
- Android development build、Release APK 与真机基线。

验收：新桌面只登录一次，手机立即可见；撤销后现有连接失效。

### P2 — 一次性远程任务（2 周）

- `device_task` 对话、Host/workspace 选择；
- ACP history/prompt/stream/cancel/permission；
- 状态页、通知和断线恢复；
- Magpie 免费模型接入及基础配额。

验收：手机安排桌面完成实际编码任务，手机锁屏再进入可恢复状态。

### P3 — 对话式工作流（2–3 周）

- planner 对话；
- Workflow Schema、静态校验和版本；
- test run、结果确认、发布；
- Hatchet 通用 DAG 执行器；
- WorkflowRun/StepRun 状态页。

验收：用户完全通过对话创建并测试一个两节点工作流，确认后手动运行成功。

### P4 — 定时、离线与持久审批（2 周）

- cron、时区、并发策略；
- `skip/run_once/expire` 离线策略；
- orchestrator scope；
- 等待审批不消耗 worker；
- 审批超时、拒绝、取消和通知去重。

验收：手机不在线时到点执行；桌面暂时离线按策略补跑一次；审批恢复后不重复执行工具。

### P5 — 充值计费与上线准备（2–3 周）

- 钱包流水、免费额度、价格版本；
- 余额预留、实际 usage 结算；
- 微信/支付宝沙箱及回调；
- 消费明细、限流、审计、备份恢复；
- 市场/更新先用签名静态 manifest + SHA256。

验收：重复支付回调不重复入账；并发调用不超额消费；欠费策略明确；故障恢复不重复任务。

**可试用版本约 13–15 周。** 若 P0 暴露 Remote ACP 或 Windows 长连接重大问题，先调整连接层，不用压缩后续安全与测试时间补救。

---

## 9. 明确不做

- 用户云工作区容器和云桌面；
- 团队、多人和 CRDT；
- 手机完整代码编辑器；
- 飞书/QQ账号级设备中枢；
- 自研 Noise、WebRTC、Relay 协议；
- 自研持久工作流引擎；
- 模型直接生成并执行任意代码；
- 手机保存 Magpie/provider key；
- 首版原生 iOS 与 Android 同步承诺；
- 首版自由拖拽工作流画布；
- DSH Go 代码、品牌、吉祥物及无关功能随迁。

---

## 10. P0 风险清单

| 风险 | 验证方式 |
|---|---|
| Remote 开源 Server 只有单账号 | 多账号 PostgreSQL 原型与跨账号拒绝测试 |
| Crane ACP 与现有 adapter 语义差异 | 完成 history/live/permission/cancel conformance |
| goose 断线 drop guard 取消 run | 确保 Host adapter 持有 run，Remote Client 断线不等于取消 |
| Workflow Worker 权限过大 | 独立 identity、Host 授权和 workflow scope 测试 |
| Hatchet 重试造成重复执行 | run/step/attempt 幂等键，断线恢复不自动重放未知 prompt |
| Expo WebRTC 与 Android 后台限制 | development build、Relay fallback、锁屏和厂商真机测试 |
| 移动端聊天与 Remote Runtime 被过度修改 | 限制改动边界，跑上游 reducer、恢复和真机回归 |
| Android/iOS 能力不同 | Android 先验收，iOS 单列真实设备和后台测试 |

---

## 11. 参考资料

- DSH Remote：<https://github.com/liguobao/ds-harness-remote>
- DSH Remote Android：<https://github.com/liguobao/ds-harness-remote/blob/main/apps/android/README.md>
- Remote Protocol：<https://github.com/liguobao/ds-harness-remote/blob/main/docs/protocol.md>
- Remote ACP adapter：<https://github.com/liguobao/ds-harness-remote/blob/main/docs/acp-remote.md>
- 自托管 Server 限制：<https://github.com/liguobao/ds-harness-remote/blob/main/apps/server/README.md>
- Hatchet：<https://github.com/hatchet-dev/hatchet>
- Better Auth：<https://github.com/better-auth/better-auth>
