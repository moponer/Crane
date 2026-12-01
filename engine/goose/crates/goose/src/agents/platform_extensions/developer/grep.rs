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

        let max_results = params.max_results.unwrap_or(200).clamp(1, MAX_RESULTS_CAP);

        let mut walker = WalkBuilder::new(&root);
        walker.standard_filters(true);
        if let Some(glob) = params
            .glob
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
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
            root.parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| root.clone())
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
            if !entry
                .file_type()
                .map(|kind| kind.is_file())
                .unwrap_or(false)
            {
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
                if lines.len() >= max_results && total_matches > max_results {
                    // Keep counting so the summary can report the overflow, but avoid
                    // formatting more lines.
                    continue;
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
    bytes.iter().take(BINARY_SNIFF_BYTES).any(|byte| *byte == 0)
}

fn error_result(message: String) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message)])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text_of(result: &CallToolResult) -> String {
        match &result.content[0] {
            ContentBlock::Text(text) => text.text.clone(),
            _ => panic!("expected text content"),
        }
    }

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("alpha.rs"),
            "fn main() {\n    let needle = 1;\n}\n",
        )
        .unwrap();
        fs::write(dir.path().join("beta.ts"), "const needle = 2;\n").unwrap();
        fs::write(dir.path().join("notes.txt"), "nothing here\n").unwrap();
        fs::write(dir.path().join("binary.bin"), b"ne\x00dle").unwrap();
        dir
    }

    fn search(params: GrepParams, dir: &tempfile::TempDir) -> String {
        let result = GrepTool::new().grep_with_cwd(params, Some(dir.path()));
        text_of(&result)
    }

    #[test]
    fn finds_literal_matches_with_line_numbers() {
        let dir = fixture();
        let output = search(
            GrepParams {
                pattern: "needle".to_string(),
                path: None,
                glob: None,
                case_sensitive: None,
                fixed_strings: Some(true),
                max_results: None,
            },
            &dir,
        );
        assert!(output.contains("alpha.rs:2:"), "{output}");
        assert!(output.contains("beta.ts:1:"), "{output}");
    }

    #[test]
    fn applies_glob_filter() {
        let dir = fixture();
        let output = search(
            GrepParams {
                pattern: "needle".to_string(),
                path: None,
                glob: Some("*.ts".to_string()),
                case_sensitive: None,
                fixed_strings: Some(true),
                max_results: None,
            },
            &dir,
        );
        assert!(output.contains("beta.ts"), "{output}");
        assert!(!output.contains("alpha.rs"), "{output}");
    }

    #[test]
    fn skips_binary_files() {
        let dir = fixture();
        let output = search(
            GrepParams {
                pattern: "needle".to_string(),
                path: None,
                glob: None,
                case_sensitive: None,
                fixed_strings: Some(true),
                max_results: None,
            },
            &dir,
        );
        assert!(!output.contains("binary.bin"), "{output}");
    }

    #[test]
    fn reports_no_matches() {
        let dir = fixture();
        let output = search(
            GrepParams {
                pattern: "absent-token".to_string(),
                path: None,
                glob: None,
                case_sensitive: None,
                fixed_strings: None,
                max_results: None,
            },
            &dir,
        );
        assert!(output.contains("No matches"), "{output}");
    }
}
