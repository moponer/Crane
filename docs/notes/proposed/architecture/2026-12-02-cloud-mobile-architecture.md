# 决策提案：云端与移动端架构选型

Status: superseded · 2026-12-02
替代方案：`2026-12-02-account-cloud-orchestration-architecture.md`。本文保留早期调研，不再作为实施基线。
范围：Crane 桌面版之外的「云端工作区」与「手机端」，以及为它们服务的分层改造。
参考基线：`engine/goose` v1.61.1 + `apps/desktop`（`crane-app` 1.61.1）。

---

## 0. 结论（先看这一段）

1. **不要再造一套协议。ACP 已经是远程可用的**：引擎内置 `crane serve`（HTTP/WS + TLS + token），
   桌面端本来就是 ACP over WebSocket 的客户端，设置里还已经有「外部后端」。
2. **推荐形态：Agent Host + 控制平面 + 瘦客户端**（Host–Relay–Client）。
   - Host = `crane-engine`，跑在本地机器或云端容器里，工作区（代码 + 会话 + 配置）跟着它走。
   - 控制平面 = 只做身份、配对、公网路由、推送。**不解析会话、不存消息正文、不跑 agent**。
   - 客户端 = 桌面 / Web / 手机 / CLI，全是 ACP 客户端，界面可以不同，协议只有一套。
3. **移动端不是"移植桌面"，是"遥控器 + 通知器"**。手机上不跑引擎、不跑工具，只做
   会话列表、流式对话、审批、diff 审阅、语音、推送。
4. **跨端连续性靠"连同一个 host"，不靠同步引擎**。会话是单写者 + 追加日志，不适合 CRDT；
   需要本地↔云端搬家时用**快照迁移**（workspace 目录 + `sessions.db`），不做双向同步。
5. **最小改造点在前端**：把 `src/acp/*` 抽成不依赖 Electron 的客户端包，并把
   `window.electron` 收敛到一个平台接口。这一件事同时解锁 Web、云端控制台和手机端。

一句话：**协议已经对了，缺的是"客户端可移植"和"host 可达"这两层。**

---

## 1. 现状盘点（有代码证据）

### 1.1 引擎侧：已经是标准 ACP 服务器

| 能力 | 证据 |
|---|---|
| `serve` 子命令：`--host/--port/--tls/--allowed-origin/--dangerously-unauthenticated` | `engine/goose/crates/goose-cli/src/cli.rs:873-910` |
| 路由：`/acp`（POST/GET/DELETE + WebSocket upgrade）、`/health`、`/status` | `engine/goose/crates/goose/src/acp/transport/mod.rs:225-247` |
| 鉴权：`X-Secret-Key` 头 **或 `?token=` 查询参数**，常量时间比较 | `engine/goose/crates/goose/src/acp/transport/auth.rs:15-35` |
| 编译时已带 `acp-http`（远程传输），未带 `roaming` | `goose.lock.json` → `build_command` |
| P2P 漫游：iroh（QUIC + 公网 relay）实现"已认证的 ACP 传输"，自带设备公钥信任簿 | `engine/goose/crates/goose-roaming/README.md:3-42` |
| 会话持久化：SQLite `sessions.db`（WAL） | `engine/goose/crates/goose/src/session/session_manager.rs:40`、`:1104` |
| 模块系统与工具都在宿主进程侧 | `crates/hx-module/src/{manifest,lifecycle,host}.rs` |

关键含义：

- **远程 ACP 不是待建能力，是已编译进产物的能力。** ACP 的 Streamable HTTP/WebSocket
  transport RFD 里，"Reference Implementation (in progress)" 点的就是 goose——我们站在标准线上。
- **单用户假设是硬约束**：`serve` 只有一个全局静态 secret，没有 user/device/workspace 概念，
  没有每设备吊销、没有速率限制。云上不能一个进程服务多个人。
- `?token=` 是为了浏览器 WebSocket 无法自定义 header 而存在的妥协；上公网后 token 会进
  代理日志、浏览器历史，**必须改**（见 §6）。

