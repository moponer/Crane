# Goose 引擎补丁 0005 — developer 扩展新增 grep 工具

- 目标文件：
  - 新增 `crates/goose/src/agents/platform_extensions/developer/grep.rs`
  - `crates/goose/src/agents/platform_extensions/developer/mod.rs`
- 应用时间：2026-11-30
- 生效方式：编译期改动，必须重编 `goose.exe`。
- 依赖：`ignore`、`regex`（`crates/goose/Cargo.toml` 已声明，无需新增依赖）。

## 背景

goose v1.61.1 的 developer 扩展只有 `write` / `edit` / `shell` / `tree` / `read_image`，
没有 `grep` / `glob` / `read`。模型搜索只能走 shell + `findstr`/`Select-String`，
Windows 下还被 `cmd` 单行限制和 GBK 输出坑到。

## 工具语义

- 名称：`grep`（unprefixed，默认启用，read-only 注解）
- 参数：`pattern`、`path`、`glob`、`case_sensitive`、`fixed_strings`、`max_results`
- 行为：
  - 复用 `ignore::WalkBuilder`，尊重 `.gitignore` / `.ignore`、跳过隐藏与二进制；
  - 跳过 > 10 MB 的文件；
  - 输出 `相对路径:行号: 文本`，单行超过 500 字符截断；
  - 默认 200 行、上限 1000 行，超出给截断提示；
  - `fixed_strings` 时对 pattern 做 `regex::escape`。

## 注册 diff（mod.rs）

```rust
mod edit;
mod grep;
pub mod image;

use grep::{GrepParams, GrepTool};

pub struct DeveloperClient {
    // ...
    grep_tool: Arc<GrepTool>,
}

// new()
grep_tool: Arc::new(GrepTool::new()),

// get_tools()
Tool::new(
    "grep".to_string(),
    "Search file contents with a regular expression. Walks the directory tree, \
     respects .gitignore/.ignore, skips binary and oversized files, and supports a \
     glob filter (e.g. \"*.rs\"). Returns `path:line: text` matches. Prefer this over \
     shell-based findstr/Select-String/rg for code search."
        .to_string(),
    Self::schema::<GrepParams>(),
)
.annotate(ToolAnnotations::from_raw(
    Some("Grep".to_string()),
    Some(true),   // read_only
    Some(false),  // destructive
    Some(true),   // idempotent
    Some(false),  // open_world
)),

// call_tool()
"grep" => match Self::parse_args::<GrepParams>(arguments) {
    Ok(params) => Ok(self.grep_tool.grep_with_cwd(params, working_dir)),
    Err(error) => Ok(CallToolResult::error(vec![visible_text(format!(
        "Error: {error}"
    ))])),
},
```

同时把 `developer_instructions()` 里 “prefer findstr/Select-String（Windows）/ rg（Unix）”
改成 “use the grep tool”，并把 `developer_tools_are_flat` 期望值加上 `"grep"`。

## 新增文件原文

