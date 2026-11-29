# Goose 引擎补丁 0001 — 品牌与中文系统提示

- 目标文件（`third_party/goose/crates/goose/src/prompts/`）：`system.md`、`session_name.md`、
  `tiny_model_system.md`、`subagent_system.md`
- 应用时间：2026-11-28（品牌 Crane 定名后于 2026-11-29 统一改名）
- 生效方式：四个模板经 `include_str!` 编译进 `goose.exe`，**改完必须重编引擎**
  （构建命令见 `next/goose.lock.json` 的 `engine.build_command`）。

## 改了什么

1. **身份**：引擎自报 `Crane`，不再自称 goose。
   `system.md` 首句：`你是 Crane，一个通用型 AI 助手（agent），由 Crane 项目维护，
   基于开源引擎 goose（Apache-2.0）构建。`
2. **语言**：四个模板都加中文要求——始终用简体中文交流；回复、解释、生成的会话标题
   都用简体中文；仅当用户明确使用其他语言提问才切换；代码、命令、专有名词、路径保持原样。
3. **会话标题**：`session_name.md` 要求输出中文标题（实测新会话标题为中文）。
4. **子代理**：`subagent_system.md` 首句改为「你是 Crane AI 框架中的专项子代理」，
   保留上游的 subagent 行为约束。

## 归因

引擎是上游的引擎（`goose.exe` 文件名、`GOOSE_BINARY`、`goose.lock.json` 都不改）；
品牌归我们，上游 Apache-2.0 归因见仓库根 `NOTICE`。

## 重新应用（源码重新拉取后）

源码树不含本目录（`third_party/` 在 .gitignore 内），重新拉取 goose v1.61.1 后：

1. 用本文件「改了什么」节的内容改四个模板（品牌名统一写 `Crane`，中文不加译名）。
2. 再应用 `0002-chat-formatting-discipline.md`（排版纪律）。
3. 按 `engine.build_command` 重编，更新 `goose.lock.json` 的 `sha256` / `size_bytes`。