### 1.2 桌面侧：本来就是"ACP 客户端 + 本地 host 管理器"

| 事实 | 证据 |
|---|---|
| 主进程 spawn `crane-engine serve --tls --platform desktop --host 127.0.0.1` | `apps/desktop/src/gooseServe.ts:373-383` |
| 渲染层用官方 SDK 的 WS 客户端直连后端，自带重连/恢复 | `apps/desktop/src/acp/acpConnection.ts:12-14`、`:141` |
| 已有「外部后端」：URL + secret + 证书指纹 + 远端工作目录 | `apps/desktop/src/main.ts:1005-1025`、`:1240-1285` |
| 设置页已有入口 | `apps/desktop/src/components/settings/app/ExternalBackendSection.tsx` |
| 会话列表来自引擎（`session/list`），不是渲染层本地库 | `apps/desktop/src/acp/sessions.ts:48`、`:165` |

也就是说：**"桌面连云端"这条链路今天就能跑通**——把 `crane serve` 放到一台有公网入口的机器上，
在设置里填 URL 和 secret 即可。缺的是账号、配对、证书、多设备，不是协议。

### 1.3 前端侧：唯一的移植障碍是 Electron API

- `window.electron.*` 在 `apps/desktop/src` 下出现在 **69 个文件 / 251 处**（去掉测试是 **59 个文件**），
  覆盖设置、文件对话框、通知、剪贴板、截图、窗口控制……
- 好消息：ACP 层只依赖一个 `getAcpUrl()`（非测试代码里只有 `acpConnection.ts:141` 和
  `providers.ts:228` 两处 Electron 引用），把连接信息注入方式抽象掉，`src/acp/*` 基本可以原样复用。
- 坏消息：组件直接读 `window.electron`，Web/移动端会一片 `undefined`。

### 1.4 容易漏掉的现成素材

| 素材 | 位置 | 为什么重要 |
|---|---|---|
| **并发保护已有** | `engine/goose/crates/goose/src/agents/active_run.rs:19-69` | 同一进程内同一 session 的并发 prompt 已被 `AgentRunExists` 拒绝；缺的是跨进程租约 |
| **`session_cwd` 为远程设计** | `engine/goose/crates/goose/src/acp/server_factory.rs:20-24`、`:101-104` | 远程客户端可以让 host 决定工作目录，不用假设客户端本地路径 |
| **Telegram gateway** | `engine/goose/crates/goose/src/gateway/` | 已有配对码、每用户会话、审批转发；是"手机消息通道"的现成参考 |
| **官方 roam 浏览器客户端** | `engine/goose/crates/goose-roaming/README.md:154-168` → `aaif-goose/goose-mobile/mobile-web` | iroh 编译成 wasm 跑在浏览器标签里，纯 React，无 Tauri、无本地桥；手机浏览器可直接当 roam peer |
| **上游 Dockerfile** | `engine/goose/Dockerfile:1-60` | 云容器不用从零写 |
| **MCP Apps 代理仅 loopback** | `apps/desktop/src/components/McpApps/McpAppRenderer.tsx:113-115`、`acp/mcp_app_proxy.rs:277` | Web/手机端暂时用不了现有 MCP App UI，需要单独放大限制 |

这几条会改变结论的优先级：**"手机连自己电脑"比想象中近**——不需要账号体系，
用 roam 的连接卡（二维码）就能打通，浏览器里跑 wasm iroh 即可。

---

## 2. 开源项目调研：别人怎么切

