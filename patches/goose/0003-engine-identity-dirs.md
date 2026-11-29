# Goose 引擎补丁 0003 — 引擎身份：可执行名 / 版本号 / 配置目录

- 目标文件：
  - `crates/goose-cli/src/cli.rs`（clap 程序名）
  - `crates/goose/src/acp/server.rs`（ACP `agentInfo`）
  - `crates/goose/src/config/paths.rs`（config/data/state 目录 + 旧目录迁移）
- 应用时间：2026-11-29
- 生效方式：三处都是编译期改动，**必须重编 `goose.exe`**（命令见 `next/goose.lock.json`）。

## 改了什么

### 1. 发布产物名：`crane-engine.exe`

cargo 的 `--bin goose` 不变（crate 名是上游事实名），编译后把
`third_party/goose/target/release/goose.exe` 复制成
`vendor/goose/1.61.1/goose-package/crane-engine.exe`，桌面端按这个名字查找
（`src/gooseServe.ts`：先找 `crane-engine`，开发期回退 `goose`）。

### 2. `--version` / `--help` 显示 crane

```rust
#[command(name = "crane", author, version, display_name = "crane", ...)]
```

输出：`crane 1.61.1`。

### 3. ACP `agentInfo`

`crates/goose/src/acp/server.rs`：
`Implementation::new("crane", env!("CARGO_PKG_VERSION"))`
——桌面端与任何 ACP 客户端握手时看到 `agentInfo.name = "crane"`。

### 4. 配置/数据/状态目录

`crates/goose/src/config/paths.rs` 从 etcetera 的 `Block/goose` 改为 `Crane/crane`：

| 平台 | 旧 | 新 |
|---|---|---|
| Windows | `%APPDATA%\Block\goose\{config,data,state}` | `%APPDATA%\Crane\crane\{config,data,state}` |
| macOS | `~/Library/Application Support/goose` | `~/Library/Application Support/crane` |
| Linux | `~/.config/goose`、`~/.local/share/goose` | `~/.config/crane`、`~/.local/share/crane` |

**首次启动自动迁移**（`Once`，每个进程一次）：新目录不存在且旧目录存在时，
对 config / data / state 分别 `fs::rename`；失败只记 warn，不阻断启动。
`GOOSE_PATH_ROOT` 显式指定时不做迁移。

保留不动的内部事实名：crate 名、`GOOSE_*` 环境变量、`goose.lock.json`、
上游源码树路径 —— 以最小 diff 保持与上游可合并。

## 重新应用（源码重新拉取后）

1. 应用 `0001-brand-prompts-zh.md`、`0002-chat-formatting-discipline.md`。
2. 按本文件改三处 Rust 源码。
3. 构建后复制为 `crane-engine.exe`，更新 `goose.lock.json` 的 `sha256` / `size_bytes`。
