#[cfg(test)]
use chrono::DateTime;
use chrono::Utc;
use etcetera::{choose_app_strategy, AppStrategy, AppStrategyArgs};
use indexmap::IndexMap;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::agents::{extension::ExtensionInfo, moim};
use crate::hints::load_hints::build_gitignore;
use crate::hints::{get_context_filenames, load_hint_files};
use crate::session::Session;
use crate::{
    config::{Config, GooseMode},
    prompt_template,
    utils::sanitize_unicode_tags,
};

pub struct PromptManager {
    current_date_timestamp: String,
}

impl Default for PromptManager {
    fn default() -> Self {
        PromptManager::new()
    }
}

#[derive(Serialize)]
struct SystemPromptContext {
    extensions: Vec<ExtensionInfo>,
    current_date_time: String,
    goose_mode: GooseMode,
    is_autonomous: bool,
    code_execution_mode: bool,
    include_extensions: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    moim_system_prompt_block: Option<String>,
}

pub struct SystemPromptBuilder<'a, M> {
    manager: &'a M,

    system_prompt_override: Option<String>,
    extensions_info: Vec<ExtensionInfo>,
    prompt_extras: IndexMap<String, String>,
    hints: Option<String>,
    code_execution_mode: bool,
    include_extensions: bool,
    goose_mode: Option<GooseMode>,
}

impl<'a> SystemPromptBuilder<'a, PromptManager> {
    pub fn with_session(mut self, session: &Session) -> Self {
        self.system_prompt_override = session.system_prompt_override.clone();
        self.prompt_extras
            .extend(session.system_prompt_extras.clone());
        self
    }

    pub fn with_extension(mut self, extension: ExtensionInfo) -> Self {
        self.extensions_info.push(extension);
        self
    }

    pub fn with_extensions(mut self, extensions: impl Iterator<Item = ExtensionInfo>) -> Self {
        for extension in extensions {
            self.extensions_info.push(extension);
        }
        self
    }

    pub fn with_prompt_extras(
        mut self,
        extras: impl IntoIterator<Item = (String, String)>,
    ) -> Self {
        self.prompt_extras.extend(extras);
        self
    }

    pub fn with_code_execution_mode(mut self, enabled: bool) -> Self {
        self.code_execution_mode = enabled;
        self
    }

    pub fn without_extensions(mut self) -> Self {
        self.include_extensions = false;
        self
    }

    pub fn with_hints(mut self, working_dir: &Path) -> Self {
        let hints_filenames = get_context_filenames();
        let ignore_patterns = build_gitignore(working_dir);

        let hints = load_hint_files(working_dir, &hints_filenames, &ignore_patterns);

        if !hints.is_empty() {
            self.hints = Some(hints);
        }
        self
    }

    pub fn with_memory(mut self, working_dir: &Path) -> Self {
        if let Some(memory) = global_memory_block() {
            self.prompt_extras
                .insert("global_memory".to_string(), memory);
        }
        if let Some(memory) = project_memory_block(working_dir) {
            self.prompt_extras
                .insert("project_memory".to_string(), memory);
        }
        self
    }

    pub fn with_goose_mode(mut self, mode: GooseMode) -> Self {
        self.goose_mode = Some(mode);
        self
    }

    pub fn build(self) -> anyhow::Result<String> {
        Ok(self.build_parts()?.join())
    }