| 项目 | 形态 | 可借鉴 | 不适合照搬 |
|---|---|---|---|
| **OpenCode** | server-first：`opencode serve` 提供 HTTP/OpenAPI，TUI/桌面/Web/第三方 App 都是客户端；v2 有 `opencode pair`（二维码 + 5 分钟一次性链接） | **协议即产品**；headless server + 多客户端；配对流程 | 它的 server 默认本地单用户，云端多租户要自己补 |
| **Zed** | 本地 UI + `collab` 服务器（WebSocket RPC）+ CRDT 文本 + headless remote server（SSH/WSL/Docker） | 远程开发＝"UI 在本地、能力在远端"；RPC 多路复用 | CRDT 是为多人同时编辑文本；agent 会话不需要 |
| **goose（上游）** | ACP + `serve` + `roam`（iroh P2P，公钥互信，relay 打洞） | 我们已经有源码和补丁链；P2P 是隐私最优解 | 手机后台/推送不是它的强项 |
| **Letta** | 明确四种部署：纯本地 / 自托管 App Server / 云托管沙箱 / 云 + 连接自己的电脑 | **部署矩阵**这个产品表达方式；同一 agent 身份跨环境 | 它的中心化 memory 服务不是我们的路线 |
| **Happy** | 手机 App + 自托管 relay + 本地 CLI；E2E 加密，relay 只看到"有会话"，看不到内容 | 手机连本地 agent 的完整产品范式；relay 不碰明文 | 只做消息转发，没有工作区/工具语义 |
| **Joplin / AFFiNE / Obsidian / Actual** | 本地优先 + 同步服务（部分 CRDT） | 离线体验、冲突 UX | 同步模型是为"同一份文档多端编辑"，不是 agent 执行 |
| **Home Assistant** | core + companion apps + 推送 + 远程访问 | 设备配对、推送、远程访问的产品化 | 领域不同 |

### 调研结论

1. **agent 类产品的主流是 host/client，不是 sync**：OpenCode、Zed、Letta、Happy 都是
   "一端执行、多端观看/操作"。真正做 CRDT 同步的只有编辑器（Zed 的文本、AFFiNE）。
2. **手机端有两种现实路径**：
   - 连自己的电脑（Happy / OpenCode + Tailscale / iroh）——隐私好、零算力成本、依赖网络可达；
   - 连云端工作区（Letta Cloud / Codex cloud）——随时可用、要付算力、要处理密钥与隔离。
   成熟产品通常**两条都支持**，让用户选。
3. **配对是移动端的第一道产品门槛**：二维码 + 一次性短链 + 设备公钥，比"填 URL 和密码"体验好一个量级。
4. **推送必须由控制平面发**：host 在 NAT 后面，APNs/FCM 需要一个稳定在线的服务。

---

## 3. 三个候选架构

### A. 纯云（server-first）

所有工作区跑在云容器，客户端只是浏览器/App。

- 优点：多设备天然一致；手机随时可用；升级、备份、算力集中管理。
- 缺点：违背"本地优先"卖点；离线不可用；每个用户都是持续成本；密钥、代码、隐私全在云上；
  需要账号、计费、合规、运维一整套。**不适合作为主形态。**

### B. 纯 P2P（本地 host + 漫游）

桌面就是 host，手机通过 iroh/中继直连。

- 优点：数据不出户；零服务器成本；和现有 `goose-roaming` 完全契合。
- 缺点：电脑关机/睡眠就失联；手机后台长连接不可靠；企业网络常封 UDP；
  推送仍需一个在线服务；多设备同时在线时的会话仲裁要自己做。**适合作为高级选项，不适合做唯一形态。**

### C. 混合：Host + 控制平面 + 瘦客户端（推荐）

Host 可以在本地也可以在云；控制平面只做"让客户端找到 host"和"叫醒用户"。

- 优点：保留本地优先；云端作为可选工作区；手机端一套代码连两种 host；
  控制平面很薄，可以晚点做、可以自托管。
- 缺点：要维护一个服务；"工作区在哪"成为用户需要理解的概念（用产品文案化解）。

### 对比

| 维度 | A 纯云 | B 纯 P2P | C 混合 |
|---|---|---|---|
| 离线可用 | ✗ | ✓（同一局域网） | ✓ |
| 手机随时可用 | ✓ | ✗（依赖家里电脑） | ✓ |
| 隐私 | 低 | 最高 | 可选 |
| 服务器成本 | 高（持续） | 近乎零 | 低（只做信令/推送） |
| 运维复杂度 | 高 | 低 | 中 |
| 多设备一致 | 天然 | 需仲裁 | 同一 host 天然一致 |
| 与现有代码距离 | 中 | 近（启用 roaming） | **最近** |

