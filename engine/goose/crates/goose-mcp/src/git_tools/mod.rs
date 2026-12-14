//! Read-only Git inspection MCP server.
//!
//! Spawns the system `git` binary (no libgit2 build dependency) and exposes safe,
//! read-only inspection tools. Write operations are intentionally not provided;
//! commit/push are left to the agent's shell tool under explicit approval.

use std::path::{Path, PathBuf};

use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{CallToolResult, ContentBlock, ErrorCode, ErrorData, Implementation, ServerCapabilities, ServerConfig, TextContent},
    schemars::JsonSchema,
    tool, tool_handler, tool_router, ServerHandler,
};
use serde::Deserialize;
use tokio::process::Command;

const MAX_OUTPUT_BYTES: usize = 256 * 1024;

fn err(message: impl Into<String>) -> ErrorData {
    ErrorData::new(ErrorCode::INTERNAL_ERROR, message.into(), None)
}

fn text_result(body: String) -> CallToolResult {
    CallToolResult::success(vec![ContentBlock::Text(TextContent::new(body))])
}

fn truncate(mut s: String) -> String {
    if s.len() > MAX_OUTPUT_BYTES {
        s.truncate(MAX_OUTPUT_BYTES);
        s.push_str("\n…[output truncated]");
    }
    s
}

/// Resolve and canonicalize the repo directory, ensuring it exists.
fn resolve_repo(repo: Option<&str>, default: &Path) -> Result<PathBuf, ErrorData> {
    let p = match repo {
        Some(r) if !r.trim().is_empty() => PathBuf::from(r),
        _ => default.to_path_buf(),
    };
    let canon = p
        .canonicalize()
        .map_err(|e| err(format!("invalid repo path '{}': {e}", p.display())))?;
    if !canon.is_dir() {
        return Err(err(format!("repo path is not a directory: {}", canon.display())));
    }
    Ok(canon)
}

/// Run `git <args>` in `repo` and return stdout (or a descriptive error).
async fn run_git(repo: &Path, args: &[String]) -> Result<String, ErrorData> {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .await
        .map_err(|e| err(format!("failed to run git: {e}")))?;

    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() {
        return Err(err(format!(
            "git {} failed (exit {:?}): {}",
            args.join(" "),
            output.status.code(),
            stderr.trim()
        )));
    }
    Ok(if stdout.trim().is_empty() { "(no output)".to_string() } else { stdout })
}