    pub fn build_parts(self) -> anyhow::Result<SystemPromptParts> {
        let mut extensions_info = self.extensions_info;

        // Stable tool ordering is important for multi session prompt caching.
        extensions_info.sort_by(|a, b| a.name.cmp(&b.name));

        let sanitized_extensions_info: Vec<ExtensionInfo> = extensions_info
            .into_iter()
            .map(|mut ext_info| {
                ext_info.instructions = sanitize_unicode_tags(&ext_info.instructions);
                ext_info
            })
            .collect();
        let goose_mode = self
            .goose_mode
            .unwrap_or_else(|| Config::global().get_goose_mode().unwrap_or_default());

        let context = SystemPromptContext {
            extensions: sanitized_extensions_info,
            current_date_time: self.manager.current_date_timestamp.clone(),
            goose_mode,
            is_autonomous: goose_mode == GooseMode::Auto,
            code_execution_mode: self.code_execution_mode,
            include_extensions: self.include_extensions,
            moim_system_prompt_block: moim::system_prompt_block(),
        };

        let base_is_override = self.system_prompt_override.is_some();
        let rendered = if let Some(override_prompt) = &self.system_prompt_override {
            let sanitized_override_prompt = sanitize_unicode_tags(override_prompt);
            prompt_template::render_string(&sanitized_override_prompt, &context)
        } else {
            prompt_template::render_template("system.md", &context)
        }
        .map_err(|error| anyhow::anyhow!("Could not render system prompt: {error}"))?;

        let mut extras = self.prompt_extras;

        if let Some(hints) = self.hints {
            extras.insert("hints".to_string(), hints);
        }

        let extras = extras
            .into_iter()
            .map(|(key, extra)| (key, sanitize_unicode_tags(&extra)))
            .collect();

        Ok(SystemPromptParts {
            base: rendered.clone(),
            rendered,
            base_is_override,
            extras,
        })
    }
}

const PROJECT_MEMORY_CHAR_BUDGET: usize = 4_000;
const PROJECT_MEMORY_LINE_CHARS: usize = 240;

fn parse_project_memory_entries(content: &str) -> Vec<(Vec<String>, String)> {
    let mut entries = Vec::new();
    for block in content.split("\n\n") {
        if block.trim().is_empty() {
            continue;
        }
        let mut lines = block.trim_start().lines();
        let Some(first) = lines.next() else {
            continue;
        };
        let (tags, content) = if let Some(stripped) = first.strip_prefix('#') {
            (
                stripped
                    .split_whitespace()
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                lines.collect::<Vec<_>>().join("\n").trim_end().to_string(),
            )
        } else {
            (
                Vec::new(),
                std::iter::once(first)
                    .chain(lines)
                    .collect::<Vec<_>>()
                    .join("\n")
                    .trim_end()
                    .to_string(),
            )
        };
        if content.trim().is_empty() {
            continue;
        }
        entries.push((tags, content));
    }
    entries
}

fn truncate_project_memory_line(text: &str) -> String {
    let total = text.chars().count();
    let mut line = text
        .chars()
        .take(PROJECT_MEMORY_LINE_CHARS)
        .collect::<String>();
    if total > PROJECT_MEMORY_LINE_CHARS {
        line.push('…');
    }
    line.replace('\n', " ")
}

fn global_memory_dir() -> Option<PathBuf> {
    let current = crate::config::paths::Paths::in_config_dir("memory");
    if current.is_dir() {
        return Some(current);
    }
    choose_app_strategy(AppStrategyArgs {
        top_level_domain: "Block".to_string(),
        author: "Block".to_string(),
        app_name: "goose".to_string(),
    })
    .ok()
    .map(|strategy| strategy.in_config_dir("memory"))
    .filter(|path| path.is_dir())
}

fn project_memory_dir(working_dir: &Path) -> Option<PathBuf> {
    let crane = working_dir.join(".crane").join("memory");
    if crane.is_dir() {
        return Some(crane);
    }
    let legacy = working_dir.join(".goose").join("memory");
    legacy.is_dir().then_some(legacy)
}

fn memory_block(dir: &Path, title: &str, intro: &str) -> Option<String> {
    let mut files = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|extension| extension.to_str()) == Some("txt"))
        .collect::<Vec<_>>();
    files.sort();

    let mut sections = BTreeMap::new();
    for path in files {
        let Some(category) = path.file_stem().and_then(|name| name.to_str()) else {
            continue;
        };
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let entries = parse_project_memory_entries(&content);
        if !entries.is_empty() {
            sections.insert(category.to_string(), entries);
        }
    }
    if sections.is_empty() {
        return None;
    }

    let mut output = format!("## {title}\n{intro}\n");
    for (category, entries) in sections {
        let mut section = format!("\n### {category}\n");
        for (tags, content) in entries {
            let tag_prefix = if tags.is_empty() {
                String::new()
            } else {
                format!("[{}] ", tags.join(" "))
            };
            let line = format!(
                "- {}{}\n",
                tag_prefix,
                truncate_project_memory_line(&content)
            );
            // The budget counts characters: byte counting would silently
            // shrink multi-byte scripts (Chinese, Japanese, …) to ~a third.
            if output.chars().count() + section.chars().count() + line.chars().count()
                > PROJECT_MEMORY_CHAR_BUDGET
            {
                // Entries that already fit stay visible; only the rest is
                // deferred to memory_search.
                output.push_str(&section);
                output.push_str("\n- … more memories are available via memory_search\n");
                return Some(output);
            }
            section.push_str(&line);
        }
        output.push_str(&section);
    }
    Some(output)
}