**选 C。** 它不是"折中"，而是把 A 和 B 都变成 C 的两种 host 位置。

---

## 4. 推荐架构

### 4.1 分层

```
┌──────────────────────── 客户端（都是 ACP client） ────────────────────────┐
│  Desktop (Electron)      Web 控制台 (PWA)       Mobile (iOS/Android)  CLI  │
│  ├ 本地 host 管理         ├ 登录/工作区列表       ├ 配对/推送/审批          │
│  └ 现有 UI                └ 复用会话组件          └ 轻量会话 UI              │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │  ACP over WSS（JSON-RPC）
              ┌─────────────────┴──────────────────┐
              │           控制平面（薄）             │
              │  身份 / 设备 / 工作区注册表          │
              │  配对票据 / 短期 token / 路由        │
              │  事件扇出 → APNs / FCM              │
              │  ❌ 不存消息正文  ❌ 不跑 agent       │
              └───────┬──────────────────┬─────────┘
                      │ 反向隧道/WSS      │ 直连（局域网/公网）
              ┌───────▼───────┐   ┌──────▼────────┐
              │ 本地 host      │   │ 云工作区容器   │
              │ crane-engine  │   │ crane-engine  │
              │ 工作区目录     │   │ 卷 + 快照      │
              │ sessions.db   │   │ sessions.db   │
              └───────────────┘   └───────────────┘
```

### 4.2 协议：ACP 是唯一契约

- 本地：stdio（CLI）或 loopback TLS（桌面）。
- 远程：`wss://host/acp`，与现在完全一致；不建议自造 REST/GraphQL 层。
- 对齐 ACP transport RFD：Streamable HTTP（SSE）与 WebSocket 同端点，未来 v2 有
  `Last-Event-ID` 断线重放。**不要在这上面发明私有协议**，否则以后每加一个端都要重写一遍。
- 现有自定义扩展（context report、permission、recipe、live voice）走 ACP 的 custom method，
  继续复用；移动端可以只实现子集能力，用 `initialize` 的能力协商声明。

### 4.3 身份与配对

三个概念要分清：

| 概念 | 含义 | 存放 |
|---|---|---|
| 账号（account） | 人 | 控制平面 |
| 设备（device） | 一台手机/电脑，持有密钥对 | 端上 Secure Enclave / Keystore |
| 工作区（workspace） | 一份代码 + 会话 + 配置 | host 的目录/卷 |

配对流程（参考 OpenCode v2 + Happy）：

1. Host 显示二维码：`crane://pair?host=<id>&ticket=<one-time>&pk=<host_pubkey>`，5 分钟过期、一次有效。
2. 手机扫码 → 生成设备密钥对 → 用 ticket 换取**短期 ACP token**（15 分钟）+ 刷新凭据。
3. 之后每次连接：设备私钥签名挑战 → 控制平面签发短期 token；host 侧只认"公钥白名单"。
4. 吊销 = 从白名单删公钥 + 作废刷新凭据；不依赖轮换全局 secret。

这与 `goose-roaming` 的 `TrustBook` 模型一致（公钥互信、可吊销、默认拒绝），可以对齐实现。

### 4.4 会话模型：单写者 + 追加日志

**不要做 CRDT。** 理由：

- 会话是 agent 的执行记录，不是多人同时编辑的文档；同一 session 并发 prompt 本身就是未定义行为。
- ACP 已经有 `session/load`（服务端重放历史）与 `session/list`，跨端连续性天然成立：
  手机连上同一个 host，`session/list` → `session/load` 即可接着看/接着说。
