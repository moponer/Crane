# Hatchet 部署说明

## 这是什么

Hatchet 是本项目 Workflow Worker 的调度后端。云端把工作流定义交给 Hatchet，
Hatchet 负责排队、重试、持久化，实际执行由 Worker 进程完成——Worker 再通过
Remote Protocol 把每一步派给在线的桌面 Host。

## 已核实的事实

用 `hatchet-engine:latest`（v0.120.24）实测得出，不是猜的：

| 事实 | 证据 |
|---|---|
| 镜像 entrypoint 是 `/bin/sh -c /hatchet/hatchet-${SERVER_TARGET}` | `docker image inspect` |
| **必须** 设 `SERVER_TARGET=engine`，否则容器立刻退出 | 镜像里只有 `hatchet-engine` 二进制 |
| 镜像内没有 migrate 工具 | `/hatchet/` 只有 `atlas-apply.sh` 与 `hatchet-engine`，而前者引用的 `hatchet-migrate` 不存在 |
| engine 启动时自己建表 | 连不上库时报 `could not load server config: ... dial tcp 127.0.0.1:5431` |
| 默认连 `127.0.0.1:5431` | 同上，所以必须用 `DATABASE_URL` 覆盖 |

## 为什么不用官方 compose

官方 compose 包含 dashboard、RabbitMQ、多个 worker，内存需求约 2GB+。
本机是 3.5GB / 2 核，且已跑着 crane-cloud、Magpie、MySQL、MongoDB，
可用内存约 1GB。因此只跑 engine + PostgreSQL，队列用 PostgreSQL 后端
（`SERVER_QUEUE_KIND=postgres`），不引入 RabbitMQ。

## 部署

```bash
cd /opt/hatchet
# 1. 生成密钥
cat > .env <<EOF
HATCHET_POSTGRES_PASSWORD=$(openssl rand -hex 16)
HATCHET_COOKIE_SECRET=$(openssl rand -hex 32)
HATCHET_ENCRYPTION_KEK=$(openssl rand -hex 32)
HATCHET_JWT_ROOT_KEY=$(openssl rand -hex 32)
EOF
chmod 600 .env

# 2. 启动
docker compose up -d
docker compose logs -f engine
```

## 验收

```bash
# 端口在听
ss -lntp | grep 7077
# 容器健康
docker compose ps
```

## 拿到 Worker 用的 token

Worker 需要 `HATCHET_CLIENT_TOKEN`。Hatchet 的 token 由 engine 签发，
用官方 CLI 或管理 API 获取。在只有 engine 的部署里，最直接的方式是
用 `hatchet-cli` 容器连上来创建：

```bash
docker run --rm -it --network hatchet_default \
  -e HATCHET_CLIENT_HOST_PORT=engine:7077 \
  ghcr.io/hatchet-dev/hatchet/hatchet-cli:latest \
  quickstart --help
```

（这一步尚未在本机验证过，首次执行时以实际输出为准。）

## 注意

- engine 只绑 `127.0.0.1:7077`，不对外暴露。
- `mem_limit` 是为保护主机内存：postgres 384m、engine 640m。
- 数据在 docker volume `hatchet-pgdata`，删除容器不会丢数据。
