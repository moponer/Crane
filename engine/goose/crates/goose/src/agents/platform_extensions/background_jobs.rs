//! Model-facing controls for background jobs: `job_list`, `job_output`,
//! `job_kill`. The registry itself lives in `agents::background_jobs`.

use std::time::Duration;

use async_trait::async_trait;
use indoc::indoc;
use oi_kit_agent::mcp::client::Error;
use rmcp::model::{
    CallToolResult, ContentBlock, Implementation, InitializeResult, JsonObject, ServerCapabilities,
    Tool, ToolAnnotations,
};
use schemars::{schema_for, JsonSchema};
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use crate::agents::background_jobs::{format_job_line, registry};
use crate::agents::platform_extensions::PlatformExtension;
use crate::agents::platform_extensions::PlatformExtensionContext;
use crate::agents::tool_execution::ToolCallContext;

pub static EXTENSION_NAME: &str = "background_jobs";
pub const JOB_LIST_TOOL_NAME: &str = "job_list";
pub const JOB_OUTPUT_TOOL_NAME: &str = "job_output";
pub const JOB_KILL_TOOL_NAME: &str = "job_kill";

const DEFAULT_WAIT_TIMEOUT_MS: u64 = 30_000;
const MAX_WAIT_TIMEOUT_MS: u64 = 600_000;

#[derive(Debug, Default, Deserialize, JsonSchema)]
struct JobListParams {}