- 真正需要解决的是**并发控制**，不是合并：
  - 引擎进程内已经有保护：同一 session 的并发 prompt 会被 `AgentRunExists` 拒绝
    （`engine/goose/crates/goose/src/agents/active_run.rs:19-69`）；
  - 缺的是**跨进程**租约：本地多窗口/多引擎共享同一 `sessions.db` 时，各自进程都不知道对方在跑；
  - 产品语义：一个 session 同时只允许一个"驱动端"（持有 lease），其他端只读；
  - 驱动权可以显式"接管"（类似 Google Docs 的编辑锁，但不需要 CRDT）；
  - 审批请求广播给所有在线端，**第一个响应生效**，其余收到"已被处理"。

需要"共享"时用 **fork**（引擎已有 `session/fork`，见 `apps/desktop/src/acp/sessions.ts:326`）：
一条会话复制成两条独立分支，各自演进，不做实时合并。这也顺便解决了"分享给别人看"的场景。

跨 host 迁移（本地 ↔ 云）走**快照**：

```
暂停 host → SQLite WAL checkpoint → tar(workspace 目录 + sessions.db + 配置)
→ 上传/下载 → 新 host 解包 → 恢复
```

单向、可验证、可回滚。**不做双向同步**，避免把"两个 agent 同时改同一个仓库"的灾难引入产品。

### 4.5 云端：一个工作区一个容器

- 镜像 = `crane-engine` + 基础工具链（git/node/python…），工作区挂卷。
- **单用户单进程**：引擎没有租户隔离，不要试图一个进程服务多人。
- 入口：TLS 在 ingress 终止，引擎仍只听 loopback；token 由控制平面签发。
- 空闲休眠 + 快照恢复（scale-to-zero），否则成本不可控。
- 密钥（模型 API key）只存在服务端 secret store，**永不下发到手机**；手机只拿 ACP token。
- 云工作区的审批策略要独立于本地：默认更严（云上无人看守），高危操作必须手机/桌面确认。

### 4.6 移动端：瘦客户端

必须有的能力（按优先级）：

1. 配对 + 工作区/会话列表 + 流式对话（含思考块折叠）。
2. **审批**：工具调用卡片、允许一次/总是/拒绝；这是手机上最高频的价值动作。
3. **推送**：任务完成、需要审批、出错；点通知直达会话。
4. diff / 文件变更审阅（只读优先，编辑后置）。
5. 语音（引擎已有 live voice，手机是最自然的入口）。
6. 分享/粘贴/拍照作为输入。

不需要：跑引擎、跑 MCP 工具、本地文件系统、终端、扩展管理。

技术选型：

| 方案 | 复用 | 风险 |
|---|---|---|
| **PWA** | 复用现有 React 组件最多 | iOS 后台推送/长连接弱；无钥匙串级存储 |
| **PWA + iroh-wasm** | 浏览器直接当 roam peer，**不需要服务器/账号**；上游 `goose-mobile/mobile-web` 已验证 | 依赖公网 relay；手机锁屏后长连接会断；仍无推送 |
| **Expo / React Native** | 复用 TS 类型 + ACP 客户端逻辑，UI 重写 | 两套 UI；WS 需 polyfill（成熟） |
| **Capacitor** | 复用 Web UI + 原生壳 | WebView 长列表性能；Electron API 仍要 shim |
| **Tauri v2 mobile** | 复用 TS + Rust（`hx-acp`） | iOS 后台限制；生态/构建复杂度高 |

建议：**无论哪条路，都先做 PWA（顺带完成平台层解耦），原生壳后置**。差别在连谁：

- 如果先做**云端**：PWA 连控制平面拿 token → 连云 host。需要 P1 的控制平面。
- 如果先做**手机连自己电脑**：PWA + iroh-wasm 直接当 roam peer，扫码换卡即可，
  **不需要账号、不需要控制平面、不需要公网 IP**；代价是没有推送、锁屏断连。
  这是"两周能看到东西"的路径，适合先验证需求。

原生壳（Expo）等"推送 + 锁屏后仍要收审批"成为硬需求再上；此时控制平面反正也要建了。
这样避免两套 UI 同时维护，也不会为了推送过早背上账号体系。

