use etcetera::{choose_app_strategy, AppStrategy, AppStrategyArgs};
use indoc::formatdoc;
use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{
        CallToolResult, ContentBlock, ErrorCode, ErrorData, Implementation, InitializeResult,
        MetaObject, ServerCapabilities, ServerConfig,
    },
    schemars::JsonSchema,
    service::RequestContext,
    tool, tool_handler, tool_router, RoleServer, ServerHandler,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const WORKING_DIR_HEADER: &str = "agent-working-dir";

fn is_reserved_windows_category(category: &str) -> bool {
    let basename = category
        .split('.')
        .next()
        .unwrap_or(category)
        .trim_end_matches([' ', '.']);
    let uppercase = basename.to_ascii_uppercase();

    matches!(uppercase.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CLOCK$")
        || ["COM", "LPT"].iter().any(|prefix| {
            uppercase.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
}

fn extract_working_dir_from_meta(meta: &MetaObject) -> Option<PathBuf> {
    meta.0
        .get(WORKING_DIR_HEADER)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn memory_error(error: io::Error) -> ErrorData {
    let code = if error.kind() == io::ErrorKind::InvalidInput {
        ErrorCode::INVALID_PARAMS
    } else {
        ErrorCode::INTERNAL_ERROR
    };
    ErrorData::new(code, error.to_string(), None)
}

/// Parameters for the remember_memory tool
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct RememberMemoryParams {
    /// The category to store the memory in
    pub category: String,
    /// The data to remember
    pub data: String,
    /// Optional tags for the memory
    #[serde(default)]
    pub tags: Vec<String>,
    /// Whether to store globally or locally
    pub is_global: bool,
}

/// Parameters for the retrieve_memories tool
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct RetrieveMemoriesParams {
    /// The category to retrieve memories from (use "*" for all)
    pub category: String,
    /// Whether to retrieve from global or local storage
    pub is_global: bool,
}

/// Parameters for the remove_memory_category tool
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct RemoveMemoryCategoryParams {
    /// The category to remove (use "*" for all)
    pub category: String,
    /// Whether to remove from global or local storage
    pub is_global: bool,
}

/// Parameters for the remove_specific_memory tool
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct RemoveSpecificMemoryParams {
    /// The category containing the memory
    pub category: String,
    /// The content of the memory to remove
    pub memory_content: String,
    /// Whether to remove from global or local storage
    pub is_global: bool,
}

/// Which memory store a search or lookup should use.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Default)]
#[serde(rename_all = "snake_case")]
pub enum MemoryScope {
    #[default]
    All,
    Global,
    Local,
}

/// Parameters for the memory_search tool
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct SearchMemoryParams {
    /// Keywords; every term must appear in the category, tags, or content
    pub query: String,
    /// Search both stores (default), only global, or only local
    #[serde(default)]
    pub scope: MemoryScope,
    /// Optional category filter
    #[serde(default)]
    pub category: Option<String>,
    /// Maximum number of results (default 20, max 100)
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Parameters for the memory_get tool
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub struct GetMemoryParams {
    /// Result id from memory_search, for example "local:project:0"
    pub id: String,
}

#[derive(Debug, Serialize)]
struct MemoryRecord {
    id: String,
    scope: String,
    category: String,
    tags: Vec<String>,
    content: String,
}

#[derive(Debug, Serialize)]
struct MemorySearchHit {
    id: String,
    scope: String,
    category: String,
    tags: Vec<String>,
    content: String,
    snippet: String,
    score: usize,
}

/// Crane prefers `.crane/memory`; fall back to `.goose/memory` for projects
/// created before the rename. New writes always go to `.crane/memory`.
fn local_memory_dir(base: &Path) -> PathBuf {
    let crane = base.join(".crane").join("memory");
    if crane.exists() {
        return crane;
    }
    let legacy = base.join(".goose").join("memory");
    if legacy.exists() {
        return legacy;
    }
    crane
}

/// Parse the goose memory file format: blank-line separated blocks, optional
/// leading `# tag1 tag2` line per block.
fn parse_memory_entries(content: &str) -> Vec<(Vec<String>, String)> {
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

fn clamp_char_boundary(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn clamp_char_boundary_forward(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while index < text.len() && !text.is_char_boundary(index) {
        index += 1;
    }
    index
}

fn memory_snippet(content: &str, term: &str) -> String {
    let lower = content.to_lowercase();
    let match_byte = lower.find(term).unwrap_or(0);
    let start = clamp_char_boundary(content, match_byte.saturating_sub(60));
    let end =
        clamp_char_boundary_forward(content, (match_byte + term.len() + 60).min(content.len()));
    let mut snippet = content
        .get(start..end)
        .unwrap_or_default()
        .replace('\n', " ");
    if start > 0 {
        snippet.insert(0, '…');
    }
    if end < content.len() {
        snippet.push('…');
    }
    snippet
}

const RESIDENT_MEMORY_CHAR_BUDGET: usize = 4_000;
const RESIDENT_MEMORY_LINE_CHARS: usize = 240;

fn truncate_memory_line(text: &str) -> String {
    let total = text.chars().count();
    let mut line = text
        .chars()
        .take(RESIDENT_MEMORY_LINE_CHARS)
        .collect::<String>();
    if total > RESIDENT_MEMORY_LINE_CHARS {
        line.push('…');
    }
    line.replace('\n', " ")
}

fn format_resident_memories(
    title: &str,
    memories: &HashMap<String, Vec<String>>,
    budget: usize,
) -> String {
    let mut categories = memories.iter().collect::<Vec<_>>();
    categories.sort_by(|left, right| left.0.cmp(right.0));

    let mut output = format!("{title}:\n");
    for (category, entries) in categories {
        let mut section = format!("\nCategory: {category}\n");
        for entry in entries {
            let line = format!("- {}\n", truncate_memory_line(entry));
            if output.len() + section.len() + line.len() > budget {
                output.push_str("\n- … more memories are available via memory_search\n");
                return output;
            }
            section.push_str(&line);
        }
        output.push_str(&section);
    }
    if output.trim() == format!("{title}:").trim() {
        String::new()
    } else {
        output
    }
}

/// Memory MCP Server using official RMCP SDK
#[derive(Clone)]
pub struct MemoryServer {
    tool_router: ToolRouter<Self>,
    instructions: String,
    global_memory_dir: PathBuf,
}

impl Default for MemoryServer {
    fn default() -> Self {
        Self::new()
    }
}

#[tool_router(router = tool_router)]
impl MemoryServer {
    pub fn new() -> Self {
        let instructions = formatdoc! {r#"
             This extension stores and retrieves categorized information with tagging support.

             Storage:
             - Local: .crane/memory/ (project-specific)
             - Global: ~/.config/crane/memory/ (user-wide)

             Save proactively when users share preferences, project configurations, workflow patterns,
             or recurring commands. Always confirm with the user before saving. Suggest relevant
             categories and tags, and clarify storage scope (local vs global).

             Use memory_search to find relevant memories by keyword before answering; it searches
             both local and global stores by default. Pass a result id to memory_get to read the
             full entry.

             Use category "*" with retrieve_memories or remove_memory_category to access all entries.
            "#};

        let global_memory_dir = choose_app_strategy(crate::APP_STRATEGY.clone())
            .map(|strategy| strategy.in_config_dir("memory"))
            .unwrap_or_else(|_| PathBuf::from(".config/crane/memory"));

        // Keep reading memories saved by older Crane builds under Block/goose
        // until the user creates a memory in the new location.
        let global_memory_dir = if global_memory_dir.exists() {
            global_memory_dir
        } else {
            choose_app_strategy(AppStrategyArgs {
                top_level_domain: "Block".to_string(),
                author: "Block".to_string(),
                app_name: "goose".to_string(),
            })
            .ok()
            .map(|strategy| strategy.in_config_dir("memory"))
            .filter(|path| path.exists())
            .unwrap_or(global_memory_dir)
        };

        let mut memory_router = Self {
            tool_router: Self::tool_router(),
            instructions: instructions.clone(),
            global_memory_dir,
        };

        let retrieved_global_memories = memory_router.retrieve_all(true, None);

        let mut updated_instructions = instructions;

        let memories_follow_up_instructions = formatdoc! {r#"
            **Here are the user's currently saved memories:**
            Please keep this information in mind when answering future questions.
            Do not bring up memories unless relevant.
            Note: if the user has not saved any memories, this section will be empty.
            Note: if the user removes a memory that was previously loaded into the system, please remove it from the system instructions.
            "#};

        updated_instructions.push_str("\n\n");
        updated_instructions.push_str(&memories_follow_up_instructions);

        if let Ok(global_memories) = retrieved_global_memories {
            let block = format_resident_memories(
                "Global memories",
                &global_memories,
                RESIDENT_MEMORY_CHAR_BUDGET,
            );
            if !block.is_empty() {
                updated_instructions.push_str("\n\n");
                updated_instructions.push_str(&block);
            }
        }

        memory_router.set_instructions(updated_instructions);

        memory_router
    }

    // Add a setter method for instructions
    pub fn set_instructions(&mut self, new_instructions: String) {
        self.instructions = new_instructions;
    }

    pub fn get_instructions(&self) -> &str {
        &self.instructions
    }

    fn get_memory_file(
        &self,
        category: &str,
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<PathBuf> {
        if category.is_empty()
            || category == "*"
            || category == "."
            || category == ".."
            || category.contains('/')
            || category.contains('\\')
            || category.contains(':')
            || is_reserved_windows_category(category)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "memory category must be a single filename component",
            ));
        }

        let base_dir = if is_global {
            self.global_memory_dir.clone()
        } else {
            let local_base = working_dir
                .cloned()
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            local_memory_dir(&local_base)
        };
        Ok(base_dir.join(format!("{}.txt", category)))
    }

    fn local_memory_dir_path(&self, working_dir: Option<&PathBuf>) -> PathBuf {
        let local_base = working_dir
            .cloned()
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("."));
        local_memory_dir(&local_base)
    }

    fn memory_dirs(
        &self,
        scope: MemoryScope,
        working_dir: Option<&PathBuf>,
    ) -> Vec<(&'static str, PathBuf)> {
        match scope {
            MemoryScope::All => vec![
                ("local", self.local_memory_dir_path(working_dir)),
                ("global", self.global_memory_dir.clone()),
            ],
            MemoryScope::Global => vec![("global", self.global_memory_dir.clone())],
            MemoryScope::Local => vec![("local", self.local_memory_dir_path(working_dir))],
        }
    }

    fn search_memories(
        &self,
        query: &str,
        scope: MemoryScope,
        category: Option<&str>,
        limit: usize,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<Vec<MemorySearchHit>> {
        let terms: Vec<String> = query
            .split_whitespace()
            .map(|term| term.to_lowercase())
            .filter(|term| !term.is_empty())
            .collect();
        if terms.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "memory_search query must not be empty",
            ));
        }
        if let Some(category) = category {
            self.get_memory_file(category, false, working_dir)?;
        }

        let mut hits = Vec::new();
        for (scope_name, dir) in self.memory_dirs(scope, working_dir) {
            if !dir.exists() {
                continue;
            }
            for entry in fs::read_dir(&dir)? {
                let entry = entry?;
                if !entry.file_type()?.is_file() {
                    continue;
                }
                let file_name = entry.file_name();
                let Some(category_name) = file_name
                    .to_str()
                    .and_then(|name| name.strip_suffix(".txt"))
                else {
                    continue;
                };
                let is_global = scope_name == "global";
                if self
                    .get_memory_file(category_name, is_global, working_dir)
                    .is_err()
                {
                    continue;
                }
                if category.is_some_and(|filter| filter != category_name) {
                    continue;
                }
                let content = fs::read_to_string(entry.path())?;
                for (index, (tags, text)) in parse_memory_entries(&content).into_iter().enumerate()
                {
                    let haystack =
                        format!("{}\n{}\n{}", category_name, tags.join(" "), text).to_lowercase();
                    if !terms.iter().all(|term| haystack.contains(term)) {
                        continue;
                    }
                    let term_hits = terms
                        .iter()
                        .map(|term| haystack.matches(term).count())
                        .sum::<usize>();
                    let tag_hits = tags
                        .iter()
                        .filter(|tag| {
                            let tag = tag.to_lowercase();
                            terms.iter().any(|term| tag.contains(term))
                        })
                        .count();
                    hits.push(MemorySearchHit {
                        id: format!("{}:{}:{}", scope_name, category_name, index),
                        scope: scope_name.to_string(),
                        category: category_name.to_string(),
                        tags,
                        content: text.clone(),
                        snippet: memory_snippet(&text, &terms[0]),
                        score: term_hits + tag_hits * 2,
                    });
                }
            }
        }

        hits.sort_by(|left, right| {
            right
                .score
                .cmp(&left.score)
                .then_with(|| left.scope.cmp(&right.scope))
                .then_with(|| left.category.cmp(&right.category))
                .then_with(|| left.id.cmp(&right.id))
        });
        hits.truncate(limit);
        Ok(hits)
    }

    fn get_memory(
        &self,
        id: &str,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<Option<MemoryRecord>> {
        let mut parts = id.splitn(3, ':');
        let scope = parts.next().unwrap_or_default();
        let category = parts.next().unwrap_or_default();
        let index = parts
            .next()
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "memory id must look like local:<category>:<index>",
                )
            })?;
        let is_global = match scope {
            "global" => true,
            "local" => false,
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "memory id scope must be global or local",
                ));
            }
        };

        let path = self.get_memory_file(category, is_global, working_dir)?;
        if !path.exists() {
            return Ok(None);
        }
        let content = fs::read_to_string(path)?;
        let Some((tags, content)) = parse_memory_entries(&content).into_iter().nth(index) else {
            return Ok(None);
        };
        Ok(Some(MemoryRecord {
            id: id.to_string(),
            scope: scope.to_string(),
            category: category.to_string(),
            tags,
            content,
        }))
    }

    pub fn retrieve_all(
        &self,
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<HashMap<String, Vec<String>>> {
        let base_dir = if is_global {
            self.global_memory_dir.clone()
        } else {
            let local_base = working_dir
                .cloned()
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            local_memory_dir(&local_base)
        };
        let mut memories = HashMap::new();
        if base_dir.exists() {
            for entry in fs::read_dir(&base_dir)? {
                let entry = entry?;
                if entry.file_type()?.is_file() {
                    let file_name = entry.file_name();
                    let Some(category) = file_name
                        .to_str()
                        .and_then(|name| name.strip_suffix(".txt"))
                    else {
                        continue;
                    };
                    if self
                        .get_memory_file(category, is_global, working_dir)
                        .is_err()
                    {
                        continue;
                    }
                    let category_memories = self.retrieve(category, is_global, working_dir)?;
                    memories.insert(
                        category.to_string(),
                        category_memories.into_values().flatten().collect(),
                    );
                }
            }
        }
        Ok(memories)
    }

    pub fn remember(
        &self,
        _context: &str,
        category: &str,
        data: &str,
        tags: &[&str],
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<()> {
        let memory_file_path = self.get_memory_file(category, is_global, working_dir)?;

        if let Some(parent) = memory_file_path.parent() {
            fs::create_dir_all(parent)?;
        }

        let mut file = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(&memory_file_path)?;
        if !tags.is_empty() {
            writeln!(file, "# {}", tags.join(" "))?;
        }
        writeln!(file, "{}\n", data)?;

        Ok(())
    }

    pub fn retrieve(
        &self,
        category: &str,
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<HashMap<String, Vec<String>>> {
        let memory_file_path = self.get_memory_file(category, is_global, working_dir)?;
        if !memory_file_path.exists() {
            return Ok(HashMap::new());
        }

        let mut file = fs::File::open(memory_file_path)?;
        let mut content = String::new();
        file.read_to_string(&mut content)?;

        let mut memories = HashMap::new();
        for entry in content.split("\n\n") {
            let mut lines = entry.lines();
            if let Some(first_line) = lines.next() {
                if let Some(stripped) = first_line.strip_prefix('#') {
                    let tags = stripped
                        .split_whitespace()
                        .map(String::from)
                        .collect::<Vec<_>>();
                    memories.insert(tags.join(" "), lines.map(String::from).collect());
                } else {
                    let entry_data: Vec<String> = std::iter::once(first_line.to_string())
                        .chain(lines.map(String::from))
                        .collect();
                    memories
                        .entry("untagged".to_string())
                        .or_insert_with(Vec::new)
                        .extend(entry_data);
                }
            }
        }

        Ok(memories)
    }

    pub fn remove_specific_memory_internal(
        &self,
        category: &str,
        memory_content: &str,
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<()> {
        let memory_file_path = self.get_memory_file(category, is_global, working_dir)?;
        if !memory_file_path.exists() {
            return Ok(());
        }

        let mut file = fs::File::open(&memory_file_path)?;
        let mut content = String::new();
        file.read_to_string(&mut content)?;

        let memories: Vec<&str> = content.split("\n\n").collect();
        let new_content: Vec<String> = memories
            .into_iter()
            .filter(|entry| !entry.contains(memory_content))
            .map(|s| s.to_string())
            .collect();

        fs::write(memory_file_path, new_content.join("\n\n"))?;

        Ok(())
    }

    pub fn clear_memory(
        &self,
        category: &str,
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<()> {
        let memory_file_path = self.get_memory_file(category, is_global, working_dir)?;
        if memory_file_path.exists() {
            fs::remove_file(memory_file_path)?;
        }

        Ok(())
    }

    pub fn clear_all_global_or_local_memories(
        &self,
        is_global: bool,
        working_dir: Option<&PathBuf>,
    ) -> io::Result<()> {
        let base_dir = if is_global {
            self.global_memory_dir.clone()
        } else {
            let local_base = working_dir
                .cloned()
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            local_memory_dir(&local_base)
        };
        if base_dir.exists() {
            fs::remove_dir_all(&base_dir)?;
        }
        Ok(())
    }

    /// Stores a memory with optional tags in a specified category
    #[tool(
        name = "remember_memory",
        description = "Stores a memory with optional tags in a specified category"
    )]
    pub async fn remember_memory(
        &self,
        params: Parameters<RememberMemoryParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = params.0;
        let working_dir = extract_working_dir_from_meta(&context.meta);

        if params.data.is_empty() {
            return Err(ErrorData::new(
                ErrorCode::INVALID_PARAMS,
                "Data must not be empty when remembering a memory".to_string(),
                None,
            ));
        }

        let tags: Vec<&str> = params.tags.iter().map(|s| s.as_str()).collect();
        self.remember(
            "context",
            &params.category,
            &params.data,
            &tags,
            params.is_global,
            working_dir.as_ref(),
        )
        .map_err(memory_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(format!(
            "Stored memory in category: {}",
            params.category
        ))]))
    }

    /// Retrieves all memories from a specified category
    #[tool(
        name = "retrieve_memories",
        description = "Retrieves all memories from a specified category"
    )]
    pub async fn retrieve_memories(
        &self,
        params: Parameters<RetrieveMemoriesParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = params.0;
        let working_dir = extract_working_dir_from_meta(&context.meta);

        let memories = if params.category == "*" {
            self.retrieve_all(params.is_global, working_dir.as_ref())
        } else {
            self.retrieve(&params.category, params.is_global, working_dir.as_ref())
        }
        .map_err(memory_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(format!(
            "Retrieved memories: {:?}",
            memories
        ))]))
    }

    /// Removes all memories within a specified category
    #[tool(
        name = "remove_memory_category",
        description = "Removes all memories within a specified category"
    )]
    pub async fn remove_memory_category(
        &self,
        params: Parameters<RemoveMemoryCategoryParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = params.0;
        let working_dir = extract_working_dir_from_meta(&context.meta);

        let message = if params.category == "*" {
            self.clear_all_global_or_local_memories(params.is_global, working_dir.as_ref())
                .map_err(memory_error)?;
            format!(
                "Cleared all memory {} categories",
                if params.is_global { "global" } else { "local" }
            )
        } else {
            self.clear_memory(&params.category, params.is_global, working_dir.as_ref())
                .map_err(memory_error)?;
            format!("Cleared memories in category: {}", params.category)
        };

        Ok(CallToolResult::success(vec![ContentBlock::text(message)]))
    }

    /// Removes a specific memory within a specified category
    #[tool(
        name = "remove_specific_memory",
        description = "Removes a specific memory within a specified category"
    )]
    pub async fn remove_specific_memory(
        &self,
        params: Parameters<RemoveSpecificMemoryParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = params.0;
        let working_dir = extract_working_dir_from_meta(&context.meta);

        self.remove_specific_memory_internal(
            &params.category,
            &params.memory_content,
            params.is_global,
            working_dir.as_ref(),
        )
        .map_err(memory_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(format!(
            "Removed specific memory from category: {}",
            params.category
        ))]))
    }

    /// Searches saved memories by keyword. Every term must match; no embedding.
    #[tool(
        name = "memory_search",
        description = "Searches saved memories by keywords. Every term must appear in the category, tags, or content. Returns JSON results with id, scope, category, tags, snippet, and score."
    )]
    pub async fn memory_search(
        &self,
        params: Parameters<SearchMemoryParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = params.0;
        let working_dir = extract_working_dir_from_meta(&context.meta);
        let limit = params.limit.unwrap_or(20).clamp(1, 100);
        let hits = self
            .search_memories(
                &params.query,
                params.scope,
                params.category.as_deref(),
                limit,
                working_dir.as_ref(),
            )
            .map_err(memory_error)?;
        let body = serde_json::to_string_pretty(&hits)
            .map_err(|error| ErrorData::new(ErrorCode::INTERNAL_ERROR, error.to_string(), None))?;
        Ok(CallToolResult::success(vec![ContentBlock::text(body)]))
    }

    /// Returns the full memory entry for an id produced by memory_search.
    #[tool(
        name = "memory_get",
        description = "Returns the full memory entry for an id returned by memory_search."
    )]
    pub async fn memory_get(
        &self,
        params: Parameters<GetMemoryParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let params = params.0;
        let working_dir = extract_working_dir_from_meta(&context.meta);
        let record = self
            .get_memory(&params.id, working_dir.as_ref())
            .map_err(memory_error)?;
        let record = record.ok_or_else(|| {
            ErrorData::new(
                ErrorCode::INVALID_PARAMS,
                format!("No memory found for id: {}", params.id),
                None,
            )
        })?;
        let body = serde_json::to_string_pretty(&record)
            .map_err(|error| ErrorData::new(ErrorCode::INTERNAL_ERROR, error.to_string(), None))?;
        Ok(CallToolResult::success(vec![ContentBlock::text(body)]))
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for MemoryServer {
    fn get_info(&self) -> ServerConfig {
        InitializeResult::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                "crane-memory",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(self.instructions.clone())
    }
}

// Remove the old MemoryArgs struct since we're using the new parameter structs

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_lazy_directory_creation() {
        let temp_dir = tempdir().unwrap();
        let memory_base = temp_dir.path().join("test_memory");
        let working_dir = memory_base.join("working");

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: memory_base.join("global"),
        };

        let local_memory_dir = working_dir.join(".crane").join("memory");

        assert!(!router.global_memory_dir.exists());
        assert!(!local_memory_dir.exists());

        router
            .remember(
                "test_context",
                "test_category",
                "test_data",
                &["tag1"],
                false,
                Some(&working_dir),
            )
            .unwrap();

        assert!(local_memory_dir.exists());
        assert!(!router.global_memory_dir.exists());

        router
            .remember(
                "test_context",
                "global_category",
                "global_data",
                &["global_tag"],
                true,
                None,
            )
            .unwrap();

        assert!(router.global_memory_dir.exists());
    }

    #[test]
    fn test_clear_nonexistent_directories() {
        let temp_dir = tempdir().unwrap();
        let memory_base = temp_dir.path().join("nonexistent_memory");
        let working_dir = memory_base.join("working");

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: memory_base.join("global"),
        };

        assert!(router
            .clear_all_global_or_local_memories(false, Some(&working_dir))
            .is_ok());
        assert!(router
            .clear_all_global_or_local_memories(true, None)
            .is_ok());
    }

    #[test]
    fn test_remember_retrieve_clear_workflow() {
        let temp_dir = tempdir().unwrap();
        let memory_base = temp_dir.path().join("workflow_test");
        let working_dir = memory_base.join("working");

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: memory_base.join("global"),
        };

        router
            .remember(
                "context",
                "test_category",
                "test_data_content",
                &["test_tag"],
                false,
                Some(&working_dir),
            )
            .unwrap();

        let memories = router
            .retrieve("test_category", false, Some(&working_dir))
            .unwrap();
        assert!(!memories.is_empty());

        let has_content = memories.values().any(|v| {
            v.iter()
                .any(|content| content.contains("test_data_content"))
        });
        assert!(has_content);

        router
            .clear_memory("test_category", false, Some(&working_dir))
            .unwrap();

        let memories_after_clear = router
            .retrieve("test_category", false, Some(&working_dir))
            .unwrap();
        assert!(memories_after_clear.is_empty());
    }

    #[test]
    fn test_directory_creation_on_write() {
        let temp_dir = tempdir().unwrap();
        let memory_base = temp_dir.path().join("write_test");
        let working_dir = memory_base.join("working");

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: memory_base.join("global"),
        };

        let local_memory_dir = working_dir.join(".crane").join("memory");
        assert!(!local_memory_dir.exists());

        router
            .remember(
                "context",
                "category",
                "data",
                &[],
                false,
                Some(&working_dir),
            )
            .unwrap();

        assert!(local_memory_dir.exists());
        assert!(local_memory_dir.join("category.txt").exists());
    }

    #[test]
    fn test_remove_specific_memory() {
        let temp_dir = tempdir().unwrap();
        let memory_base = temp_dir.path().join("remove_test");
        let working_dir = memory_base.join("working");

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: memory_base.join("global"),
        };

        router
            .remember(
                "context",
                "category",
                "keep_this",
                &[],
                false,
                Some(&working_dir),
            )
            .unwrap();
        router
            .remember(
                "context",
                "category",
                "remove_this",
                &[],
                false,
                Some(&working_dir),
            )
            .unwrap();

        let memories = router
            .retrieve("category", false, Some(&working_dir))
            .unwrap();
        assert_eq!(memories.len(), 1);

        router
            .remove_specific_memory_internal("category", "remove_this", false, Some(&working_dir))
            .unwrap();

        let memories_after = router
            .retrieve("category", false, Some(&working_dir))
            .unwrap();
        let has_removed = memories_after
            .values()
            .any(|v| v.iter().any(|content| content.contains("remove_this")));
        assert!(!has_removed);

        let has_kept = memories_after
            .values()
            .any(|v| v.iter().any(|content| content.contains("keep_this")));
        assert!(has_kept);
    }

    #[test]
    fn test_memory_operations_reject_escape_capable_categories() {
        let temp_dir = tempdir().unwrap();
        let working_dir = temp_dir.path().join("working");
        let outside_file = temp_dir.path().join("outside.txt");
        fs::write(&outside_file, "secret").unwrap();

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: temp_dir.path().join("global"),
        };

        for category in [
            "",
            "*",
            ".",
            "..",
            "../../../outside",
            "/tmp/outside",
            r"..\..\outside",
            "C:outside",
            r"C:\outside",
            "NUL",
            "con",
            "AUX.log",
            "COM1",
            "lpt9",
        ] {
            assert_eq!(
                router
                    .remember(
                        "context",
                        category,
                        "malicious",
                        &[],
                        false,
                        Some(&working_dir)
                    )
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidInput
            );
            assert_eq!(
                router
                    .retrieve(category, false, Some(&working_dir))
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidInput
            );
            assert_eq!(
                router
                    .remove_specific_memory_internal(category, "secret", false, Some(&working_dir),)
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidInput
            );
            assert_eq!(
                router
                    .clear_memory(category, false, Some(&working_dir))
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidInput
            );
        }

        assert_eq!(fs::read_to_string(outside_file).unwrap(), "secret");
        assert!(!working_dir.join(".crane").exists());
    }

    #[test]
    fn test_memory_category_allows_safe_filename_characters() {
        let temp_dir = tempdir().unwrap();
        let working_dir = temp_dir.path().join("working");
        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: temp_dir.path().join("global"),
        };

        router
            .remember(
                "context",
                "project notes_2026",
                "safe",
                &[],
                false,
                Some(&working_dir),
            )
            .unwrap();

        assert!(working_dir
            .join(".crane/memory/project notes_2026.txt")
            .is_file());
    }

    #[cfg(unix)]
    #[test]
    fn test_retrieve_all_skips_invalid_legacy_categories() {
        let temp_dir = tempdir().unwrap();
        let working_dir = temp_dir.path().join("working");
        let memory_dir = working_dir.join(".goose/memory");
        fs::create_dir_all(&memory_dir).unwrap();
        fs::write(memory_dir.join("valid.txt"), "kept").unwrap();
        fs::write(memory_dir.join("work:api.txt"), "legacy").unwrap();
        fs::write(memory_dir.join(r"work\api.txt"), "legacy").unwrap();

        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: temp_dir.path().join("global"),
        };

        let memories = router.retrieve_all(false, Some(&working_dir)).unwrap();

        assert_eq!(memories.len(), 1);
        assert!(memories["valid"].iter().any(|entry| entry == "kept"));
    }

    #[test]
    fn test_memory_search_and_get() {
        let temp_dir = tempdir().unwrap();
        let working_dir = temp_dir.path().join("working");
        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: temp_dir.path().join("global"),
        };

        router
            .remember(
                "context",
                "preferences",
                "Uses pnpm for package management",
                &["tooling"],
                false,
                Some(&working_dir),
            )
            .unwrap();
        router
            .remember(
                "context",
                "global_prefs",
                "Prefers dark theme",
                &["ui"],
                true,
                None,
            )
            .unwrap();

        let hits = router
            .search_memories("pnpm", MemoryScope::All, None, 20, Some(&working_dir))
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].scope, "local");
        assert_eq!(hits[0].category, "preferences");
        assert_eq!(hits[0].tags, vec!["tooling"]);
        assert!(hits[0].content.contains("pnpm"));

        let record = router
            .get_memory(&hits[0].id, Some(&working_dir))
            .unwrap()
            .unwrap();
        assert_eq!(record.content, "Uses pnpm for package management");
        assert_eq!(record.tags, vec!["tooling"]);

        let global_hits = router
            .search_memories("dark", MemoryScope::Global, None, 20, Some(&working_dir))
            .unwrap();
        assert_eq!(global_hits.len(), 1);
        assert_eq!(global_hits[0].scope, "global");

        assert!(router
            .search_memories("dark", MemoryScope::Local, None, 20, Some(&working_dir))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn test_memory_search_filters_and_rejects_invalid_input() {
        let temp_dir = tempdir().unwrap();
        let working_dir = temp_dir.path().join("working");
        let router = MemoryServer {
            tool_router: ToolRouter::new(),
            instructions: String::new(),
            global_memory_dir: temp_dir.path().join("global"),
        };

        router
            .remember(
                "context",
                "preferences",
                "Uses pnpm for package management",
                &["tooling"],
                false,
                Some(&working_dir),
            )
            .unwrap();
        router
            .remember(
                "context",
                "notes",
                "Tooling notes live in the wiki",
                &["docs"],
                false,
                Some(&working_dir),
            )
            .unwrap();

        let filtered = router
            .search_memories(
                "tooling",
                MemoryScope::All,
                Some("notes"),
                20,
                Some(&working_dir),
            )
            .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].category, "notes");

        let tag_only = router
            .search_memories("docs", MemoryScope::All, None, 20, Some(&working_dir))
            .unwrap();
        assert_eq!(tag_only.len(), 1);

        assert_eq!(
            router
                .search_memories("  ", MemoryScope::All, None, 20, Some(&working_dir))
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidInput
        );
        assert_eq!(
            router
                .search_memories(
                    "pnpm",
                    MemoryScope::All,
                    Some("../escape"),
                    20,
                    Some(&working_dir)
                )
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidInput
        );
        assert_eq!(
            router
                .get_memory("not-an-id", Some(&working_dir))
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidInput
        );
        assert!(router
            .get_memory("local:preferences:99", Some(&working_dir))
            .unwrap()
            .is_none());
    }

    #[test]
    fn test_memory_snippet_is_bounded() {
        let long = format!("{}needle{}", "a".repeat(200), "b".repeat(200));
        let snippet = memory_snippet(&long, "needle");
        assert!(snippet.contains("needle"));
        assert!(snippet.starts_with('…'));
        assert!(snippet.ends_with('…'));
        assert!(snippet.chars().count() < 160);
    }

    #[test]
    fn test_resident_memory_block_is_budgeted() {
        let mut memories = HashMap::new();
        memories.insert("a".to_string(), vec!["x".repeat(500)]);
        memories.insert("b".to_string(), vec!["short".to_string()]);

        let block = format_resident_memories("Global memories", &memories, 300);
        assert!(block.contains("Global memories:"));
        assert!(block.contains("Category: a"));
        assert!(block.contains("more memories are available via memory_search"));
        assert!(block.len() < 500);

        assert_eq!(
            format_resident_memories("Global memories", &HashMap::new(), 300),
            ""
        );
    }

    #[test]
    fn test_memory_error_preserves_invalid_parameter_distinction() {
        let invalid = memory_error(io::Error::new(io::ErrorKind::InvalidInput, "bad category"));
        assert_eq!(invalid.code, ErrorCode::INVALID_PARAMS);

        let filesystem = memory_error(io::Error::new(io::ErrorKind::PermissionDenied, "denied"));
        assert_eq!(filesystem.code, ErrorCode::INTERNAL_ERROR);
    }
}
