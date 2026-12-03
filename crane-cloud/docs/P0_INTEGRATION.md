# P0 联调契约

## 版本

- Remote Protocol：`1`
- Crane ACP capability：`agent.acp.crane.v1`
- Backend：`crane`
- Workspace ID：`crane:cwd:<host-owned-value>`
- Session ID：`crane:<native-session-id>`
- P0 transport：`relay`

## 原生认证请求

Better Auth 的认证 POST 必须携带可信 `Origin`。当前生产值为：

```text
Origin: https://hermix.cssso.com
```

原生桌面/手机 HTTP 客户端不会自动提供浏览器 Origin，需要在 `/api/auth/*` 请求上显式添加。
设备 access token 的 Remote API 与 WebSocket hello 不使用浏览器 Cookie，不依赖这个 Origin。

## 注册顺序

1. 端上通过 `/api/auth/*` 登录 Crane 账号；
2. 生成随机 deviceId 和独立 X25519 identity key；
3. 调用 `POST /api/v1/devices/register`；
4. 安全保存 access/refresh token；
5. Host/Client 连接 `/ws/v1/connect`，第一帧必须是 hello；
6. Client 通过 `GET /api/v1/devices` 发现同账号 Host；
7. Host 在 `connect.incoming` 后，通过 `GET /api/v1/devices/{clientId}` 交叉校验 identity key。

## 不应改变的上游语义

- 不自动重放结果未知的 prompt、审批、终端输入或其他 mutation；
- 不断开其他 Client 的独立连接；
- 同一 deviceId 不得更换 identityKey；
- revoke 使 token、membership 和已有连接失效；
- Relay 不解析正文，也不提供通用文件或 shell RPC；
- Client 断线本身不取消 Host 上正在运行的 Agent turn。

## 与上游 Server 的差异

Crane Cloud 用 Better Auth + PostgreSQL 替代单账号环境变量和 JSON 文件。
P0 不实现 WebRTC signaling/TURN、独立 Relay attach/resume、Remote Web UI、
团队、多人和管理员 API。

上游协议与 ACP 约束：
https://github.com/liguobao/ds-harness-remote/blob/main/docs/protocol.md
https://github.com/liguobao/ds-harness-remote/blob/main/docs/acp-remote.md