### 4.7 网络路径优先级

1. **局域网直连**：`ws://192.168.x.x:port/acp`（家庭/办公室）。
2. **控制平面反向隧道**：host 主动连出 WSS，客户端连控制平面，按 workspace 路由。
   NAT 友好、企业网友好，是"手机随时可用"的默认路径。
3. **iroh P2P（可选）**：启用 `roaming` feature，直连成功就不走中继；失败回落到 2。
   浏览器端已有现成路径（iroh → wasm，QUIC over WebSocket 到 relay，见 `goose-mobile/mobile-web`）；
   原生端需要自带 iroh 绑定，成熟度和包体积要实测。

---

## 5. 落地路线

### P0 — 客户端可移植（2–3 周）

目标：**浏览器里能连本机 `crane serve` 聊天**，证明接缝成立。

- 抽出 `packages/crane-client`：`src/acp/*` + 协议类型 + 会话控制器；只暴露
  `createClient({ url, token })`，不 import Electron。
- 定义 `PlatformBridge`（文件、对话框、通知、剪贴板、设置、窗口、截图、更新），
  先实现 `electron` 与 `web` 两套；组件通过 context 取，不再直接摸 `window.electron`。
- `apps/web`（Vite + 同一套 React）：先只做「连接 + 会话列表 + 聊天 + 审批」。
- 验收：Chrome 打开 `http://localhost:5173`，扫码/粘贴 URL+token，能完整跑一轮工具调用。

### P0.5 — 手机连自己电脑（1–2 周，可选但推荐先试）

目标：**不建账号、不买服务器，手机浏览器扫二维码就能用**。

- 构建带 `roaming` feature 的引擎；`crane-engine roam share`（或复用 `goose roam`）。
- PWA 复用 P0 的客户端包；iroh 走 wasm（参考 `goose-mobile/mobile-web`）。
- 连接卡做成二维码（`ConnectionCard` 已含公钥 + relay），host 侧 `accept` 公钥。
- 验收：同一 WiFi / 外网各一次，从扫码到发出第一条消息 < 1 分钟；断线后 `session/load` 恢复。
- 明确不做：推送、锁屏后台。这一阶段只验证"手机端值不值得做"。

### P1 — 云工作区（4–6 周）

目标：**换一台电脑，浏览器登录就能接着干活**。

- 镜像与编排：engine + 工具链 + 卷；空闲休眠/唤醒；快照备份。
- 控制平面 MVP：OAuth 登录、workspace CRUD、短期 token 签发、反向隧道、`/status` 健康检查。
- 桌面端复用现有「外部后端」入口，填入云端 workspace 即可，不改协议。
- 验收：本地创建会话 → 云端打开同一 workspace → 历史完整；关闭本地电脑不影响云端。

### P2 — 手机端（4–6 周）

目标：**离开电脑也能审批和追问**。

- 配对（二维码 + 一次性票据）、设备密钥、推送注册。
- 会话列表 + 流式 + 审批 + 通知深链；只读 diff 先上。
- 控制平面：事件扇出到 APNs/FCM（只发"有事件"，正文不落库）。
- 验收：手机锁屏收到"等待审批"→ 点开 → 允许 → 桌面端继续执行；全程 < 10 秒。

### P3 — 漫游与离线（3–4 周，可选）

- 启用 `roaming` feature；host 与手机互加公钥；中继只做打洞。
- 工作区快照迁移（本地↔云）与恢复演练。
- 验收：同一 WiFi 下不经过控制平面直连；断网重连后 `session/load` 恢复现场。

---

## 6. 引擎侧最小补丁清单

按必要性排序：

1. **多凭据/设备身份**（必须）：把单一 `secret_key` 换成"token 校验器"——
   - 支持多个短期 token（带 device_id、workspace_id、过期时间）；
   - 保留静态 secret 作为本地模式；
   - 吊销单设备不影响其他设备。
   - 现状：`auth.rs` 只比较一个字符串。
