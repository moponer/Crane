//! Adds hint files from directories the model's tool calls have touched.
//!
//! The blocks are emitted as a trailing message (see [`subdir_hints_event`])
//! instead of system-prompt extras, so a newly discovered hint directory
//! never invalidates the request prefix cache.

use std::collections::HashSet;
use std::path::PathBuf;

use anyhow::Result;
use async_trait::async_trait;

use crate::agents::state_machine::{GooseEffect, Operation};
use crate::conversation::message::{Message, MessageContent, MessageMetadata};
use crate::conversation::Conversation;
use crate::hints::load_hints::parse_subdir_hint_dirs;
use crate::hints::load_hints::SubdirectoryHintTracker;
use crate::session::Session;

pub const SUBDIR_HINTS_KEY_PREFIX: &str = "subdir_hints:";

pub struct SubdirectoryHintOperation;

#[async_trait]
impl Operation<Session, GooseEffect> for SubdirectoryHintOperation {
    fn name(&self) -> &'static str {
        "subdirectory_hints"
    }

    async fn prompt_parts(
        &self,
        session: &Session,
        conversation: &Conversation,
    ) -> Result<Vec<(String, String)>> {
        let existing_hint_dirs = emitted_hint_dirs(conversation);
        let mut hints = SubdirectoryHintTracker::with_existing_hint_dirs(existing_hint_dirs);
        for message in conversation
            .messages()
            .iter()
            .filter(|message| message.is_agent_visible())
        {
            for content in &message.content {
                if let MessageContent::ToolRequest(request) = content {
                    if let Ok(tool_call) = &request.tool_call {
                        hints.record_tool_arguments(&tool_call.arguments, &session.working_dir);
                    }
                }
            }
        }
        Ok(hints.load_new_hints(&session.working_dir))
    }
}

/// Directories whose hint blocks already live in the conversation as
/// [`subdir_hints_event`] messages.
pub(crate) fn emitted_hint_dirs(conversation: &Conversation) -> HashSet<PathBuf> {
    conversation
        .messages()
        .iter()
        .filter(|message| message.is_subdir_hints())
        .flat_map(|message| parse_subdir_hint_dirs(&message.as_concat_text()))
        .collect()
}

/// Splits subdirectory hint parts out of the collected prompt parts.
pub(crate) fn split_subdir_hint_parts(
    prompt_parts: Vec<(String, String)>,
) -> (Vec<(String, String)>, Vec<(String, String)>) {
    let mut rest = Vec::with_capacity(prompt_parts.len());
    let mut hints = Vec::new();
    for (key, value) in prompt_parts {
        if key.starts_with(SUBDIR_HINTS_KEY_PREFIX) {
            hints.push((key, value));
        } else {
            rest.push((key, value));
        }
    }
    (rest, hints)
}

/// Renders the hint blocks as one agent-only user message appended to the end
/// of the request, marked with `subdir_hints` metadata.
pub(crate) fn subdir_hints_event(hint_parts: &[(String, String)]) -> Option<Message> {
    if hint_parts.is_empty() {
        return None;
    }
    let body = hint_parts
        .iter()
        .map(|(_, text)| text.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    Some(
        Message::user()
            .with_text(format!(
                "# Subdirectory hints\n\
                 Instructions from hint files in directories this session has touched.\n\n\
                 {body}"
            ))
            .with_metadata(MessageMetadata::agent_only().with_subdir_hints()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversation::Conversation;
    use crate::hints::load_hints::format_subdir_hint_block;
    use std::path::Path;

    fn hint_message(dir: &str) -> Message {
        Message::user()
            .with_text(format_subdir_hint_block(Path::new(dir), "hint content"))
            .with_metadata(MessageMetadata::agent_only().with_subdir_hints())
    }

    #[test]
    fn split_separates_subdir_hint_parts() {
        let parts = vec![
            ("extensions".to_string(), "header".to_string()),
            ("subdir_hints:C:\\wd\\common".to_string(), "hints".to_string()),
            ("hints".to_string(), "project hints".to_string()),
        ];
        let (rest, hints) = split_subdir_hint_parts(parts);
        let rest_keys: Vec<&str> = rest.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(rest_keys, ["extensions", "hints"]);
        assert_eq!(hints.len(), 1);
        assert_eq!(hints[0].0, "subdir_hints:C:\\wd\\common");
    }

    #[test]
    fn hints_event_marks_and_wraps_blocks() {
        assert!(subdir_hints_event(&[]).is_none());
        let event =
            subdir_hints_event(&[("subdir_hints:d".to_string(), "block text".to_string())])
                .unwrap();
        assert!(event.is_subdir_hints());
        assert!(!event.is_user_visible());
        assert!(event.is_agent_visible());
        assert!(!event.is_turn_context());
        let text = event.as_concat_text();
        assert!(text.contains("# Subdirectory hints"));
        assert!(text.contains("block text"));
    }

    #[test]
    fn emitted_hint_dirs_read_back_from_history() {
        let messages = vec![
            Message::user().with_text("real prompt"),
            hint_message(r"C:\wd\common"),
        ];
        let conversation = Conversation::new_unvalidated(messages);
        assert_eq!(
            emitted_hint_dirs(&conversation),
            HashSet::from([PathBuf::from(r"C:\wd\common")])
        );
    }

    #[test]
    fn emitted_hint_dirs_ignore_plain_user_text() {
        // Text that merely quotes the heading outside a hint message must not
        // count as coverage.
        let messages = vec![Message::user()
            .with_text(format_subdir_hint_block(Path::new(r"C:\wd\quoted"), "text"))];
        let conversation = Conversation::new_unvalidated(messages);
        assert!(emitted_hint_dirs(&conversation).is_empty());
    }
}