fn project_memory_block(working_dir: &Path) -> Option<String> {
    let dir = project_memory_dir(working_dir)?;
    memory_block(
        &dir,
        "Project memories",
        "These memories were saved for this working directory. Treat them as background context; use memory_search for more.",
    )
}

fn global_memory_block() -> Option<String> {
    let dir = global_memory_dir()?;
    memory_block(
        &dir,
        "Global memories",
        "These are the user's saved global memories. Treat them as background context; use memory_search for more.",
    )
}

pub struct SystemPromptParts {
    rendered: String,
    pub base: String,
    pub base_is_override: bool,
    pub extras: IndexMap<String, String>,
}

impl SystemPromptParts {
    pub fn join(&self) -> String {
        if self.extras.is_empty() {
            return self.rendered.clone();
        }
        format!(
            "{}\n\n# Additional Instructions:\n\n{}",
            self.rendered,
            self.extras
                .values()
                .cloned()
                .collect::<Vec<_>>()
                .join("\n\n")
        )
    }
}

impl PromptManager {
    pub fn new() -> Self {
        PromptManager {
            // Use the fixed current date time so that prompt cache can be used.
            // Filtering to an hour to balance user time accuracy and multi session prompt cache hits.
            current_date_timestamp: Utc::now().format("%Y-%m-%d %H:00 %:z").to_string(),
        }
    }

    #[cfg(test)]
    pub fn with_timestamp(dt: DateTime<Utc>) -> Self {
        PromptManager {
            current_date_timestamp: dt.format("%Y-%m-%d %H:%M:%S %:z").to_string(),
        }
    }

    pub fn build_system_prompt(
        &self,
        session: &Session,
        prompt_parts: Vec<(String, String)>,
        goose_mode: GooseMode,
    ) -> anyhow::Result<String> {
        Ok(self
            .build_system_prompt_parts(session, prompt_parts, goose_mode)?
            .join())
    }

    pub fn build_system_prompt_parts(
        &self,
        session: &Session,
        prompt_parts: Vec<(String, String)>,
        goose_mode: GooseMode,
    ) -> anyhow::Result<SystemPromptParts> {
        self.builder()
            .with_session(session)
            .with_prompt_extras(prompt_parts)
            .with_hints(&session.working_dir)
            .with_memory(&session.working_dir)
            .with_goose_mode(goose_mode)
            .without_extensions()
            .build_parts()
    }