2. **去掉 `?token=` 的默认用法**（必须）：浏览器用"一次性 ticket 换 HttpOnly cookie"，
   或 WebSocket subprotocol；query token 仅保留给本地调试。
   - 现状：`auth.rs:25-31` 同时接受 header 和 query。
3. **`/status` 增加工作区元信息**（建议）：版本、workspace id、能力集、会话数、是否忙碌。
   云端路由和客户端"选择工作区"都要用。
4. **会话租约/驱动权**（建议）：`session/attach` 返回当前 driver；非 driver 的 prompt 返回明确错误。
   纯客户端实现也能凑合，但放引擎更可靠。
5. **事件补偿**（建议）：ACP v1 断线期间的通知不重放；客户端重连后靠 `session/load` 重建，
   但"正在生成的半截回复"会丢。短期方案：引擎在 session 上保留最近 N 条事件，
   提供 `session/events?since=` 自定义方法；长期等 ACP v2 的 `Last-Event-ID`。
6. **CORS/Origin**（必须）：Web 控制台需要把其 origin 加进 allowlist；现状只允许 loopback + file。
   - 现状：`transport/mod.rs:33-99` 的 `AcpOriginPolicy`。
7. **记忆路径统一**（必须，云端前）：现在有三套解析器——
   桌面 UI 走 `appData/Crane/crane/config/memory`（`memoryAccess.ts:33-46`）、
   引擎 PromptManager 走 `GOOSE_PATH_ROOT`（`prompt_manager.rs:234-247`）、
   内置 MemoryServer 用 `etcetera` 的 `APP_STRATEGY` 不跟随 `GOOSE_PATH_ROOT`
   （`goose-mcp/src/memory/mod.rs:278-296`）。
   容器里用 `GOOSE_PATH_ROOT` 隔离工作区时，三者会指向不同目录。
8. **MCP Apps 代理放开**（建议）：现在只允许 loopback（`mcp_app_proxy.rs:277`、
   `McpAppRenderer.tsx:113-115`），Web/手机端无法渲染 MCP App。要么按 origin allowlist 放开，
   要么让 App HTML 走 ACP 传输。
9. **roaming feature**（可选）：`goose.lock.json` 的 build command 增加 `roaming`，
   体积与依赖需实测（iroh + QUIC）。

---

## 7. 前端改造清单

1. **依赖倒置**：`window.electron` → `PlatformBridge`（59 个非测试文件，逐步替换，先聊天主路径）。
2. **客户端包**：`src/acp` → `packages/crane-client`；desktop/web/mobile 共用。
   连接入口只有 `getAcpUrl()` 一处，改造面很小。
3. **认证注入**：`getAcpUrl()` 改为 `getConnection()`（URL + token + 刷新），三端各自实现。
4. **本地直读的 UI 要分家**：记忆、`.cranehints`、技能禁用、模块目录、预览、最近目录都是
   Electron 直接读写本机文件；远程 host 上这些界面要么改走 ACP，要么标记为"仅本地"并隐藏。
   尤其是记忆 IPC 会拒绝远程路径（`main.ts:2777-2804`），云端会直接不可用。
5. **外部后端凭据别明文**：`settings.json` 里的 `externalGoosed.secret` 是普通字段
   （`utils/settings.ts:6-12`），和引擎把 provider key 放 keyring 不是一个安全等级；
   上云前改用系统钥匙串。
6. **路由与布局**：现有 `NavigationProvider` 已提到 App 根，加一个 `mobile` 布局分支即可；
   会话列表/详情在窄屏走两级路由（仓库已有 `useIsMobile`）。
7. **移动端组件**：审批卡、工具调用、diff 需要单独的紧凑形态；不要直接缩小桌面卡片。
8. **i18n**：新文案继续走 `defineMessages`（`pnpm lint:check` 会查）。
9. **能力探测**：`initialize` 的能力集决定隐藏哪些入口（如扩展管理、终端、截图、MCP Apps）。

---

## 8. 明确不做（反模式）

