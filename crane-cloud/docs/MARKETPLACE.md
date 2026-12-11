# 扩展市场（云端）

市场的唯一事实源是 crane-cloud 数据库（迁移 `008_marketplace.sql`）。GitHub 上的
`marketplace/` 静态索引已停用，仅作官方种子导入源。

## 生命周期

```text
账号投稿 POST /api/v1/marketplace/submissions   → version=pending
管理员发布 POST /v1/admin/marketplace/versions/:id/:version/review (publish)
              → version=published，进入公开索引，revision +1
管理员拒绝 (reject)   → version=rejected（带 reject_reason）
管理员下架 POST /v1/admin/marketplace/:id/takedown
              → version=taken_down：索引隐藏、资产 404、revoked 列表下发
管理员恢复 POST /v1/admin/marketplace/:id/restore → 重新 published
```

每次公开可见变更都会向 `marketplace_revisions` 插入一行；桌面端用最大 revision
做增量同步与 ETag。

## API

公开（限流 + Cache-Control）：

| 接口 | 说明 |
|---|---|
| `GET /api/v1/marketplace/index` | 公开索引（仅 published），`version` = revision，强 ETag |
| `GET /api/v1/marketplace/extensions/:id/:version` | 单条详情（manifest） |
| `GET /api/v1/marketplace/assets/:id/:version/:path` | 资产正文，非 published 一律 404，ETag = sha256 |
| `GET /api/v1/marketplace/state?since=` | revision + revoked 下架清单（廉价轮询） |

账号（Better Auth Bearer）：

| 接口 | 说明 |
|---|---|
| `POST /api/v1/marketplace/submissions` | 投稿（JSON body，资产 base64 + sha256），每账号 10 次/小时 |
| `GET /api/v1/marketplace/my-submissions` | 本人投稿与审核状态 |

投稿约束：单文件 ≤512 KiB、总量 ≤2 MiB、≤200 个文件；内容必须是合法 UTF-8 文本；
`ui.resources[].path` 必须同时出现在 `files`；sha256 不匹配拒绝（`MARKETPLACE_SHA256_MISMATCH`）。

管理（管理员会话或 `X-Crane-Admin-Key`）：`GET /v1/admin/marketplace`、
`POST .../review`、`POST .../takedown`、`POST .../restore`；全部动作写入
`admin_audit`（`marketplace.publish / reject / takedown / restore`）。

## 桌面端约定

- 设置：`marketplace.baseUrl`（或环境变量 `CRANE_MARKETPLACE_BASE_URL`），空时回退
  `remoteHost.baseUrl`；只允许 HTTPS。
- 同步：主进程启动 + 每 30 分钟拉索引与 state，缓存 last-good 到
  `<扩展根目录>/marketplace-cache/index.json`；revision 变化广播 `marketplace:updated`。
- 下架对账：渲染层用 `matchRevoked`（`marketplaceSync.ts`）把 revoked 与本机已装
  版本求交集，命中即 `setExtensionEnabled(key, false)`；手工安装反解不出版本的按
  已下架处理。
- 安装校验：`install.files[].sha256` 下载后写盘前校验，失败清理半成品目录。
- 投稿：`marketplace:submit` IPC 在主进程收集目录文件并附加账号 Bearer
  （`remoteHostRuntime.accountCloudToken()`），token 不下发渲染层。

## 导入官方种子

```powershell
# 先执行 db:migrate
pnpm --filter @crane/cloud-api marketplace:import
```

脚本读取仓库 `marketplace/` 的静态条目，把 `install.files[].url` 指向的源码拉回
云端、计算 sha256 后以 published 状态入库；幂等，已存在的 (id, version) 跳过。

## 未完成 / 后续

- 市场后台页暂无下载计数与评分。
- 资产为文本存储（TEXT 列）；二进制资产（图标等）需切换 BYTEA 或对象存储。
- 通过 Remote WebSocket 推送 revision 失效通知（当前为轮询）。