```rust
use std::fs;
use std::path::{Path, PathBuf};

use ignore::overrides::OverrideBuilder;
use ignore::WalkBuilder;
use rmcp::model::{CallToolResult, ContentBlock};
use schemars::JsonSchema;
use serde::Deserialize;

/// Files larger than this are skipped: they are almost never source files and
/// reading them would blow up memory/time.
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
/// Bytes inspected when deciding whether a file is binary.
const BINARY_SNIFF_BYTES: usize = 8 * 1024;
/// Hard cap for requested results.
const MAX_RESULTS_CAP: usize = 1000;
/// Long lines are truncated so one minified file cannot flood the output.
const MAX_LINE_CHARS: usize = 500;

#[derive(Debug, Deserialize, JsonSchema)]
pub struct GrepParams {
    /// Regular expression to search for (literal text when `fixed_strings` is true).
    pub pattern: String,
    /// File or directory to search. Relative paths resolve against the working dir.
    #[serde(default)]
    pub path: Option<String>,
    /// Optional glob filter, e.g. `*.rs` or `**/*.{ts,tsx}`.
    #[serde(default)]
    pub glob: Option<String>,
    /// Match case-sensitively. Defaults to false.
    #[serde(default)]
    pub case_sensitive: Option<bool>,
    /// Treat `pattern` as literal text instead of a regular expression.
    #[serde(default)]
    pub fixed_strings: Option<bool>,
    /// Maximum number of matching lines to return (default 200, max 1000).
    #[serde(default)]
    pub max_results: Option<usize>,
}

pub struct GrepTool;

impl GrepTool {
    pub fn new() -> Self {
        Self
    }

    pub fn grep_with_cwd(&self, params: GrepParams, working_dir: Option<&Path>) -> CallToolResult {
        let requested_root = params.path.clone().unwrap_or_else(|| ".".to_string());
        let requested_path = PathBuf::from(&requested_root);
        let root = if requested_path.is_absolute() {
            requested_path
        } else {
            working_dir
                .map(Path::to_path_buf)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."))
                .join(requested_path)
        };

        if !root.exists() {
            return error_result(format!("Path does not exist: {}", root.display()));
        }

        let expression = if params.fixed_strings.unwrap_or(false) {
            regex::escape(&params.pattern)
        } else {
            params.pattern.clone()
        };
        let matcher = match regex::RegexBuilder::new(&expression)
            .case_insensitive(!params.case_sensitive.unwrap_or(false))
            .build()
        {
            Ok(matcher) => matcher,
            Err(error) => {
                return error_result(format!("Invalid pattern {:?}: {error}", params.pattern));
            }
        };

        let max_results = params
            .max_results
            .unwrap_or(200)
            .clamp(1, MAX_RESULTS_CAP);

        let mut walker = WalkBuilder::new(&root);
        walker.standard_filters(true);
        if let Some(glob) = params.glob.as_deref().filter(|value| !value.trim().is_empty()) {
            let mut overrides = OverrideBuilder::new(&root);
            if let Err(error) = overrides.add(glob) {
                return error_result(format!("Invalid glob {glob:?}: {error}"));
            }
            match overrides.build() {
                Ok(overrides) => {
                    walker.overrides(overrides);
                }
                Err(error) => {
                    return error_result(format!("Invalid glob {glob:?}: {error}"));
                }
            }
        }

        let display_root = if root.is_dir() {
            root.clone()
        } else {
            root.parent().map(Path::to_path_buf).unwrap_or_else(|| root.clone())
        };

        let mut lines: Vec<String> = Vec::new();
        let mut total_matches = 0usize;
        let mut scanned_files = 0usize;

        for entry in walker.build() {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let path = entry.path();
            if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
                continue;
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };
            if metadata.len() > MAX_FILE_BYTES {
                continue;
            }

            let bytes = match fs::read(path) {
                Ok(bytes) => bytes,
                Err(_) => continue,
            };
            if is_binary(&bytes) {
                continue;
            }
            scanned_files += 1;

            let relative = path
                .strip_prefix(&display_root)
                .unwrap_or(path)
                .display()
                .to_string();
            let content = String::from_utf8_lossy(&bytes);

            for (index, line) in content.lines().enumerate() {
                if !matcher.is_match(line) {
                    continue;
                }
                total_matches += 1;
                if lines.len() < max_results {
                    let trimmed = line.trim_end_matches('\r');
                    let snippet: String = if trimmed.chars().count() > MAX_LINE_CHARS {
                        let mut shortened: String = trimmed.chars().take(MAX_LINE_CHARS).collect();
                        shortened.push('…');
                        shortened
                    } else {
                        trimmed.to_string()
                    };
                    lines.push(format!("{relative}:{}: {snippet}", index + 1));
                }
            }
        }

        if lines.is_empty() {
            return CallToolResult::success(vec![ContentBlock::text(format!(
                "No matches for {:?} in {} ({} file(s) scanned).",
                params.pattern,
                root.display(),
                scanned_files
            ))]);
        }

        let mut output = lines.join("\n");
        if total_matches > lines.len() {
            output.push_str(&format!(
                "\n\n[truncated: showing {} of {total_matches} matching lines; narrow the pattern, pass glob, or raise max_results]",
                lines.len()
            ));
        }
        CallToolResult::success(vec![ContentBlock::text(output)])
    }
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes
        .iter()
        .take(BINARY_SNIFF_BYTES)
        .any(|byte| *byte == 0)
}

fn error_result(message: String) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message)])
}
```

> 单元测试（literal/glob/二进制/无匹配）已在源码树中实现，重放时一并保留：
> `cargo test -p goose developer::` 应全部通过。

## 重放步骤

1. 拉取 v1.61.1 源码，应用 0001–0004。
2. 新建 `developer/grep.rs`（上文原文），在 `mod.rs` 中注册（见 diff）。
3. `cargo check -p goose --no-default-features --features "rustls-tls,acp-http,scheduler,platform-apps,code-mode,tree-sitter,system-keyring,chat-recall,telemetry,otel,online-model-meta"`。
4. `cargo test -p goose developer::`。
5. 按 `goose.lock.json` 的 build_command 重编 release，替换 `crane-engine.exe`，更新 `sha256` / `size_bytes` / `patches`。
