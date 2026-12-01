# 0012 — 工具权限可清除与损坏配置容错

- 日期：2026-12-01
- 目标：`crates/goose-acp-types/src/custom_requests.rs`、`crates/goose/src/acp/server/tools.rs`、`crates/goose/src/config/permission.rs`
- 来源：Crane TODO「无法清除工具权限覆盖」与审计缺口「损坏的 permission.yaml 会让引擎 panic」

## 改动

### 清除权限覆盖

- `ToolPermissionLevel` 新增 `default`（序列化为 `"default"`）。
- `SetToolPermissionsRequest` 收到 `default` 时调用 `PermissionManager::clear_user_permission`，
  从 `user` 分类的 `always_allow` / `ask_before` / `never_allow` 三张表里删除该工具，
  回落到当前模式的默认权限。
- 前端权限弹窗把「Default (follows mode)」变成可选值，而不再只是无覆盖时的占位文案。

### 损坏配置容错

- `PermissionManager::load_permission_map` 不再因 YAML 解析失败 `panic!`：
  - 解析失败：把原文件改名为 `permission.yaml.corrupt`，按空权限启动。
- 保留现场便于人工恢复，同时避免引擎因一个坏文件无法启动。
- 读取失败仍是硬错误（与上游一致），避免把权限/IO 问题误判成“配置损坏”后覆盖原文件。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test --config ..\..\engine.local.toml -p goose --lib config::permission
cargo run --config ..\..\engine.local.toml -p goose --bin generate-acp-schema

cd ..\..
pnpm --dir apps/goose-acp-client run generate
pnpm --dir apps/goose-acp-client run build:ts
pnpm --dir apps/desktop run typecheck
```