#[derive(Debug, Deserialize, JsonSchema)]
struct JobOutputParams {
    pub job_id: String,
    #[serde(default)]
    pub wait: bool,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct JobKillParams {
    pub job_id: String,
    #[serde(default)]
    pub reason: Option<String>,
}

pub struct BackgroundJobsClient {
    info: InitializeResult,
    #[allow(dead_code)]
    context: PlatformExtensionContext,
}

fn text_block(text: impl Into<String>) -> ContentBlock {
    ContentBlock::Text(rmcp::model::TextContent::new(text.into()))
}

impl BackgroundJobsClient {
    pub fn new(context: PlatformExtensionContext) -> Result<Self, Error> {
        crate::agents::background_jobs::set_session_manager(context.session_manager.clone());
        let info = InitializeResult::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(
                Implementation::new(EXTENSION_NAME, "1.0.0").with_title("Background Jobs"),
            )
            .with_instructions(indoc! {r#"
                Track every background job id you start. You are notified in-session when a job
                finishes — do not busy-poll or sleep on one; keep working on independent steps and
                do not duplicate a running job's work. Before giving a final answer, collect every
                still-relevant job with job_output (set wait: true only when you are genuinely
                blocked on it), and job_kill jobs that stopped mattering.
            "#});
        Ok(Self { info, context })
    }

    fn schema<T: JsonSchema>() -> JsonObject {
        serde_json::to_value(schema_for!(T))
            .expect("schema serialization should succeed")
            .as_object()
            .expect("schema should serialize to an object")
            .clone()
    }

    pub fn get_tools() -> Vec<Tool> {
        vec![
            Tool::new(
                JOB_LIST_TOOL_NAME.to_string(),
                "List your background jobs: <id> [<kind>] <status> — <label>. Use this to \
                 rediscover jobs after a restart or when you are unsure what is running."
                    .to_string(),
                Self::schema::<JobListParams>(),
            )
            .annotate(ToolAnnotations::from_raw(
                Some("List background jobs".to_string()),
                Some(true),
                Some(false),
                Some(true),
                Some(false),
            )),
            Tool::new(
                JOB_OUTPUT_TOOL_NAME.to_string(),
                "Read a background job's output: the stream delta since the last read, followed \
                 by [status: ...]. Set wait: true to wait up to timeout_ms for it to settle \
                 (default 30000, max 600000). When the job has finished, the first read also \
                 carries its final output. Only one consumer sees each byte."
                    .to_string(),
                Self::schema::<JobOutputParams>(),
            )
            .annotate(ToolAnnotations::from_raw(
                Some("Read background job output".to_string()),
                Some(true),
                Some(false),
                Some(true),
                Some(false),
            )),
            Tool::new(
                JOB_KILL_TOOL_NAME.to_string(),
                "Request cancellation of a background job. The job settles as killed only when \
                 its work actually stops."
                    .to_string(),
                Self::schema::<JobKillParams>(),
            )
            .annotate(ToolAnnotations::from_raw(
                Some("Stop background job".to_string()),
                Some(false),
                Some(false),
                Some(false),
                Some(false),
            )),
        ]
    }

    fn job_view(
        session_id: &str,
        job_id: &str,
    ) -> Result<Option<crate::acp::custom_requests::BackgroundJobView>, String> {
        Ok(registry()
            .list(session_id)
            .into_iter()
            .find(|view| view.id == job_id))
    }

    async fn handle_output(params: JobOutputParams, session_id: &str) -> Result<String, String> {
        let view = Self::job_view(session_id, &params.job_id)?
            .ok_or_else(|| format!("Unknown background job: {}", params.job_id))?;

        if !params.wait || view.status != "running" && view.status != "stopping" {
            return Ok(Self::render_output(&params.job_id));
        }

        let timeout = params
            .timeout_ms
            .unwrap_or(DEFAULT_WAIT_TIMEOUT_MS)
            .min(MAX_WAIT_TIMEOUT_MS);
        let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout);
        loop {
            let status = registry()
                .view(&params.job_id)
                .map(|job| job.status)
                .unwrap_or_else(|| "unknown".to_string());
            if status != "running" && status != "stopping" {
                return Ok(Self::render_output(&params.job_id));
            }
            if tokio::time::Instant::now() >= deadline {
                return Ok(format!(
                    "(no new output)\n[status: {}, timed out after {}ms]",
                    status, timeout
                ));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn render_output(job_id: &str) -> String {
        let read = match registry().read_consuming(job_id) {
            Ok(read) => read,
            Err(error) => return format!("Error: {error}"),
        };
        let mut out = if read.text.is_empty() {
            "(no new output)".to_string()
        } else {
            read.text
        };
        if read.lossy {
            out = format!("[some output was dropped from memory]\n{out}");
        }
        let detail = read
            .view
            .detail
            .as_deref()
            .map(|detail| format!(", {detail}"))
            .unwrap_or_default();
        out.push_str(&format!("\n[status: {}{}]", read.view.status, detail));
        out
    }

    async fn handle_list(session_id: &str) -> String {
        let jobs = registry().list(session_id);
        if jobs.is_empty() {
            return "(no background jobs)".to_string();
        }
        jobs.iter()
            .map(format_job_line)
            .collect::<Vec<_>>()
            .join("\n")
    }

    async fn handle_kill(params: JobKillParams, session_id: &str) -> String {
        match registry().kill(session_id, &params.job_id, params.reason) {
            Ok(view) if view.status == "stopping" => {
                format!("requested cancellation of job {}", params.job_id)
            }
            Ok(view) => format!("job {} is already {}", params.job_id, view.status),
            Err(error) => format!("Error: {error}"),
        }
    }
}

#[async_trait]
impl PlatformExtension for BackgroundJobsClient {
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
        let value = arguments
            .map(serde_json::Value::Object)
            .unwrap_or(serde_json::Value::Object(Default::default()));
        let result = match name {
            JOB_LIST_TOOL_NAME => Ok(Self::handle_list(&ctx.session_id).await),
            JOB_OUTPUT_TOOL_NAME => match serde_json::from_value::<JobOutputParams>(value) {
                Ok(params) => Self::handle_output(params, &ctx.session_id).await,
                Err(error) => Err(format!("Failed to parse arguments: {error}")),
            },
            JOB_KILL_TOOL_NAME => match serde_json::from_value::<JobKillParams>(value) {
                Ok(params) => Ok(Self::handle_kill(params, &ctx.session_id).await),
                Err(error) => Err(format!("Failed to parse arguments: {error}")),
            },
            _ => Err(format!("Unknown tool: {name}")),
        };
        match result {
            Ok(text) => Ok(CallToolResult::success(vec![text_block(text)])),
            Err(error) => Ok(CallToolResult::error(vec![text_block(format!(
                "Error: {error}"
            ))])),
        }
    }

    fn get_info(&self) -> Option<&InitializeResult> {
        Some(&self.info)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_are_namespaced_by_extension_name() {
        let names: Vec<_> = BackgroundJobsClient::get_tools()
            .into_iter()
            .map(|tool| tool.name.to_string())
            .collect();
        assert_eq!(names, vec!["job_list", "job_output", "job_kill"]);
    }
}
