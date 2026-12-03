# Crane Cloud 生产部署（无 Docker）

当前生产根目录：`/www/wwwroot/crane-cloud`。

## 运行形态

- `releases/<id>/app/`：编译后的 Node API 与全部生产依赖；
- `current`：当前 release 的原子符号链接；
- `.env`：共享生产环境，root:crane-cloud、权限 640；
- `crane-cloud.service`：原生 Node 22 systemd 服务；
- `postgresql.service`：系统 PostgreSQL 13；
- 数据库：`crane_cloud`，角色：`crane`；
- 数据目录：`/var/lib/pgsql/data`，不在 release 中。

当前首发：

- 公网：`https://hermix.cssso.com`；
- API：`127.0.0.1:3903`；
- nginx `/` → 3903；
- nginx `/ops/` → ops-mcp 3902；
- 旧 `hermix-relay.service`：inactive、disabled；
- 运行时不依赖 Docker。

## 服务操作

```bash
systemctl status crane-cloud postgresql
systemctl restart crane-cloud
journalctl -u crane-cloud -n 100 --no-pager
curl -fsS https://hermix.cssso.com/health
```

## Auth migration

新部署或 Better Auth 升级后执行：

```bash
set -a; source /www/wwwroot/crane-cloud/.env; set +a
cd /www/wwwroot/crane-cloud/current/app
runuser -u crane-cloud --preserve-environment -- \
  /www/server/nodejs/v22.16.0/bin/node \
  node_modules/auth/dist/index.mjs migrate --config dist/auth.config.js -y
```

API 启动时自动执行 Crane Remote SQL migration。生产 release 的 `app/tsconfig.json`
必须是独立配置，不能保留指向 monorepo `../../tsconfig.base.json` 的 extends。

## 跨平台制品

从 Windows 上传 pnpm deploy 产物后，在 Linux 上执行：

```bash
/www/server/nodejs/v22.16.0/bin/node \
  /www/wwwroot/crane-cloud/current/repair-native-links.mjs \
  /www/wwwroot/crane-cloud/current/app
```

脚本：`scripts/repair-native-links.mjs`。它恢复 Windows tar 未保留的 pnpm 顶层链接，
不联网、不下载依赖。长期更推荐直接在 Linux CI 构建原生 release。

## PostgreSQL 认证

- 本地 Unix socket 的 postgres 管理继续使用 peer；
- `127.0.0.1/32`、`::1/128` 应用连接使用 scram-sha-256；
- 修改认证前备份 `pg_hba.conf`；
- PostgreSQL 不开放公网访问。

## 后续切换 crane.cssso.com

1. 准备 DNS、nginx server_name 与证书；
2. 修改 `.env` 的 `PUBLIC_URL`、`BETTER_AUTH_URL`、`TRUSTED_ORIGINS`；
3. 重启 `crane-cloud`；
4. 验证 HTTPS、WSS、账号 Origin 与 Remote；
5. 决定是否保留 hermix.cssso.com。
