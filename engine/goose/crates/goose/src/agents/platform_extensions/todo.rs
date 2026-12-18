use crate::agents::extension::PlatformExtensionContext;
use crate::agents::platform_extensions::PlatformExtension;
use crate::agents::tool_execution::ToolCallContext;
use crate::session::extension_data;
use crate::session::extension_data::ExtensionState;
use anyhow::Result;
use async_trait::async_trait;
use indoc::indoc;
use oi_kit_agent::mcp::client::Error;
use rmcp::model::{
    CallToolResult, ContentBlock, Implementation, InitializeResult, JsonObject, ServerCapabilities,
    Tool, ToolAnnotations,
};
use schemars::{schema_for, JsonSchema};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

pub static EXTENSION_NAME: &str = "todo";
pub const TODO_WRITE_TOOL_NAME: &str = "todo_write";
pub const TODO_WRITE_TOOL_NAME_COMPLETE: &str = "todo__todo_write";

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
struct TodoWriteParams {
    content: String,
}

pub struct TodoClient {
    info: InitializeResult,
    context: PlatformExtensionContext,
}

impl TodoClient {
    pub fn new(context: PlatformExtensionContext) -> Result<Self> {
        let info = InitializeResult::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(
                Implementation::new(EXTENSION_NAME.to_string(), "1.0.0".to_string())
                    .with_title("Todo"),
            )
            .with_instructions(
                indoc! {r#"
                MANDATORY for multi-step work: whenever the user's request has more than one
                step, mentions a task list / plan / 进度 / 任务列表, or will take multiple tool
                calls to finish, your FIRST action must be a `todo_write` call that lists every
                step. Do not start any other tool call before the list exists.

                Then keep it as a live checklist for the whole task:
                - One item per line, using `- [ ] pending`, `- [>] in progress`, `- [x] done`, `- [!] failed`
                - Keep at most one `[>]` item
                - After each step starts, finishes, or fails, immediately call `todo_write` again
                  with the full updated list (the tool replaces the whole content)
                - Never end a turn while items are still `[ ]` or `[>]` without a fresh `todo_write`
                  reflecting current progress, and never summarize the remaining work in prose
                  instead of updating the list
                - The user sees this list rendered live in the desktop UI; a stale list misleads them

                Your todo content is automatically available in your context.
                Do not redo completed work just because it is listed here.
            "#}
                .to_string(),
            );

        Ok(Self { info, context })
    }

    async fn handle_write_todo(
        &self,
        session_id: &str,
        arguments: Option<JsonObject>,
    ) -> Result<Vec<ContentBlock>, String> {
        let content = arguments
            .as_ref()
            .ok_or("Missing arguments")?
            .get("content")
            .and_then(|v| v.as_str())
            .ok_or("Missing required parameter: content")?
            .to_string();

        let char_count = content.chars().count();
        let max_chars = std::env::var("GOOSE_TODO_MAX_CHARS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(50_000);

        if max_chars > 0 && char_count > max_chars {
            return Err(format!(
                "Todo list too large: {} chars (max: {})",
                char_count, max_chars
            ));
        }

        self.context
            .session_manager
            .set_extension_state(session_id, &extension_data::TodoState::new(content))
            .await
            .map(|()| {
                vec![ContentBlock::text(format!(
                    "Updated ({} chars)",
                    char_count
                ))]
            })
            .map_err(|_| "Failed to update session metadata".to_string())
    }

    fn get_tools() -> Vec<Tool> {
        let schema = schema_for!(TodoWriteParams);
        let schema_value =
            serde_json::to_value(schema).expect("Failed to serialize TodoWriteParams schema");

        vec![Tool::new(
            TODO_WRITE_TOOL_NAME.to_string(),
            indoc! {r#"
                    Overwrite the entire TODO content.

                    Write it as a markdown checklist so progress is visible:
                    - `- [ ]` pending
                    - `- [>]` in progress (keep at most one)
                    - `- [x]` done
                    - `- [!]` failed

                    Update the list whenever an item starts, completes, or fails. The content
                    persists across turns and compaction.

                    WARNING: This operation completely replaces the existing content. Always include
                    all content you want to keep, not just the changes.
                "#}
            .to_string(),
            schema_value.as_object().unwrap().clone(),
        )
        .annotate(ToolAnnotations::from_raw(
            Some("Write TODO".to_string()),
            Some(false),
            Some(true),
            Some(false),
            Some(false),
        ))]
    }
}

#[async_trait]
impl PlatformExtension for TodoClient {
    async fn list_tools(&self, _session_id: &str) -> Result<Vec<Tool>, Error> {
        Ok(Self::get_tools())
    }

    async fn call_tool(
        &self,
        ctx: &ToolCallContext,
        name: &str,
        arguments: Option<JsonObject>,
        _cancellation_token: CancellationToken,
    ) -> Result<CallToolResult, Error> {
        let session_id = &ctx.session_id;
        let content = match name {
            TODO_WRITE_TOOL_NAME => self.handle_write_todo(session_id, arguments).await,
            _ => Err(format!("Unknown tool: {}", name)),
        };

        match content {
            Ok(content) => Ok(CallToolResult::success(content)),
            Err(error) => Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                "Error: {}",
                error
            ))])),
        }
    }

    fn get_info(&self) -> Option<&InitializeResult> {
        Some(&self.info)
    }

    async fn get_moim(&self, session_id: &str) -> Option<String> {
        let metadata = self
            .context
            .session_manager
            .get_session(session_id, false)
            .await
            .ok()?;

        match extension_data::TodoState::from_extension_data(&metadata.extension_data) {
            Some(state) if !state.content.trim().is_empty() => Some(format!(
                "Task status (keep it current; use [ ] / [>] / [x] / [!]):\n{}\n",
                state.content
            )),
            _ => Some("Current tasks and notes:\n(none)\n".to_string()),
        }
    }
}