- ❌ **给聊天记录上 CRDT**：冲突合并对 agent 执行记录没有意义，只会增加调试成本。
- ❌ **把 Electron 塞进手机**（Capacitor 包一层就完事）：桌面 API 面太大，体验也不对。
- ❌ **在手机上跑引擎**：145MB 二进制 + 进程/文件系统/密钥环依赖，iOS 根本不成立。
- ❌ **一个 `serve` 进程服务多个用户**：没有租户隔离，权限/密钥/会话全会串。
- ❌ **自建同步引擎**（ElectricSQL/Zero/PowerSync）：它们解决的是"Postgres 到客户端的读同步"，
  我们的问题是"客户端到 host 的控制通道"，方向相反。
- ❌ **为远程另写一套 REST API**：ACP 已经是标准，另起一套等于永久维护两份语义。
- ❌ **把模型 API key 下发到手机**：手机只持有短期 ACP token。

---

## 9. 风险与开放问题

| 风险 | 影响 | 缓解 |
|---|---|---|
| 引擎单用户假设 | 云端只能一工作区一容器，成本高 | 休眠 + 快照；按需启动 |
| 静态 secret / query token | 公网泄露面 | P0 就改短期 token + cookie/subprotocol |
| 断线丢半截回复 | 手机切网常见 | 事件补偿或重连后 `session/load` |
| Windows-only 工具链 | 云端 Linux 镜像里部分模块不可用 | 模块清单加 `platforms` 字段；云端禁用桌面类模块 |
| 推送合规（中国大陆） | APNs/FCM 不可用 | 国内走厂商推送通道；或先只做"前台轮询 + 本地通知" |
| 双端 UI 维护 | 人力 | 先 Web 后原生；共享 client 包，不共享全部 UI |
| iroh 移动端成熟度 | P2P 落地不确定 | 默认走控制平面隧道，P2P 作为增强 |
| 记忆三条路径 | 云端注入和 UI 看到的内容不一致 | 统一到 host 侧 API；见 §6.7 |
| MCP Apps 仅 loopback | 手机/Web 打不开应用卡片 | 放开 origin 或改走 ACP；见 §6.8 |
| 每窗口一个引擎 + `--enable-scheduler` | 多窗口可能重复执行定时任务（未实测） | 全局单 scheduler 或加跨进程锁 |
| 外部后端 secret 明文 | 云端凭据泄漏 | 改用系统钥匙串 |

需要产品拍板的三件事：

1. **云端是"卖算力"还是"只做穿透"？** 决定是否要做容器编排、计费、配额。
2. **手机的首要场景是"审批/查看"还是"完整编码"？** 决定 UI 投入和是否需要本地编辑能力。
3. **是否要团队协作（多人同一工作区）？** 如果要，会话租约要升级成共享语义；
   如果不要，单写者模型可以一直用下去。

---

## 10. 参考资料

- ACP Transports（stdio / Streamable HTTP / WebSocket）：https://agentclientprotocol.com/protocol/v1/transports
- ACP Streamable HTTP & WebSocket RFD（goose 为参考实现）：https://agentclientprotocol.com/rfds/streamable-http-websocket-transport
- OpenCode server / SDK / `pair`：https://opencode.ai/docs/server/ 、https://opencode.ai/docs/cli/web/
- Zed collaboration & remote development：https://zed.dev/docs/collaboration/overview 、https://zed.dev/docs/remote-development
- Letta 部署形态：https://docs.letta.com/agent-sdk/deployment
- Happy（E2E 加密手机客户端 + 自托管 relay）：https://happy.engineering/docs/how-it-works
- goose-roaming（iroh P2P）：`engine/goose/crates/goose-roaming/README.md`
- goose 官方 roam 浏览器客户端（iroh→wasm）：https://github.com/aaif-goose/goose-mobile
- 上游 Dockerfile（云镜像起点）：`engine/goose/Dockerfile`
- 上游自定义发行版/远程 UI 说明：`engine/goose/CUSTOM_DISTROS.md:303-326`
