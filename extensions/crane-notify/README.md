# crane-notify

Crane 官方通知推送扩展（MCP stdio 服务器），版本 **0.2.0**。让 agent 把任务结果、告警、构建状态推到钉钉 / 飞书 / 企业微信 / Slack / Telegram，或任意自建 webhook。

零原生依赖：只用 Node 18+ 内置的 `fetch` 与 `node:crypto`，不需要编译。

## 工具列表

| 工具 | 功能 |
|---|---|
| `list_channels` | 列出 `~/.crane/notify.json` 里配置的渠道（webhook 脱敏） |
| `send_text` | 发纯文本到指定渠道（省略则用默认渠道） |
| `send_markdown` | 发 markdown（钉钉/企业微信 markdown、飞书卡片、Slack/Telegram markdown） |
| `send_dingtalk` | 钉钉机器人直发，支持「加签」secret 与 @手机号 |
| `send_feishu` | 飞书自定义机器人直发，支持签名校验 |
| `send_wecom` | 企业微信群机器人直发，支持 @userid |
| `send_slack` | Slack incoming webhook 直发 |
| `send_telegram` | Telegram Bot API 直发（可选 Markdown、静默） |
| `send_webhook` | 任意 JSON POST 到 https 地址（自建集成用） |
| `notify_broadcast` | 同一消息扇出到多个渠道 / 全部渠道，逐渠道返回结果 |
| `notify_task_done` | 任务完成汇报的便捷封装（标题 + 状态 + 详情） |

## 配置

新建 `~/.crane/notify.json`（可用环境变量 `CRANE_NOTIFY_CONFIG` 指定别的路径，或用 `CRANE_NOTIFY_CHANNELS` 直接传 JSON）：

```json
{
  "defaults": ["dev-dingtalk"],
  "channels": {
    "dev-dingtalk": {
      "type": "dingtalk",
      "webhook": "https://oapi.dingtalk.com/robot/send?access_token=xxx",
      "secret": "SECxxx"
    },
    "team-feishu": {
      "type": "feishu",
      "webhook": "https://open.feishu.cn/open-apis/bot/v2/hook/xxx",
      "secret": "xxx"
    },
    "ops-wecom": {
      "type": "wecom",
      "webhook": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx"
    },
    "alerts-slack": {
      "type": "slack",
      "webhook": "https://hooks.slack.com/services/xxx/yyy/zzz"
    },
    "tg-ops": {
      "type": "telegram",
      "token": "123456:ABC",
      "chat_id": "-1001234567890"
    }
  }
}
```

渠道字段：

- 通用：`type`（`dingtalk` / `feishu` / `wecom` / `slack` / `telegram` / `webhook`）
- webhook 类：`webhook`、可选 `headers`、`timeout_ms`
- 钉钉：可选 `secret`（加签）、`at_all`、`title`
- 飞书：可选 `secret`（签名校验）
- Telegram：`token` + `chat_id`，可选 `silent`
- 自定义 `type: "webhook"`：可选 `extra`（额外合并进 payload 的字段）

仓库里的 `notify.example.json` 是完整示例，复制改名即可。

## 安全说明

- 渠道凭据只存在本地配置文件，工具参数里只出现渠道名；`send_webhook` 允许任意 URL 但强制 https（仅 localhost 允许 http）。
- 返回结果里的 URL 会脱敏（query 与后半段路径替换为 `***`）。
- 建议在 Crane 中把本扩展的权限设为需确认模式（设置 → Chat → 权限规则），避免 agent 擅自往群里发消息。

## 在 Crane 中注册

设置 → Extensions → Add custom extension：

- **Type**: Standard IO
- **ID**: `crane-notify`
- **Command**: `node F:\spiker\hermix-next\extensions\crane-notify\src\server.mjs`

或编辑配置文件 `extensions` 段：

```json
{
  "crane-notify": {
    "enabled": true,
    "type": "stdio",
    "cmd": "node",
    "args": ["F:\\spiker\\hermix-next\\extensions\\crane-notify\\src\\server.mjs"],
    "timeout": 60
  }
}
```

## 设置面板（MCP Apps，0.2.0 起）

扩展自带一个可视化设置面板，装完不用手改 `notify.json`：

- 面板 URI：`ui://crane-notify/settings`（资源文件 `ui/settings.html`，`text/html;profile=mcp-app`）
- 打开方式：Crane「更多 → 应用」里找到「消息推送设置」，点启动打开独立窗口（面板专用的三个工具对模型不可见，所以不会在对话里自动弹出）
- 面板能力：新增/编辑/删除渠道、切换默认渠道、填 webhook 后点「测试发送」、保存后原子写回 `~/.crane/notify.json`（权限 0600）
- 每种渠道都带获取 webhook 的中文指引：钉钉 / 飞书 / 企业微信要进对应群的「群机器人」设置加自定义机器人，Slack 在 App 管理页建 Incoming Webhook，Telegram 找 @BotFather 建机器人后取 token 与 chat_id

面板专用的三个工具对模型不可见（`_meta.ui.visibility = ["app"]`），只有面板能调用，避免 agent 擅自改渠道或读到明文密钥：

| 工具 | 功能 |
|---|---|
| `notify_config_read` | 读取当前配置（渠道名 + 字段，env 覆盖与解析错误也会回报给面板） |
| `notify_config_write` | 整体写回渠道与默认渠道（临时文件 + rename 原子替换） |
| `notify_config_test` | 用未保存的草稿渠道发一条测试消息，失败时返回结构化错误 |

面板自测：`npm run panel`（`test/panel.mjs`，校验资源注册、app-only 可见性、配置读写往返与失败路径）。

## 冒烟测试

```bash
cd extensions/crane-notify
npm install
node test/smoke.mjs
```

测试完全离线：本地起一个临时 HTTP 接收端扮演 webhook，通过 `CRANE_NOTIFY_CHANNELS` 注入两个假渠道，验证 MCP 握手、11 个工具、真实投递、广播扇出、自定义 header 与 https 强校验。全部通过标志：

- `INIT OK`（握手成功）
- `TOOLS (11):` 列出全部工具
- `SEND_TEXT: [..."ok":true...]`
- `BROADCAST: sent=2/2`
- `HTTPS GUARD: isError=true`（拒绝非 https 远端地址）
- 退出码 0