fn non_negative_default(v: Option<u32>, default: u32, cap: u32) -> u32 {
    v.unwrap_or(default).min(cap).max(1)
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RepoParam {
    /// Path to the git repository. Defaults to the server's working directory.
    pub repo: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct LogParams {
    pub repo: Option<String>,
    /// Maximum number of commits to show (default 20, max 200).
    pub max_count: Option<u32>,
    /// Optional revision/ref to start from (default HEAD).
    pub rev: Option<String>,
    /// Show a compact one-line-per-commit view.
    pub oneline: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DiffParams {
    pub repo: Option<String>,
    /// Diff against this git ref (e.g. "HEAD", "main", "HEAD~3"). Omit to diff the working tree.
    pub base: Option<String>,
    /// Only show staged changes (git diff --cached).
    pub staged: Option<bool>,
    /// Restrict diff to this path (relative to repo root).
    pub path: Option<String>,
    /// Include only file names and status.
    pub name_only: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ShowParams {
    pub repo: Option<String>,
    /// Git object/ref to show (e.g. "HEAD", a commit sha, "HEAD:path/to/file").
    pub object: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct BlameParams {
    pub repo: Option<String>,
    /// File to blame (relative to repo root).
    pub path: String,
    /// Optional revision to blame at.
    pub rev: Option<String>,
    /// Limit output to a line range, e.g. "10,20".
    pub line_range: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct GrepParams {
    pub repo: Option<String>,
    /// Pattern to search for (passed to `git grep`).
    pub pattern: String,
    /// Optional revision to search (omit to search the working tree).
    pub rev: Option<String>,
    /// Case-insensitive search.
    pub ignore_case: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct StatusParams {
    pub repo: Option<String>,
}

pub struct GitToolsServer {
    tool_router: ToolRouter<Self>,
    work_dir: PathBuf,
}

impl Clone for GitToolsServer {
    fn clone(&self) -> Self {
        Self {
            tool_router: Self::tool_router(),
            work_dir: self.work_dir.clone(),
        }
    }
}

#[tool_router(router = tool_router)]
impl GitToolsServer {
    pub fn new() -> Self {
        Self {
            tool_router: Self::tool_router(),
            work_dir: std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
        }
    }

    #[tool(
        name = "git_status",
        description = "Show the working tree status (branch, staged/unstaged/untracked changes)."
    )]
    pub async fn git_status(&self, params: Parameters<StatusParams>) -> Result<CallToolResult, ErrorData> {
        let repo = resolve_repo(params.0.repo.as_deref(), &self.work_dir)?;
        let out = run_git(&repo, &["status".to_string(), "--short".to_string(), "--branch".to_string()]).await?;
        Ok(text_result(truncate(out)))
    }

    #[tool(
        name = "git_log",
        description = "Show recent commit history (hash, author, date, subject). Read-only."
    )]
    pub async fn git_log(&self, params: Parameters<LogParams>) -> Result<CallToolResult, ErrorData> {
        let p = params.0;
        let repo = resolve_repo(p.repo.as_deref(), &self.work_dir)?;
        let n = non_negative_default(p.max_count, 20, 200);
        let mut args = vec![
            "log".to_string(),
            format!("-n{n}"),
            if p.oneline.unwrap_or(true) { "--oneline".to_string() } else { "--pretty=format:%h%x09%an%x09%ad%x09%s%x09%d".to_string() },
        ];
        if !p.oneline.unwrap_or(true) {
            args.push("--date=short".to_string());
        }
        if let Some(rev) = p.rev.as_deref().filter(|r| !r.trim().is_empty()) {
            args.push(rev.to_string());
            args.push("--".to_string());
        }
        let out = run_git(&repo, &args).await?;
        Ok(text_result(truncate(out)))
    }

    #[tool(
        name = "git_diff",
        description = "Show a diff: working tree by default, or `base...HEAD` when base is given, or staged changes. Read-only."
    )]
    pub async fn git_diff(&self, params: Parameters<DiffParams>) -> Result<CallToolResult, ErrorData> {
        let p = params.0;
        let repo = resolve_repo(p.repo.as_deref(), &self.work_dir)?;
        let mut args = vec!["diff".to_string()];
        if p.name_only.unwrap_or(false) {
            args.push("--name-status".to_string());
        }
        if p.staged.unwrap_or(false) {
            args.push("--cached".to_string());
        }
        if let Some(base) = p.base.as_deref().filter(|b| !b.trim().is_empty()) {
            args.push(format!("{base}...HEAD"));
        }
        if let Some(path) = p.path.as_deref().filter(|x| !x.trim().is_empty()) {
            args.push("--".to_string());
            args.push(path.to_string());
        }
        let out = run_git(&repo, &args).await?;
        Ok(text_result(truncate(out)))
    }

    #[tool(
        name = "git_show",
        description = "Show a git object: a commit (with stats/diff), or 'REV:path' for a file at a revision. Read-only."
    )]
    pub async fn git_show(&self, params: Parameters<ShowParams>) -> Result<CallToolResult, ErrorData> {
        let p = params.0;
        let repo = resolve_repo(p.repo.as_deref(), &self.work_dir)?;
        if p.object.trim().is_empty() {
            return Err(err("object must not be empty"));
        }
        let out = run_git(&repo, &["show".to_string(), "--stat".to_string(), "--patch".to_string(), p.object]).await?;
        Ok(text_result(truncate(out)))
    }

    #[tool(
        name = "git_blame",
        description = "Show `git blame` for a file, optionally limited to a line range like '10,20'. Read-only."
    )]
    pub async fn git_blame(&self, params: Parameters<BlameParams>) -> Result<CallToolResult, ErrorData> {
        let p = params.0;
        let repo = resolve_repo(p.repo.as_deref(), &self.work_dir)?;
        if p.path.trim().is_empty() {
            return Err(err("path must not be empty"));
        }
        let mut args = vec!["blame".to_string()];
        if let Some(r) = p.line_range.as_deref().filter(|x| !x.trim().is_empty()) {
            args.push("-L".to_string());
            args.push(r.to_string());
        }
        if let Some(rev) = p.rev.as_deref().filter(|r| !r.trim().is_empty()) {
            args.push(rev.to_string());
        }
        args.push("--".to_string());
        args.push(p.path);
        let out = run_git(&repo, &args).await?;
        Ok(text_result(truncate(out)))
    }

    #[tool(
        name = "git_grep",
        description = "Search tracked content with `git grep`. Read-only."
    )]
    pub async fn git_grep(&self, params: Parameters<GrepParams>) -> Result<CallToolResult, ErrorData> {
        let p = params.0;
        let repo = resolve_repo(p.repo.as_deref(), &self.work_dir)?;
        if p.pattern.trim().is_empty() {
            return Err(err("pattern must not be empty"));
        }
        let mut args = vec!["grep".to_string(), "-n".to_string(), "--heading".to_string()];
        if p.ignore_case.unwrap_or(false) {
            args.push("-i".to_string());
        }
        args.push("-e".to_string());
        args.push(p.pattern);
        if let Some(rev) = p.rev.as_deref().filter(|r| !r.trim().is_empty()) {
            args.push(rev.to_string());
        }
        let out = run_git(&repo, &args).await?;
        Ok(text_result(truncate(out)))
    }
}

impl Default for GitToolsServer {
    fn default() -> Self {
        Self::new()
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for GitToolsServer {
    fn get_info(&self) -> ServerConfig {
        rmcp::model::InitializeResult::new(
            ServerCapabilities::builder().enable_tools().build(),
        )
        .with_server_info(Implementation::new(
            "crane-git-tools",
            env!("CARGO_PKG_VERSION"),
        ))
        .with_instructions(
            "Read-only Git inspection tools: status, log, diff, show, blame, grep. \
             These never modify the repository. For commit/push, use the shell tool under explicit approval."
                .to_string(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn run_git_status_on_current_repo() {
        // Run inside the crate's own repo (a git checkout) so the test has data.
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let out = run_git(&repo, &["status".to_string(), "--short".to_string()]).await;
        assert!(out.is_ok(), "git status failed: {:?}", out.err());
    }

    #[tokio::test]
    async fn git_status_tool_returns_text() {
        let server = GitToolsServer::new();
        let result = server
            .git_status(Parameters(StatusParams {
                repo: Some(env!("CARGO_MANIFEST_DIR").to_string()),
            }))
            .await;
        assert!(result.is_ok(), "git_status tool failed: {:?}", result.err());
    }

    #[tokio::test]
    async fn rejects_missing_repo_path() {
        let server = GitToolsServer::new();
        let result = server
            .git_status(Parameters(StatusParams {
                repo: Some("Z:/definitely/not/here".to_string()),
            }))
            .await;
        assert!(result.is_err());
    }
}
