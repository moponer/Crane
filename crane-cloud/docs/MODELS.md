# 模型路由与配置

## 客户端接口

| 接口 | 用途 |
|---|---|
| `GET /v1/models` | OpenAI 兼容模型列表 |
| `POST /v1/chat/completions` | OpenAI 兼容聊天，支持 SSE stream |
| `GET /v1/config/models` | Crane 模型目录、默认模型和免费额度 |
| `PUT /v1/config/models` | 设置账号默认模型及是否允许付费模型 |
| `GET /v1/config/models/usage` | 当前账号最近 100 条以内用量记录 |

所有接口使用 Crane 账号 Bearer token，不使用设备 access token。

桌面 OpenAI-compatible provider 配置：

```text
Base URL: https://hermix.cssso.com/v1
API Key:  Crane 账号 Bearer token
Model:    /v1/config/models 返回的公共模型 id
```

## 服务端配置

生产环境使用服务器上独立运行的 Magpie：`127.0.0.1:3904`，不依赖用户本机 Magpie。
本机配置通过 Magpie 加密备份迁移，详见 `deploy/MAGPIE.md`。

`.env`：

```dotenv
MAGPIE_BASE_URL=https://magpie.example.com/v1
MAGPIE_WEB_KEY=仅服务器持有的 Magpie 管理页 key
MODEL_CATALOG_FILE=/www/wwwroot/crane-cloud/models.json
FREE_DAILY_TOKEN_QUOTA=10000000
```

`MAGPIE_BASE_URL` 应包含上游 `/v1` 前缀（如果 Magpie 使用该前缀）。
crane-cloud 用 `MAGPIE_WEB_KEY` 给每个账号自动签发独立的 gateway key，
不再使用共享 key 承载对话；账号 key 的密文只存在数据库，不写模型目录、
日志或客户端响应。

`models.json` 格式见 `config/models.example.json`。公共 `id` 暴露给客户端，
`providerModel` 才是发送给 Magpie 的模型 ID。`vendor`（可选）是上游厂商展示名
（如 `DeepSeek`、`智谱`、`OpenCode Zen`），会随 `/v1/config/models` 透出，供客户端在
选模型时区分同名的不同上游模型。修改目录后重启 `crane-cloud`。

## 模型定价

价格字段是**整数微元 / 百万 token**（1 元 = 1,000,000 微元）：

| 字段 | 含义 |
|---|---|
| `inputPriceMicrosPerMillion` | 输入价格，微元 / 百万 token |
| `outputPriceMicrosPerMillion` | 输出价格，微元 / 百万 token |
| `free` | 为 `true` 时不扣余额，只消耗每日免费额度 |

**管理后台的输入框用「元 / 百万 token」**，提交时前端换算成微元，
回填时再换算回元。这样管理员填 `1.5` 就是每百万 token 收 1.5 元。

计费公式（服务端）：

```
charge = ceil((输入价 × prompt_tokens + 输出价 × completion_tokens) / 1_000_000)
```

实测校验：输入价 1,500,000、输出价 2,000,000、prompt 239 / completion 10
→ `ceil((1500000×239 + 2000000×10)/1000000) = 379` 微元，与实际扣款一致。

## 额度与计费边界

- 免费模型按 UTC+8 自然日记录 token；
- 默认每账号每天 10,000,000 tokens（`FREE_DAILY_TOKEN_QUOTA`），
  账号级 `daily_free_tokens` 覆盖优先；
- 模型调用必须返回 usage；缺失 usage 会记录 `MODEL_USAGE_MISSING`；
- 不保存 prompt、消息正文或 SSE 内容；
- 付费模型走钱包：reserve → settle → release，失败自动退款；
- 余额不足返回 402 `INSUFFICIENT_BALANCE`，带 `requiredMicros` 等明细。

## 运维

```bash
systemctl restart crane-cloud
journalctl -u crane-cloud -n 100 --no-pager
```

排障码：`MODEL_ROUTER_NOT_CONFIGURED`、`MODEL_NOT_FOUND`、
`FREE_QUOTA_EXHAUSTED`、`MODEL_UPSTREAM_UNAVAILABLE`、`MODEL_USAGE_MISSING`。

## free-pi 客户端版本补丁

`magpie-free-pi@0.1.5`（当前 npm latest）内置的 `free-pi-core.mjs` 把
`FREEPI_CLIENT_VERSION` 写死为 `0.6.16`，而 free-pi 网关 2026-12 起要求
`>= 0.6.28`，否则所有 free-pi 模型返回 426 `upgrade_required`。

`deploy/patch-free-pi-version.sh` 会在 magpie 启动前把本机所有
`free-pi-core.mjs` 的常量改成网关 `/client-version` 返回的 `latest`
（取不到时回退 `0.6.32`）。生产安装方式：

```bash
install -m 755 deploy/patch-free-pi-version.sh /usr/local/sbin/magpie-free-pi-version.sh
mkdir -p /etc/systemd/system/magpie-cloud.service.d
cat > /etc/systemd/system/magpie-cloud.service.d/10-free-pi-version.conf <<'UNIT'
[Service]
ExecStartPre=/usr/local/sbin/magpie-free-pi-version.sh
UNIT
systemctl daemon-reload
systemctl restart magpie-cloud
```

插件升级后若上游修好版本号，这段补丁会在常量已等于 `latest` 时自动跳过；
也可以用 `systemctl cat magpie-cloud` 确认 drop-in 仍然生效。
