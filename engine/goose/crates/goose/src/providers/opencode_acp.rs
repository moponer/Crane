use anyhow::{anyhow, Result};
use futures::future::BoxFuture;
use std::collections::HashMap;
use std::path::PathBuf;

use crate::acp::{
    configured_model_for_provider, extension_configs_to_mcp_servers, AcpProvider,
    AcpProviderConfig, ACP_CURRENT_MODEL,
};
use crate::config::search_path::SearchPaths;
use crate::config::Config;
use crate::providers::base::{
    current_working_dir, ProviderDef, ProviderDescriptor, ProviderMetadata,
};
use crate::providers::catalog::ProviderSetupMetadata;

pub(crate) const OPENCODE_ACP_PROVIDER_NAME: &str = "opencode-acp";
const OPENCODE_ACP_DOC_URL: &str = "https://opencode.ai/docs/cli/acp/";
/// Name on PATH (when the standalone CLI is installed via npm, e.g. `npm i -g opencode-ai`).
pub(crate) const OPENCODE_ACP_BINARY: &str = "opencode";
/// The desktop build ships a CLI next to its Electron binary; used as a fallback so a
/// desktop install (no `opencode` on PATH) can still drive ACP.
pub(crate) const OPENCODE_DESKTOP_CLI_RELATIVE: &str =
    r"Programs\ai.opencode.desktop\resources\opencode-cli.exe";

/// Resolve the OpenCode CLI executable.
///
/// Preference order:
///   1. `opencode` on the search PATH (npm/global install).
///   2. Windows desktop build: `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe`.
fn resolve_opencode_command() -> Result<PathBuf> {
    if let Ok(path) = SearchPaths::builder().with_npm().resolve(OPENCODE_ACP_BINARY) {
        return Ok(path);
    }

    #[cfg(windows)]
    {
        if let Some(local) = dirs::data_local_dir() {
            let desktop = local.join(OPENCODE_DESKTOP_CLI_RELATIVE);
            if desktop.is_file() {
                return Ok(desktop);
            }
        }
    }

    Err(anyhow!(
        "could not resolve the OpenCode CLI: install it (`npm i -g opencode-ai`), \
         or install the OpenCode desktop app, then run `opencode auth login`."
    ))
}

pub struct OpencodeAcpProvider;

impl oi_kit_providers::base::ProviderDescriptor for OpencodeAcpProvider {
    fn metadata() -> ProviderMetadata {
        ProviderMetadata::new(
            OPENCODE_ACP_PROVIDER_NAME,
            "OpenCode (ACP)",
            "Use OpenCode as a coding agent through its native Agent Client Protocol server.",
            ACP_CURRENT_MODEL,
            vec![],
            OPENCODE_ACP_DOC_URL,
            vec![],
        )
        .with_setup_steps(vec![
            "Install OpenCode (`npm i -g opencode-ai`) or the OpenCode desktop app",
            "Run `opencode auth login` to sign in to a model provider",
        ])
        .with_setup(
            ProviderSetupMetadata::cli_agent(OPENCODE_ACP_BINARY, &["opencode", "opencode-acp"])
                .with_acp()
                .with_docs_url(OPENCODE_ACP_DOC_URL)
                .with_capabilities(true, true, false),
        )
    }
}

impl OpencodeAcpProvider {
    fn create(
        extensions: Vec<crate::config::ExtensionConfig>,
        working_dir: PathBuf,
        use_default_model: bool,
    ) -> BoxFuture<'static, Result<AcpProvider>> {
        Box::pin(async move {
            let config = Config::global();
            let resolved_command = resolve_opencode_command()?;
            let goose_mode = config.resolve_goose_mode()?;
            let model = if use_default_model {
                ACP_CURRENT_MODEL.to_string()
            } else {
                configured_model_for_provider(config, OPENCODE_ACP_PROVIDER_NAME)
            };

            let args = vec!["acp".to_string()];
            let session_config_options = if model == ACP_CURRENT_MODEL {
                vec![]
            } else {
                vec![("model".to_string(), model)]
            };

            let provider_config = AcpProviderConfig {
                command: resolved_command,
                args,
                env: vec![],
                env_remove: vec![],
                work_dir: working_dir,
                mcp_servers: extension_configs_to_mcp_servers(&extensions),
                session_mode_id: None,
                session_config_options,
                model_config_option_id: Some("model".to_string()),
                mode_mapping: HashMap::new(),
                notification_callback: None,
            };

            let metadata = Self::metadata();
            AcpProvider::connect(metadata.name, goose_mode, provider_config).await
        })
    }
}

impl ProviderDef for OpencodeAcpProvider {
    type Provider = AcpProvider;
    const SESSION_BOUND: bool = true;
    const RUNS_OWN_TOOL_LOOP: bool = true;

    fn from_env(
        extensions: Vec<crate::config::ExtensionConfig>,
        tls_config: Option<crate::providers::api_client::TlsConfig>,
    ) -> BoxFuture<'static, Result<AcpProvider>> {
        Self::from_env_with_working_dir(extensions, current_working_dir(), tls_config)
    }

    fn from_env_with_working_dir(
        extensions: Vec<crate::config::ExtensionConfig>,
        working_dir: PathBuf,
        _tls_config: Option<crate::providers::api_client::TlsConfig>,
    ) -> BoxFuture<'static, Result<AcpProvider>> {
        Self::create(extensions, working_dir, false)
    }

    fn from_env_with_default_model(
        extensions: Vec<crate::config::ExtensionConfig>,
        _tls_config: Option<crate::providers::api_client::TlsConfig>,
    ) -> BoxFuture<'static, Result<AcpProvider>> {
        Self::create(extensions, current_working_dir(), true)
    }
}
