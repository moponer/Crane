//! AtomCode CLI provider.
//!
//! Drives the local `atomcode` CLI in headless mode (`-p ... --output-format jsonl`),
//! streaming its `message.delta` events as assistant text. AtomCode manages its own
//! context/tools internally (like claude-code / gemini-cli), so goose sees a
//! self-contained coding agent. Only the latest user message plus system prompt are
//! forwarded; the CLI owns conversation state.

use anyhow::Result;
use async_stream::try_stream;
use async_trait::async_trait;
use futures::future::BoxFuture;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use super::base::{MessageStream, Provider, ProviderDef, ProviderMetadata};
use super::utils::filter_extensions_from_system_prompt;
use crate::config::search_path::SearchPaths;
use crate::conversation::message::{Message, MessageContent};
use crate::providers::base::ConfigKey;
use crate::subprocess::configure_subprocess;
use oi_kit_providers::errors::ProviderError;
use oi_kit_providers::model::ModelConfig;
use rmcp::model::Role;
use rmcp::model::Tool;
use serde_json::Value;

const ATOMCODE_PROVIDER_NAME: &str = "atomcode";
pub const ATOMCODE_DEFAULT_MODEL: &str = "default";
pub const ATOMCODE_DOC_URL: &str = "https://atomcode.cn/";

pub struct AtomCodeProvider {
    command: PathBuf,
    name: String,
}

impl AtomCodeProvider {
    fn resolve_command() -> Result<PathBuf> {
        if let Ok(path) = SearchPaths::builder().with_npm().resolve("atomcode") {
            return Ok(path);
        }
        #[cfg(windows)]
        {
            if let Some(local) = dirs::data_local_dir() {
                let p = local.join("AtomCode").join("atomcode.exe");
                if p.is_file() {
                    return Ok(p);
                }
            }
        }
        Err(anyhow::anyhow!(
            "could not resolve atomcode CLI: install AtomCode and ensure `atomcode` is on PATH"
        ))
    }

    fn build_prompt(system: &str, messages: &[Message]) -> String {
        let user_text = messages
            .iter()
            .rev()
            .find(|m| m.role == Role::User)
            .map(|m| m.as_concat_text())
            .unwrap_or_default();
        let filtered = filter_extensions_from_system_prompt(system);
        if filtered.is_empty() {
            user_text
        } else {
            format!("{filtered}\n\n{user_text}")
        }
    }

    fn spawn(&self, system: &str, messages: &[Message], model: &str) -> Result<Command, ProviderError> {
        let prompt = Self::build_prompt(system, messages);
        let mut cmd = Command::new(&self.command);
        configure_subprocess(&mut cmd);
        if let Ok(path) = SearchPaths::builder().with_npm().path() {
            cmd.env("PATH", path);
        }
        cmd.arg("-p")
            .arg(&prompt)
            .arg("--output-format")
            .arg("jsonl")
            .arg("--ephemeral")
            .arg("--no-telemetry");
        if model != ATOMCODE_DEFAULT_MODEL {
            cmd.arg("--model").arg(model);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        Ok(cmd)
    }
}

impl oi_kit_providers::base::ProviderDescriptor for AtomCodeProvider {
    fn metadata() -> ProviderMetadata {
        ProviderMetadata::new(
            ATOMCODE_PROVIDER_NAME,
            "AtomCode",
            "Use the local AtomCode CLI as a self-contained coding agent (headless JSONL).",
            ATOMCODE_DEFAULT_MODEL,
            vec![],
            ATOMCODE_DOC_URL,
            vec![ConfigKey::new("ATOMCODE_COMMAND", true, false, Some("atomcode"), true)],
        )
        .with_setup_steps(vec![
            "Install AtomCode (terminal AI coding agent)",
            "Run `atomcode login` (AtomGit OAuth) to authenticate",
        ])
    }
}

impl ProviderDef for AtomCodeProvider {
    type Provider = Self;
    const SESSION_BOUND: bool = false;
    const RUNS_OWN_TOOL_LOOP: bool = true;

    fn from_env(
        _extensions: Vec<crate::config::ExtensionConfig>,
        _tls_config: Option<crate::providers::api_client::TlsConfig>,
    ) -> BoxFuture<'static, Result<Self::Provider>> {
        Box::pin(async move {
            let command = Self::resolve_command()?;
            Ok(Self { command, name: ATOMCODE_PROVIDER_NAME.to_string() })
        })
    }
}

#[async_trait]
impl Provider for AtomCodeProvider {
    fn get_name(&self) -> &str {
        &self.name
    }

    fn manages_own_context(&self) -> bool {
        true
    }

    async fn stream(
        &self,
        model_config: &ModelConfig,
        system: &str,
        messages: &[Message],
        _tools: &[Tool],
    ) -> Result<MessageStream, ProviderError> {
        let mut cmd = self.spawn(system, messages, &model_config.model_name)?;
        let mut child = cmd.spawn().map_err(|e| {
            ProviderError::RequestFailed(format!(
                "Failed to spawn AtomCode CLI '{}': {e}",
                self.command.display()
            ))
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            ProviderError::RequestFailed("Failed to capture AtomCode stdout".to_string())
        })?;
        let stderr = child.stderr.take();
        let stderr_drain = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(mut s) = stderr {
                use tokio::io::AsyncReadExt;
                let _ = s.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut reader = BufReader::new(stdout);
        let timestamp = chrono::Utc::now().timestamp();
        let message_id = uuid::Uuid::new_v4().to_string();
        let mut exit_success = true;

        let s = try_stream! {
            let mut bytes = Vec::new();
            loop {
                bytes.clear();
                match reader.read_until(b'\n', &mut bytes).await {
                    Ok(0) => break,
                    Ok(_) => {
                        // AtomCode prints a console-codepage banner to stdout on Windows;
                        // decode lossily so non-UTF-8 bytes never fail the stream.
                        let line = String::from_utf8_lossy(&bytes);
                        let trimmed = line.trim();
                        if trimmed.is_empty() || !trimmed.starts_with('{') {
                            continue;
                        }
                        let parsed: Value = match serde_json::from_str(trimmed) {
                            Ok(v) => v,
                            Err(_) => continue,
                        };
                        match parsed.get("type").and_then(|t| t.as_str()) {
                            Some("message.delta") => {
                                if let Some(text) = parsed.get("text").and_then(|t| t.as_str()) {
                                    if !text.is_empty() {
                                        let mut msg = Message::new(
                                            Role::Assistant,
                                            timestamp,
                                            vec![MessageContent::text(text)],
                                        );
                                        msg.id = Some(message_id.clone());
                                        yield (Some(msg), None);
                                    }
                                }
                            }
                            Some("turn.completed") => {
                                if parsed.get("exit_code").and_then(|c| c.as_i64()).unwrap_or(0) != 0 {
                                    exit_success = false;
                                }
                                break;
                            }
                            _ => {}
                        }
                    }
                    Err(e) => {
                        Err(ProviderError::RequestFailed(format!(
                            "Failed to read AtomCode output: {e}"
                        )))?;
                    }
                }
            }
            let _ = child.wait().await;
            let stderr_text = stderr_drain.await.unwrap_or_default();
            if !exit_success && !stderr_text.trim().is_empty() {
                tracing::warn!(stderr = %stderr_text.trim(), "AtomCode exited with an error");
            }
        };
        Ok(Box::pin(s))
    }
}
