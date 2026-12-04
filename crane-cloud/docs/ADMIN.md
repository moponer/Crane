# Crane Cloud 管理入口

## 地址

- Crane Cloud 管理：`https://hermix.cssso.com/admin/`
- Magpie Provider / 订阅管理：`https://hermix.cssso.com/magpie/`

两处共用 Crane 管理页自带的登录组件和安全会话 Cookie。Magpie 的 Web Key 仅用于服务器内部换票，浏览器不需要知道或输入第二份凭据。Magpie 管理界面直接嵌入 Crane 后台，不需要跳转。

凭据保存在本地，不在仓库里。路径由 `CRANE_ADMIN_CREDENTIALS` 环境变量指定，
文件内容为 `{ "username": "...", "password": "..." }`。
该文件只在本地保存，不提交、不转发。

`scripts/verify-admin-browser.mjs` 用同一份文件验证后台登录与 Magpie 内嵌：

```bash
CRANE_ADMIN_CREDENTIALS=/path/to/crane-admin.credentials.json \
  node scripts/verify-admin-browser.mjs
```

## Crane 管理功能

- 固定侧边栏的概览、设备、账号、模型、用量与 Magpie 工作区；
- 用户列表；
- 设备在线状态、搜索与撤销；
- 模型新增、编辑、启停、删除和 Magpie 模型选择；
- 按账号/模型筛选调用用量；
- 模型调用量与 Magpie 配置状态；
- Magpie Provider 概览及完整内嵌工作区。

管理 API 位于 `/v1/admin/*`，使用同一签名会话 Cookie；直接访问未登录 API 返回 401。

## Magpie 管理功能

在 Magpie 页面中管理：

- Provider 登录、退出和启停；
- 订阅账号池与切换；
- Provider 模型刷新；
- routing groups；
- gateway key 与配额。

Magpie 仍是独立服务，Crane 管理页不复制它的密钥和订阅数据库。
