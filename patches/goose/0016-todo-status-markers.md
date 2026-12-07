# 0016 — todo 工具输出状态标记

- 日期：2026-12-07
- 目标：`crates/goose/src/agents/platform_extensions/todo.rs`
- 原因：桌面端 `TodoPanel` 需要区分「进行中 / 已完成 / 等待 / 失败」；上游 todo
  说明明确要求「不需要勾选完成」，模型因此只写普通计划列表，面板无法得到状态。

## 改动

1. `TodoClient` 的 initialize instructions 改为要求维护状态清单：
   `- [ ]` 等待、`- [>]` 进行中（最多一个）、`- [x]` 已完成、`- [!]` 失败。
2. `todo_write` 工具描述同步为上述四种标记，并要求在步骤开始/完成/失败时整体重写。
3. MoIM 提示从「Planning notes（无需关闭）」改为「Task status（保持最新）」。

## 兼容性

- `todo_write` 仍只接收字符串 `content`，不改变 ACP/数据库结构。
- 旧内容没有标记时，桌面端仍按运行态推断首个未完成项为进行中。
- 新的状态标记是 UI 解析约定，不影响引擎其他逻辑。

## 验证

- `pnpm --dir apps/desktop run engine:build`
- 桌面端 `TodoPanel` 单测：`[x]`/`[~]`/`[ ]`/`[!]` 与 emoji 状态解析。
