# goose 补丁与源码

`engine/goose` 是 goose v1.61.1（上游 commit `66a0e6c`）的源码，已正式纳入本仓库，
并包含 Crane 的修改。日常改引擎直接改 `engine/goose`，然后运行：

```powershell
pnpm --dir apps/desktop run engine:build
pnpm --dir apps/desktop run engine:check
```

## 文件说明

- `full-v1.61.1.patch`：相对干净上游 v1.61.1 的完整 diff（不含本机 `.cargo` 覆盖），
  用于在其他机器上还原同一份源码，或在升级上游时作为重放基线。
- `0001-*.md` … `0008-*.md`：每个改动的原文、重放步骤和日期，保留用于审计。
- `engine.local.toml`（仓库根目录，gitignore）：本机工具链、MSVC 路径、镜像等覆盖；
  构建脚本检测到时会通过 `cargo --config` 传入，不会进入仓库。

## 升级上游

1. 拉取新的 goose 源码到 `engine/goose`（保留本仓库的 `patches/`）。
2. 以 `full-v1.61.1.patch` 为参考，把 Crane 的改动重放到新版本。
3. 更新 `goose.lock.json` 的 `version`、`source`、`build_command`、`verify`。
4. 运行 `engine:build -- --update-lock` 写入新产物的大小和 sha256。
5. 运行 `engine:check`，并提交源码、补丁和锁文件。