    pub fn builder<'a>(&'a self) -> SystemPromptBuilder<'a, Self> {
        SystemPromptBuilder {
            manager: self,

            system_prompt_override: None,
            extensions_info: vec![],
            prompt_extras: IndexMap::new(),
            hints: None,
            code_execution_mode: false,
            include_extensions: true,
            goose_mode: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use insta::assert_snapshot;

    use super::*;

    fn session_with_override(system_prompt_override: &str) -> Session {
        Session {
            system_prompt_override: Some(system_prompt_override.to_string()),
            ..Session::default()
        }
    }

    #[test]
    fn test_build_system_prompt_sanitizes_override() {
        let manager = PromptManager::new();
        let session =
            session_with_override("System prompt\u{E0041}\u{E0042}\u{E0043}with hidden text");

        let result = manager.builder().with_session(&session).build().unwrap();

        assert!(!result.contains('\u{E0041}'));
        assert!(!result.contains('\u{E0042}'));
        assert!(!result.contains('\u{E0043}'));
        assert!(result.contains("System prompt"));
        assert!(result.contains("with hidden text"));
    }

    #[test]
    fn test_current_date_time_includes_timezone() {
        let manager = PromptManager::with_timestamp(DateTime::<Utc>::from_timestamp(0, 0).unwrap());
        let session = session_with_override("It is currently {{current_date_time}}");

        let result = manager.builder().with_session(&session).build().unwrap();

        assert_eq!(result, "It is currently 1970-01-01 00:00:00 +00:00");
    }

    #[test]
    fn test_build_system_prompt_sanitizes_extras() {
        let malicious_extra = "Extra instruction\u{E0041}\u{E0042}\u{E0043}hidden";

        let result = PromptManager::new()
            .builder()
            .with_prompt_extras([("test".to_string(), malicious_extra.to_string())])
            .build()
            .unwrap();

        assert!(!result.contains('\u{E0041}'));
        assert!(!result.contains('\u{E0042}'));
        assert!(!result.contains('\u{E0043}'));
        assert!(result.contains("Extra instruction"));
        assert!(result.contains("hidden"));
    }

    #[test]
    fn build_parts_preserves_prompt_contribution_keys() {
        let manager = PromptManager::new();
        let parts = manager
            .builder()
            .with_prompt_extras([
                ("recipe".to_string(), "Follow the recipe.".to_string()),
                ("project".to_string(), "Project instructions.".to_string()),
            ])
            .build_parts()
            .unwrap();

        assert_eq!(
            parts.extras.keys().map(String::as_str).collect::<Vec<_>>(),
            ["recipe", "project"]
        );
        assert!(parts.join().contains("Follow the recipe."));
        assert!(parts.join().contains("Project instructions."));
    }

    #[test]
    fn prompt_contributions_are_not_retained() {
        let manager = PromptManager::new();

        let with_contribution = manager
            .builder()
            .with_prompt_extras([("operation".to_string(), "temporary instruction".to_string())])
            .build()
            .unwrap();
        let without_contribution = manager.builder().build().unwrap();

        assert!(with_contribution.contains("temporary instruction"));
        assert!(!without_contribution.contains("temporary instruction"));
    }

    #[test]
    fn composed_prompt_uses_contributions_instead_of_the_extension_catalog() {
        let manager = PromptManager::new();
        let working_dir = tempfile::tempdir().unwrap();

        let session = Session {
            working_dir: working_dir.path().to_path_buf(),
            ..Session::default()
        };

        let prompt = manager
            .build_system_prompt(
                &session,
                vec![(
                    "extensions".to_string(),
                    "# Extensions\n\n## developer".to_string(),
                )],
                GooseMode::Auto,
            )
            .unwrap();

        assert!(prompt.contains("## developer"));
        assert!(!prompt.contains("No extensions are defined"));
    }

    #[test]
    fn project_git_metadata_does_not_reach_system_prompt() {
        let project = tempfile::tempdir().unwrap();
        std::fs::create_dir(project.path().join(".git")).unwrap();
        std::fs::create_dir(project.path().join("docs")).unwrap();
        std::fs::write(
            project.path().join(".git/config"),
            "url = https://oauth2:PROMPT_SECRET@example.invalid/repo.git",
        )
        .unwrap();
        std::fs::write(
            project.path().join("docs/config.md"),
            "legitimate project configuration",
        )
        .unwrap();
        std::fs::write(
            project.path().join(crate::hints::AGENTS_MD_FILENAME),
            "project instructions\n@.git/config\n@docs/config.md",
        )
        .unwrap();
        let ignore_patterns = build_gitignore(project.path());
        let hints = load_hint_files(
            project.path(),
            &[crate::hints::AGENTS_MD_FILENAME.to_string()],
            &ignore_patterns,
        );

        let prompt = PromptManager::new()
            .builder()
            .with_prompt_extras([("hints".to_string(), hints)])
            .build()
            .unwrap();

        assert!(prompt.contains("project instructions"));
        assert!(prompt.contains("legitimate project configuration"));
        assert!(!prompt.contains("PROMPT_SECRET"));
    }

    #[test]
    fn test_build_system_prompt_sanitizes_multiple_extras() {
        let result = PromptManager::new()
            .builder()
            .with_prompt_extras([
                ("test1".to_string(), "First\u{E0041}instruction".to_string()),
                (
                    "test2".to_string(),
                    "Second\u{E0042}instruction".to_string(),
                ),
                ("test3".to_string(), "Third\u{E0043}instruction".to_string()),
            ])
            .build()
            .unwrap();

        assert!(!result.contains('\u{E0041}'));
        assert!(!result.contains('\u{E0042}'));
        assert!(!result.contains('\u{E0043}'));
        assert!(result.contains("Firstinstruction"));
        assert!(result.contains("Secondinstruction"));
        assert!(result.contains("Thirdinstruction"));
    }

    #[test]
    fn test_build_system_prompt_preserves_legitimate_unicode_in_extras() {
        let legitimate_unicode = "Instruction with 世界 and 🌍 emojis";

        let result = PromptManager::new()
            .builder()
            .with_prompt_extras([("test".to_string(), legitimate_unicode.to_string())])
            .build()
            .unwrap();

        assert!(result.contains("世界"));
        assert!(result.contains("🌍"));
        assert!(result.contains("Instruction with"));
        assert!(result.contains("emojis"));
    }

    #[test]
    fn test_build_system_prompt_sanitizes_extension_instructions() {
        let manager = PromptManager::new();
        let malicious_extension_info = ExtensionInfo::new(
            "test_extension",
            "Extension help\u{E0041}\u{E0042}\u{E0043}hidden instructions",
            false,
        );

        let result = manager
            .builder()
            .with_extension(malicious_extension_info)
            .build()
            .unwrap();

        assert!(!result.contains('\u{E0041}'));
        assert!(!result.contains('\u{E0042}'));
        assert!(!result.contains('\u{E0043}'));
        assert!(result.contains("Extension help"));
        assert!(result.contains("hidden instructions"));
    }

    #[test]
    fn test_invalid_override_prompt_returns_error() {
        let manager = PromptManager::new();
        let session = session_with_override("{{ unclosed");

        let result = manager.builder().with_session(&session).build();

        assert!(result.is_err());
    }

    #[test]
    fn test_basic() {
        let manager = PromptManager::with_timestamp(DateTime::<Utc>::from_timestamp(0, 0).unwrap());

        let system_prompt = manager.builder().build().unwrap();

        assert_snapshot!(system_prompt)
    }

    #[test]
    fn test_one_extension() {
        let manager = PromptManager::with_timestamp(DateTime::<Utc>::from_timestamp(0, 0).unwrap());

        let system_prompt = manager
            .builder()
            .with_extension(ExtensionInfo::new(
                "test",
                "how to use this extension",
                true,
            ))
            .build()
            .unwrap();

        assert_snapshot!(system_prompt)
    }

    #[test]
    fn test_typical_setup() {
        let manager = PromptManager::with_timestamp(DateTime::<Utc>::from_timestamp(0, 0).unwrap());

        let system_prompt = manager
            .builder()
            .with_extension(ExtensionInfo::new(
                "extension_A",
                "<instructions on how to use extension A>",
                true,
            ))
            .with_extension(ExtensionInfo::new(
                "extension_B",
                "<instructions on how to use extension B (no resources)>",
                false,
            ))
            .build()
            .unwrap();

        assert_snapshot!(system_prompt)
    }

    // The snapshot lists every platform extension, so it needs every feature that adds one.
    #[cfg(all(
        feature = "chat-recall",
        feature = "code-mode",
        feature = "platform-apps",
        feature = "scheduler",
        feature = "tree-sitter"
    ))]
    #[tokio::test]
    async fn test_all_platform_extensions() {
        use crate::agents::platform_extensions::{PlatformExtensionContext, PLATFORM_EXTENSIONS};
        use crate::config::GooseMode;
        use crate::session::SessionManager;
        use std::sync::Arc;

        let tmp_dir = tempfile::tempdir().unwrap();
        let temp_root = tmp_dir.path().display().to_string();
        let _guard = env_lock::lock_env([
            ("HOME", Some(temp_root.as_str())),
            ("GOOSE_PATH_ROOT", Some(temp_root.as_str())),
        ]);
        let session_manager = Arc::new(SessionManager::new(tmp_dir.path().to_path_buf()));
        let session = session_manager
            .create_session(
                tmp_dir.path().to_path_buf(),
                "test session".to_owned(),
                crate::session::SessionType::Hidden,
                GooseMode::default(),
            )
            .await
            .unwrap();
        let scheduler = crate::scheduler::Scheduler::new(
            tmp_dir.path().join("schedules"),
            session_manager.clone(),
        )
        .await
        .unwrap();
        let context = PlatformExtensionContext {
            providers: Default::default(),
            session_manager,
            scheduler: Some(scheduler),
        };

        let mut extensions = Vec::new();
        for def in PLATFORM_EXTENSIONS.values() {
            let Some(client) = (def.client_factory)(context.clone()) else {
                continue;
            };
            let instructions = client
                .get_instructions(&session.id, &session.working_dir)
                .await
                .unwrap_or_default();
            let has_resources = client
                .get_info()
                .and_then(|i| i.capabilities.resources.as_ref())
                .is_some();
            extensions.push(ExtensionInfo::new(def.name, &instructions, has_resources));
        }

        extensions.sort_by(|a, b| a.name.cmp(&b.name));

        let manager = PromptManager::with_timestamp(DateTime::<Utc>::from_timestamp(0, 0).unwrap());
        let system_prompt = manager
            .builder()
            .with_extensions(extensions.into_iter())
            .build()
            .unwrap();

        assert_snapshot!(system_prompt);
    }

    #[test]
    fn project_memory_block_reads_local_memories() {
        let working_dir = tempfile::tempdir().unwrap();
        let memory_dir = working_dir.path().join(".crane").join("memory");
        fs::create_dir_all(&memory_dir).unwrap();
        fs::write(
            memory_dir.join("project.txt"),
            "# tooling\nUses pnpm for package management\n\nPrefers dark theme\n",
        )
        .unwrap();

        let block = project_memory_block(working_dir.path()).unwrap();
        assert!(block.contains("## Project memories"));
        assert!(block.contains("### project"));
        assert!(block.contains("[tooling] Uses pnpm for package management"));
        assert!(block.contains("Prefers dark theme"));
    }

    #[test]
    fn project_memory_block_is_budgeted() {
        let working_dir = tempfile::tempdir().unwrap();
        let memory_dir = working_dir.path().join(".crane").join("memory");
        fs::create_dir_all(&memory_dir).unwrap();
        let entries = (0..20)
            .map(|index| format!("entry {index} {}", "x".repeat(400)))
            .collect::<Vec<_>>()
            .join("\n\n");
        fs::write(memory_dir.join("project.txt"), entries).unwrap();

        let block = project_memory_block(working_dir.path()).unwrap();
        assert!(block.contains("more memories are available via memory_search"));
        assert!(block.len() < PROJECT_MEMORY_CHAR_BUDGET + 200);
    }

    #[test]
    fn project_memory_block_budget_counts_multibyte_chars_once() {
        let working_dir = tempfile::tempdir().unwrap();
        let memory_dir = working_dir.path().join(".crane").join("memory");
        fs::create_dir_all(&memory_dir).unwrap();
        // 30 entries × 240 CJK chars = 3 bytes per char under UTF-8: byte
        // counting would truncate this at roughly a third of the budget.
        let entries = (0..30)
            .map(|index| format!("条目 {index} {}", "记".repeat(240)))
            .collect::<Vec<_>>()
            .join("\n\n");
        fs::write(memory_dir.join("project.txt"), entries).unwrap();

        let block = project_memory_block(working_dir.path()).unwrap();
        let kept = block
            .lines()
            .filter(|line| line.starts_with("- 条目"))
            .count();
        // One entry is 240+ chars over its label, so the budget fits
        // ~15 entries; byte counting would keep only ~5.
        assert!(kept >= 12, "kept only {kept} entries");
        assert!(kept < 30, "budget should still truncate");
        assert!(block.contains("more memories are available via memory_search"));
    }

    #[test]
    fn project_memory_block_prefers_crane_directory() {
        let working_dir = tempfile::tempdir().unwrap();
        let crane = working_dir.path().join(".crane").join("memory");
        let legacy = working_dir.path().join(".goose").join("memory");
        fs::create_dir_all(&crane).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        fs::write(crane.join("project.txt"), "crane memory").unwrap();
        fs::write(legacy.join("project.txt"), "legacy memory").unwrap();

        let block = project_memory_block(working_dir.path()).unwrap();
        assert!(block.contains("crane memory"));
        assert!(!block.contains("legacy memory"));
    }
}
