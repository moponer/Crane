//! Fetch MCP server: retrieve a URL and convert HTML to a compact, LLM-friendly form.
//!
//! Spawns the system `curl` binary (no new Rust HTTP dependency). Read-only network GET.
//! SSRF guardrails: only http/https, optional host allowlist via env `CRANE_FETCH_ALLOW_HOSTS`
//! (comma-separated suffixes); private/loopback hosts are blocked by default unless
//! explicitly allowed via `CRANE_FETCH_ALLOW_PRIVATE=1`.

use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{CallToolResult, ContentBlock, ErrorCode, ErrorData, Implementation, ServerCapabilities, ServerConfig, TextContent},
    schemars::JsonSchema,
    tool, tool_handler, tool_router, ServerHandler,
};
use serde::Deserialize;
use tokio::process::Command;

const MAX_OUTPUT_BYTES: usize = 512 * 1024;
const DEFAULT_MAX_CHARS: u32 = 60_000;

fn err(message: impl Into<String>) -> ErrorData {
    ErrorData::new(ErrorCode::INTERNAL_ERROR, message.into(), None)
}

fn text_result(body: String) -> CallToolResult {
    CallToolResult::success(vec![ContentBlock::Text(TextContent::new(body))])
}

fn allowed_hosts() -> Vec<String> {
    std::env::var("CRANE_FETCH_ALLOW_HOSTS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

fn is_private_host(host: &str) -> bool {
    let h = host.to_lowercase();
    if h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal") {
        return true;
    }
    let ip = h.parse::<std::net::IpAddr>().ok();
    match ip {
        Some(std::net::IpAddr::V4(v4)) => {
            v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
        }
        Some(std::net::IpAddr::V6(v6)) => v6.is_loopback() || v6.is_unspecified(),
        None => false,
    }
}

fn validate_url(url: &str) -> Result<(String, String), ErrorData> {
    let lower = url.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(err("only http:// and https:// URLs are supported"));
    }
    let after = &url[lower.find("://").unwrap() + 3..];
    let hostport = after.split('/').next().unwrap_or("");
    let host = hostport
        .rsplit('@')
        .next()
        .unwrap_or(hostport)
        .split(':')
        .next()
        .unwrap_or("")
        .trim_matches(['[', ']'])
        .to_string();
    if host.is_empty() {
        return Err(err("URL has no host"));
    }
    let allow_private = std::env::var("CRANE_FETCH_ALLOW_PRIVATE")
        .map(|v| v == "1")
        .unwrap_or(false);
    if is_private_host(&host) && !allow_private {
        return Err(err(format!(
            "private/loopback host '{host}' is blocked by default; set CRANE_FETCH_ALLOW_PRIVATE=1 to allow"
        )));
    }
    let allow = allowed_hosts();
    if !allow.is_empty() {
        let ok = allow.iter().any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")));
        if !ok {
            return Err(err(format!(
                "host '{host}' is not in CRANE_FETCH_ALLOW_HOSTS allowlist"
            )));
        }
    }
    Ok((url.to_string(), host))
}

fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut skip = false;
    let mut chars = html.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '<' {
            skip = true;
            continue;
        }
        if c == '>' {
            skip = false;
            out.push('\n');
            continue;
        }
        if skip {
            continue;
        }
        out.push(c);
    }
    let mut lines: Vec<String> = out
        .lines()
        .map(|l| {
            l.replace("&nbsp;", " ")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .trim()
                .to_string()
        })
        .filter(|l| !l.is_empty())
        .collect();
    lines.dedup();
    lines.join("\n")
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct FetchParams {
    /// Absolute http:// or https:// URL to fetch.
    pub url: String,
    /// Strip HTML tags and normalize whitespace (default true).
    pub to_markdown: Option<bool>,
    /// Maximum characters of the returned body (default 60000).
    pub max_chars: Option<u32>,
}

pub struct FetchToolsServer {
    tool_router: ToolRouter<Self>,
}

impl Clone for FetchToolsServer {
    fn clone(&self) -> Self {
        Self { tool_router: Self::tool_router() }
    }
}

#[tool_router(router = tool_router)]
impl FetchToolsServer {
    pub fn new() -> Self {
        Self { tool_router: Self::tool_router() }
    }

    #[tool(
        name = "fetch_url",
        description = "Fetch a URL over HTTP(S) and return its body as text (HTML stripped to readable text by default). Read-only GET with SSRF guardrails."
    )]
    pub async fn fetch_url(&self, params: Parameters<FetchParams>) -> Result<CallToolResult, ErrorData> {
        let p = params.0;
        let (url, host) = validate_url(&p.url)?;
        let max_chars = p.max_chars.unwrap_or(DEFAULT_MAX_CHARS).min(200_000).max(1) as usize;

        let mut cmd = Command::new("curl");
        cmd.arg("-sSL")
            .arg("--max-time")
            .arg("30")
            .arg("-A")
            .arg("Crane-Fetch/1.0")
            .arg("-H")
            .arg("Accept: text/html,text/plain,*/*")
            .arg(&url);

        let output = cmd.output().await.map_err(|e| err(format!("failed to run curl: {e}")))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
            return Err(err(format!("curl failed (exit {:?}) for {host}: {}", output.status.code(), stderr.trim())));
        }
        let mut body = String::from_utf8_lossy(&output.stdout).into_owned();
        let to_md = p.to_markdown.unwrap_or(true);
        if to_md {
            body = html_to_text(&body);
        }
        if body.len() > MAX_OUTPUT_BYTES {
            body.truncate(MAX_OUTPUT_BYTES);
            body.push_str("\n…[output truncated]");
        }
        if body.chars().count() > max_chars {
            body = body.chars().take(max_chars).collect();
            body.push_str("\n…[truncated by max_chars]");
        }
        if body.trim().is_empty() {
            body = "(empty response)".to_string();
        }
        Ok(text_result(format!("URL: {url}\n\n{body}")))
    }
}

impl Default for FetchToolsServer {
    fn default() -> Self { Self::new() }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for FetchToolsServer {
    fn get_info(&self) -> ServerConfig {
        rmcp::model::InitializeResult::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("crane-fetch-tools", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Read-only web fetch tool. Only http/https; private/loopback hosts blocked by default. \
                 Use fetch_url to retrieve and optionally strip a web page to readable text."
                    .to_string(),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_http_urls() {
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("ftp://example.com/x").is_err());
    }

    #[test]
    fn blocks_private_hosts_by_default() {
        assert!(validate_url("http://127.0.0.1:8080/x").is_err());
        assert!(validate_url("http://localhost/x").is_err());
    }

    #[test]
    fn accepts_public_http_url() {
        assert!(validate_url("https://example.com/a").is_ok());
    }

    #[test]
    fn html_to_text_strips_tags_and_entities() {
        let out = html_to_text("<html><body><p>Hello &amp; world</p><p>Second</p></body></html>");
        assert!(out.contains("Hello & world"));
        assert!(out.contains("Second"));
        assert!(!out.contains("<p>"));
    }
}
