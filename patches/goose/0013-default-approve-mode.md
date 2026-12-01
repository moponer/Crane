# 0013 — 新会话默认人工确认

- 日期：2026-12-01
- 目标：`crates/goose/src/acp/server/new_session.rs`、`crates/goose/src/acp/server/live_voice.rs`、前端设置页
- 来源：Crane TODO「沙箱策略决策」方案 B

## 改动

- 新建 ACP 会话时，`GOOSE_MODE` 未配置则默认 `approve`（Ask every time）。
  - 之前回落到 `GooseMode::default()`（`auto`）。
  - 定时任务（`SessionType::Scheduled`）仍显式使用 `auto`，不受影响。
  - 已保存的旧会话继续使用自己的 `goose_mode`。
- Live Voice 在没有指定会话时同样回落到 `approve`。
- 设置 → Chat → 权限模式顶部增加提示：Crane 以当前用户权限运行工具，没有 OS 级沙箱，批准前请检查命令。
- 设置页在 `GOOSE_MODE` 未配置时显示 `approve` 为当前项，与引擎一致。

## 未做

- 方案 A（Windows AppContainer / Job Object）仍未实现；要让 `hx-module` 的
  `fs/net/exec` 能力真正生效，仍需 OS 级隔离。

## 验证

```powershell
cd engine/goose
cargo fmt --all
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test --config ..\..\engine.local.toml -p goose --lib acp::server
cargo clippy --config ..\..\engine.local.toml -p goose-cli --all-targets --no-default-features --features "<goose.lock.json 的 features>" -- -D warnings

cd ..\..
node scripts/build-engine.js --update-lock
pnpm --dir apps/desktop run lint:check
pnpm --dir apps/desktop run typecheck
```
