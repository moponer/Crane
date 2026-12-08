# Magpie Cloud 部署

目标：服务器上运行独立 Magpie，不依赖桌面端。

## 地址与职责

- `127.0.0.1:3904`：Magpie 模型网关；
- `127.0.0.1:3905`：Magpie Web 管理页；
- `127.0.0.1:3903`：Crane Cloud API；
- Crane Cloud 通过 `127.0.0.1:3904/v1` 调用 Magpie；
- 两者均不直接暴露公网。

## 服务

`deploy/magpie.service` 启动 `/usr/local/bin/magpie serve --web=127.0.0.1:3905`。
服务账号：`magpie-cloud`，数据目录：`/var/lib/magpie`。
管理凭据与环境配置：`/etc/crane-cloud/magpie.env`，权限 640。

## Provider / 模型配置

Provider、订阅账号、routing group 都保存在服务器上的 Magpie 数据目录中。
本地配置通过加密备份迁移，但服务器运行时不依赖桌面端。首次配置建议通过 SSH 隧道访问管理页：

当前服务器还安装了一个最小 OpenCode CLI 作为模型宿主配置，并由 Magpie 接管其路由；
它不需要桌面端，也不需要用户在本机运行 Magpie。

```bash
ssh -N -L 3905:127.0.0.1:3905 <server>
```

然后打开 `http://127.0.0.1:3905` 添加 Provider 或订阅，创建 routing group。

也可以用服务器 CLI：

```bash
sudo -u magpie-cloud -H /usr/local/bin/magpie provider add <preset> <key>
sudo -u magpie-cloud -H /usr/local/bin/magpie group add <name> models=... routing=smart
sudo -u magpie-cloud -H /usr/local/bin/magpie models
```

## 从本地 Magpie 迁移配置

使用 Magpie 自带的加密备份，不复制明文数据库：

```bash
magpie backup --sign-ins magpie-backup.magpie
magpie restore --no-agents --no-library --no-usage magpie-backup.magpie
```

将加密备份通过 ops-mcp 上传到服务器，使用服务器专用账号恢复：

```bash
chown -R magpie-cloud:magpie-cloud /var/lib/magpie
runuser -u magpie-cloud --preserve-environment -- \
  /usr/local/bin/magpie restore --no-agents --no-library --no-usage \
  /path/to/magpie-backup.magpie
systemctl restart magpie-cloud
```

恢复会覆盖 gateway keys，因此要在 restore 完成后重新签发 Crane key：

```bash
/usr/local/bin/magpie gateway-key issue --ttl 720h --name crane-cloud --json
```

用返回 JSON 中的完整 key 更新 Crane `.env`，不要使用 `gateway-key list` 的脱敏显示值。
生产验收后删除服务器上的迁移包和 passphrase 文件。

## Crane Cloud 对接

Crane Cloud 不向桌面/手机下发上游 provider key，也不让所有账号共用一把
gateway key：

- 每个 Crane 账号在第一次调用模型时，服务端自动在 Magpie 上创建
  `crane-account-<accountId>`，限额为当天账号额度（默认 10,000,000 tokens/day），
  然后只用这把 key 转发该账号的对话请求。
- key 的密文保存在 `account_gateway_keys`（由 `007_account_gateway_keys`
  创建），用 `BETTER_AUTH_SECRET` 派生密钥做 AES-256-GCM 加密。
- 账号额度在 Crane Cloud 侧仍按 `account_model_settings.daily_free_tokens`
  独立计量；Magpie key 限额只是上游保险丝，不应该低于账号额度。
- `crane-cloud` 这把共享 key 只留给后台只读接口（例如模型列表）和
  `MAGPIE_WEB_KEY` 未配置时的开发/测试兜底，不再承载账号对话。

自动签发依赖 `.env` 里的 `MAGPIE_WEB_KEY`：

```dotenv
MAGPIE_BASE_URL=http://127.0.0.1:3904/v1
MAGPIE_API_KEY=<crane-cloud gateway key, 仅后台只读>
MAGPIE_WEB_KEY=<magpie web 管理页 key>
# 可选，默认 http://127.0.0.1:3905
MAGPIE_WEB_URL=http://127.0.0.1:3905
```

如果需要手工管理共享 key：

```bash
sudo -u magpie-cloud -H /usr/local/bin/magpie gateway-key add crane-cloud
sudo -u magpie-cloud -H /usr/local/bin/magpie gateway-key limit crane-cloud day --tokens 1000000
sudo -u magpie-cloud -H /usr/local/bin/magpie gateway-key models crane-cloud <provider/model>...
```

然后重启：

```bash
systemctl restart crane-cloud
```

Crane 模型目录的 `providerModel` 必须填写 Magpie 返回的 `provider/model`。
不能在 Crane 的模型目录中暴露 Magpie gateway key 或上游 provider key。

## 健康检查

```bash
/usr/local/bin/magpie healthcheck --addr 127.0.0.1:3904
systemctl is-active magpie-cloud crane-cloud
curl -fsS https://hermix.cssso.com/health
```

Web 管理页不暴露公网。后续若需要公网访问，应使用独立域名、单独认证或 Cloudflare Access，
不能与普通用户 API 混用。
