# 0014 — 子目录 hints 去重与记忆预算修正

- 日期：2026-12-01
- 目标：`crates/goose/src/hints/load_hints.rs`、`crates/goose/src/agents/state_machine/ops_subdirectory_hints.rs`、`crates/goose/src/agents/prompt_manager.rs`
- 来源：`docs/notes/audit/2026-12-01-context-injection-audit.md`
  （实测：同一份 `apps/desktop/.goosehints` 被注入 9 遍，8,977 tokens，占系统提示词 62%）

## 改动

### 子目录 hints 按目录去重（load_hints.rs）

- `SubdirectoryHintTracker` 新增 `loaded_hint_dirs: HashSet<PathBuf>` 与
  `with_existing_hint_dirs(dirs)` 构造器。
- `load_new_hints` 从「每个被触碰目录一个块、块内含全部祖先 hint 文件」改为
  「沿祖先链（靠近 working_dir 在前）逐目录发射、每个目录的 hint 文件只发射一次」。
  块的 key 从 `subdir_hints:<被触碰目录>` 改为 `subdir_hints:<hint 文件所在目录>`。
- `load_hints_from_directory` 不再遍历祖先链，只读本目录自身的 hint 文件。
- ops 层（ops_subdirectory_hints.rs）把 session 已有的 `subdir_hints:*` extras key
  解析成目录集合传入 tracker，实现跨请求去重。

效果：N 个子目录共享同一份祖先 hint 时只注入一份；兄弟目录共享祖先 hint 不再
重复发射。会话中只有「出现全新 hint 目录」才会改写系统提示词（其余情况前缀缓存
保持稳定）。

注意：已存在的旧会话 extras 里可能存有旧 key（`subdir_hints:<被触碰目录>`），
首次升级后新增块（key 为 hint 目录）会与旧块短暂共存一次；新块 key 稳定，
不会继续累积。

### 记忆预算单位修正 + 截断丢弃 bug（prompt_manager.rs）

- `memory_block` 预算判断从 `output.len()`（字节）改为 `chars().count()`；
  `PROJECT_MEMORY_CHAR_BUDGET`（4000）语义恢复为字符，中文记忆容量从 ~1.3k 字
  恢复到 4k 字。
- 修复截断路径：预算超限时原实现直接丢弃当前分类已装下的全部条目
  （`section` 未写回 `output`），现在先把 `section` 落盘再追加
  `… more memories are available via memory_search` 标记。

### snapshot 刷新

- `crates/goose/src/agents/snapshots/goose__agents__prompt_manager__tests__{basic,one_extension,typical_setup}.snap`
  三个快照仍停留在上游英文 goose 提示词，与 Crane 中文品牌模板（补丁 0001/0002）
  漂移，属历史欠账；本次一并用 `INSTA_FORCE_UPDATE=1` 更新为当前输出。

## 重放

源码已随仓库跟踪，保留上述文件的改动即可。

## 验证

```powershell
cd engine/goose
$env:GOOSE_DISABLE_KEYRING = "1"
cargo test -p goose --lib hints::          # 45 passed（含 4 个新增去重用例）
cargo test -p goose --lib prompt_manager   # 18 passed（含 CJK 预算用例）
# 引擎构建门禁
pnpm --dir apps/desktop run engine:build
```

## 实测收益（本仓库 working dir）

| 指标 | 修改前 | 修改后 |
|---|---|---|
| 子目录 hints 块数 | 9 | 1 |
| 子目录 hints tokens | 8,977 | ~2,729 |
| 系统提示词总 tokens | 14,481 | ~8,200（估算） |
