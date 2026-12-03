# Crane Cloud

Crane Cloud 的 P0 联调服务端：多账号、设备注册与撤销、Remote Protocol v1、
端到端加密 Relay、PostgreSQL 持久化，以及 Hatchet 工作流接入骨架。

## 当前边界

已实现：

- Better Auth 邮箱/密码账号及 Bearer session；
- 同账号 Host/Client 设备注册和 membership；
- access token、refresh token 轮换及丢响应恢复；
- 设备列表、在线状态、身份校验和撤销；
- `/ws/v1/connect` 的 hello、connect、Noise handshake 和 Relay 盲转发；
- Relay 不持久化、不解析、不记录 ciphertext；
- 声明式 WorkflowDefinition、Hatchet Agent 子任务和 durable approval 骨架；
- Magpie 模型目录、账号默认模型、OpenAI 兼容代理、SSE usage 与免费日额度（见 `docs/MODELS.md`）。

尚未完成：

- Crane 桌面 Host 与 `RemoteStepTransport` 的最终适配；
- P2P/TURN（P0 只启用 Relay）；
- 多实例 Remote Coordinator、Web 控制台、支付和完整工作流 API；
- 真实桌面/手机的端到端验收。

## 本地启动

要求：Node.js >= 22.16.0、pnpm 10.30+、PostgreSQL 13+。

```powershell
cp .env.example .env
# 修改 .env 中 BETTER_AUTH_SECRET；不要把 .env 提交到仓库。
pnpm install
pnpm db:migrate
pnpm auth:migrate
pnpm dev
```

如果有 Docker，也可以只启动 PostgreSQL：

```powershell
docker compose up -d postgres
```

服务地址：`http://127.0.0.1:8080`；健康检查：`GET /health`。

## 创建联调账号

```powershell
$body = @{
  email = 'dev@example.com'
  name = 'Crane Dev'
  password = 'replace-with-a-long-password'
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8080/api/auth/sign-up/email `
  -ContentType 'application/json' -Body $body
```

返回的 Bearer token 只用于账号操作和设备注册，不是设备 access token。
设备注册后保存返回的 token pair，并放入系统安全存储。

## Remote API

| 接口 | 鉴权 | 用途 |
|---|---|---|
| `POST /api/v1/devices/register` | 账号 Bearer | 注册 Host/Client，签发设备 token pair |
| `POST /api/v1/auth/refresh` | refresh token | 轮换设备凭据，支持丢响应恢复 |
| `GET /api/v1/devices` | Client access token | 列出同账号 Host，不返回 Host identityKey |
| `GET /api/v1/devices/{id}` | 已授权 access token | 获取对端 identityKey，供 Host 固定对端身份 |
| `DELETE /api/v1/account/devices/{id}` | 账号 session | 撤销设备并关闭现有 WS |
| `DELETE /api/v1/devices/self` | 设备 access token | 当前设备主动注销 |
| `WS /ws/v1/connect` | hello 内 access token | Control、Noise handshake 和 Relay |

不要把 token 放进 URL。Remote 业务数据只存在于 Noise 密文中。

## 测试与构建

```powershell
pnpm -r typecheck
pnpm -r test
pnpm -r build
```

`apps/api/src/store/postgres.test.ts` 使用 pg-mem 执行真实 SQL migration 和适配器测试；
它不替代生产 PostgreSQL、Docker 镜像或跨机器网络验收。

## Hatchet

`apps/worker` 提供：

- `crane.workflow.v1` durable parent；
- `crane.agent-step.v1` 子任务；
- `runId:nodeId` 幂等键；
- `crane.approval.{runId}.{nodeId}` durable event；
- cron 注册及手动触发封装。

Worker 启动需要 `HATCHET_CLIENT_TOKEN` 和桌面接入方提供的 `RemoteStepTransport`。
云端 API/Coordinator 可先独立运行，不需要为了联调设备连接启动 Hatchet。

## 生产部署前

- 修改所有示例密码和 secret；
- 使用 HTTPS/WSS 反向代理，允许 `/ws/v1/connect` Upgrade，idle timeout 大于 75 秒；
- Remote Coordinator P0 只部署一个实例，不直接水平扩容；
- PostgreSQL 独立备份，auth 与 remote migration 都要执行；
- 限制 API 和登录速率，保留撤销审计；
- 等待桌面与 Android 真机联调后再开放真实用户。

## 参考

- `../docs/notes/proposed/architecture/2026-12-02-account-cloud-orchestration-architecture.md`
- `THIRD_PARTY_NOTICES.md`
- `packages/remote-protocol/LICENSE`
