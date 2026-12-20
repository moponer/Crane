//! In-process registry for background jobs started during a session.
//!
//! A background job is the durable handle for work the model should not have to
//! wait on: a shell command started with `run_in_background`, or a foreground
//! command promoted after its timeout. The registry owns identity, lifecycle,
//! the bounded output ring and the model-facing read cursor. Producers own the
//! process (or other resource) itself.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::acp::custom_requests::BackgroundJobView;
use crate::config::paths::Paths;
use crate::conversation::message::{Message, SystemNotificationType};
use crate::session::SessionManager;

pub const MAX_CONCURRENT_PER_SESSION: usize = 10;
pub const MAX_RETAINED_JOBS_PER_SESSION: usize = 100;
pub const OUTPUT_RETAIN_BYTES: usize = 256 * 1024;
pub const SETTLED_RETAIN_BYTES: usize = 16 * 1024;
const OUTPUT_PREVIEW_BYTES: usize = 8 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackgroundJobStatus {
    Running,
    Stopping,
    Completed,
    Killed,
    Failed,
}

impl BackgroundJobStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Stopping => "stopping",
            Self::Completed => "completed",
            Self::Killed => "killed",
            Self::Failed => "failed",
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Killed | Self::Failed)
    }
}

#[derive(Clone, Debug)]
pub struct BackgroundJobChunk {
    pub at: u64,
    pub text: String,
    pub channel: Option<String>,
}

#[derive(Clone, Debug)]
pub struct BackgroundJobRead {
    pub text: String,
    pub lossy: bool,
    pub view: BackgroundJobView,
}

#[derive(Clone, Debug)]
pub struct BackgroundJobSpec {
    pub session_id: String,
    pub kind: String,
    pub label: String,
}

struct JobRecord {
    id: String,
    session_id: String,
    kind: String,
    label: String,
    status: BackgroundJobStatus,
    progress: Option<String>,
    detail: Option<String>,
    exit_code: Option<i32>,
    started_at: i64,
    finished_at: Option<i64>,
    chunks: VecDeque<BackgroundJobChunk>,
    total: u64,
    earliest: u64,
    cancel: Option<CancellationToken>,
    kill_reason: Option<String>,
    completion_notified: bool,
}

impl JobRecord {
    fn view(&self) -> BackgroundJobView {
        let mut text = String::new();
        for chunk in &self.chunks {
            text.push_str(&chunk.text);
        }
        if text.len() > OUTPUT_PREVIEW_BYTES {
            let mut start = text.len() - OUTPUT_PREVIEW_BYTES;
            while start < text.len() && !text.is_char_boundary(start) {
                start += 1;
            }
            text = text.split_off(start);
        }
        BackgroundJobView {
            id: self.id.clone(),
            kind: self.kind.clone(),
            label: self.label.clone(),
            status: self.status.as_str().to_string(),
            progress: self.progress.clone(),
            detail: self.detail.clone(),
            exit_code: self.exit_code,
            started_at: self.started_at,
            finished_at: self.finished_at,
            output_total: self.total,
            output_preview: text,
        }
    }

    fn enforce_retention(&mut self, limit: usize) {
        while self.total.saturating_sub(self.earliest) > limit as u64 {
            let Some(front) = self.chunks.pop_front() else {
                break;
            };
            self.earliest = front.at + front.text.len() as u64;
        }
        if self.chunks.is_empty() {
            self.earliest = self.total;
        } else if let Some(front) = self.chunks.front() {
            self.earliest = front.at;
        }
    }
}

struct RegistryInner {
    jobs: HashMap<String, JobRecord>,
    order: Vec<String>,
    model_cursors: HashMap<String, u64>,
}

pub struct BackgroundJobRegistry {
    inner: Mutex<RegistryInner>,
    revision: AtomicU64,
}

static REGISTRY: OnceLock<BackgroundJobRegistry> = OnceLock::new();
static NOTIFY_SESSION_MANAGER: OnceLock<Arc<SessionManager>> = OnceLock::new();

pub fn registry() -> &'static BackgroundJobRegistry {
    REGISTRY.get_or_init(BackgroundJobRegistry::load_from_disk)
}

/// Record the session manager used to attach background job completion notices
/// to the owning session's conversation.
pub fn set_session_manager(session_manager: Arc<SessionManager>) {
    let _ = NOTIFY_SESSION_MANAGER.set(session_manager);
}

/// Append a one-line completion notice to the owner session so the model can
/// see it on its next turn (and the conversation keeps a durable record).
pub async fn notify_job_finished(session_id: &str, view: &BackgroundJobView) {
    if !registry().mark_completion_notified(&view.id) {
        return;
    }
    let Some(session_manager) = NOTIFY_SESSION_MANAGER.get() else {
        return;
    };
    let detail = view
        .detail
        .as_deref()
        .map(|detail| format!(", {detail}"))
        .unwrap_or_default();
    let output = if view.output_preview.trim().is_empty() {
        "(no output)".to_string()
    } else {
        view.output_preview.clone()
    };
    let text = format!(
        "background job {} ({}: {}) finished [status: {}{}]. Output:\n{}",
        view.id, view.kind, view.label, view.status, detail, output
    );
    let message =
        Message::assistant().with_system_notification(SystemNotificationType::InlineMessage, text);
    let _ = session_manager.add_message(session_id, &message).await;
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

impl Default for BackgroundJobRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl BackgroundJobRegistry {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(RegistryInner {
                jobs: HashMap::new(),
                order: Vec::new(),
                model_cursors: HashMap::new(),
            }),
            revision: AtomicU64::new(0),
        }
    }

    fn persistence_file() -> Option<PathBuf> {
        if cfg!(test) {
            return None;
        }
        Some(Paths::data_dir().join("background_jobs.json"))
    }

    fn load_from_disk() -> Self {
        let registry = Self::new();
        let Some(path) = Self::persistence_file() else {
            return registry;
        };
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(_) => return registry,
        };
        let persisted: Vec<PersistedBackgroundJob> = match serde_json::from_slice(&bytes) {
            Ok(persisted) => persisted,
            Err(error) => {
                tracing::warn!(%error, "failed to read background_jobs.json");
                return registry;
            }
        };
        let mut inner = registry
            .inner
            .lock()
            .expect("background job registry poisoned");
        for entry in persisted {
            let view = entry.view;
            let status = match view.status.as_str() {
                "completed" => BackgroundJobStatus::Completed,
                "killed" => BackgroundJobStatus::Killed,
                "failed" => BackgroundJobStatus::Failed,
                _ => {
                    // A live job cannot survive the process that owned its
                    // process. Keep the record so the session still sees it.
                    BackgroundJobStatus::Failed
                }
            };
            let detail = if status == BackgroundJobStatus::Failed && view.status != "failed" {
                Some("interrupted: engine restarted before the job settled".to_string())
            } else {
                view.detail.clone()
            };
            let mut chunks = VecDeque::new();
            if !view.output_preview.is_empty() {
                chunks.push_back(BackgroundJobChunk {
                    at: 0,
                    text: view.output_preview.clone(),
                    channel: None,
                });
            }
            let record = JobRecord {
                id: view.id.clone(),
                session_id: entry.session_id,
                kind: view.kind.clone(),
                label: view.label.clone(),
                status,
                progress: None,
                detail,
                exit_code: view.exit_code,
                started_at: view.started_at,
                finished_at: view.finished_at.or_else(|| Some(now_ms())),
                chunks,
                total: view.output_total,
                earliest: 0,
                cancel: None,
                kill_reason: None,
                completion_notified: true,
            };
            inner.order.push(record.id.clone());
            inner.jobs.insert(record.id.clone(), record);
        }
        drop(inner);
        registry
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::Relaxed)
    }

    fn bump(&self) {
        self.revision.fetch_add(1, Ordering::Relaxed);
    }

    fn persist_inner(&self, inner: &RegistryInner) {
        let Some(path) = Self::persistence_file() else {
            return;
        };
        let entries: Vec<PersistedBackgroundJob> = inner
            .order
            .iter()
            .filter_map(|id| inner.jobs.get(id))
            .map(|job| PersistedBackgroundJob {
                session_id: job.session_id.clone(),
                view: job.view(),
            })
            .collect();
        let Ok(bytes) = serde_json::to_vec(&entries) else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, &bytes).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }

    /// Create a live record and return its id plus the cancellation token the
    /// producer must observe. The caller is expected to call `settle` exactly
    /// once when its work ends.
    pub fn register(&self, spec: BackgroundJobSpec) -> Result<(String, CancellationToken), String> {
        let session_id = spec.session_id.clone();
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let active = inner
            .jobs
            .values()
            .filter(|job| job.session_id == session_id && !job.status.is_terminal())
            .count();
        if active >= MAX_CONCURRENT_PER_SESSION {
            return Err(format!(
                "Too many background jobs for this session (max {MAX_CONCURRENT_PER_SESSION})"
            ));
        }

        let id = format!(
            "{}-{}",
            spec.kind,
            &uuid::Uuid::new_v4().simple().to_string()[..16]
        );
        let cancel = CancellationToken::new();
        inner.jobs.insert(
            id.clone(),
            JobRecord {
                id: id.clone(),
                session_id: session_id.clone(),
                kind: spec.kind,
                label: spec.label,
                status: BackgroundJobStatus::Running,
                progress: None,
                detail: None,
                exit_code: None,
                started_at: now_ms(),
                finished_at: None,
                chunks: VecDeque::new(),
                total: 0,
                earliest: 0,
                cancel: Some(cancel.clone()),
                kill_reason: None,
                completion_notified: false,
            },
        );
        inner.order.push(id.clone());
        self.prune_session(&mut inner, &session_id);
        self.bump();
        self.persist_inner(&inner);
        Ok((id, cancel))
    }

    fn prune_session(&self, inner: &mut RegistryInner, session_id: &str) {
        let mut count = inner
            .jobs
            .values()
            .filter(|job| job.session_id == session_id)
            .count();
        while count > MAX_RETAINED_JOBS_PER_SESSION {
            let victim = inner
                .order
                .iter()
                .find(|id| {
                    inner
                        .jobs
                        .get(*id)
                        .is_some_and(|job| job.session_id == session_id && job.status.is_terminal())
                })
                .cloned();
            let Some(victim) = victim else {
                break;
            };
            inner.jobs.remove(&victim);
            inner.model_cursors.remove(&victim);
            inner.order.retain(|id| id != &victim);
            count -= 1;
        }
    }

    pub fn append(&self, id: &str, text: &str, channel: Option<&str>) {
        if text.is_empty() {
            return;
        }
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let Some(job) = inner.jobs.get_mut(id) else {
            return;
        };
        let at = job.total;
        job.total += text.len() as u64;
        job.chunks.push_back(BackgroundJobChunk {
            at,
            text: text.to_string(),
            channel: channel.map(str::to_string),
        });
        job.enforce_retention(OUTPUT_RETAIN_BYTES);
        self.bump();
    }

    pub fn update_progress(&self, id: &str, line: Option<&str>) {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        if let Some(job) = inner.jobs.get_mut(id) {
            if !job.status.is_terminal() {
                job.progress = line.map(str::to_string);
                self.bump();
            }
        }
    }

    pub fn settle(
        &self,
        id: &str,
        status: BackgroundJobStatus,
        detail: Option<String>,
        exit_code: Option<i32>,
    ) -> Option<BackgroundJobView> {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let job = inner.jobs.get_mut(id)?;
        if job.status.is_terminal() {
            return None;
        }
        job.status = status;
        job.detail = match (job.kill_reason.clone(), detail) {
            (Some(reason), Some(detail)) if !detail.is_empty() => {
                Some(format!("{reason}; {detail}"))
            }
            (Some(reason), _) => Some(reason),
            (None, detail) => detail,
        };
        job.exit_code = exit_code;
        job.finished_at = Some(now_ms());
        job.progress = None;
        job.cancel = None;
        job.enforce_retention(SETTLED_RETAIN_BYTES);
        let view = job.view();
        self.persist_inner(&inner);
        self.bump();
        Some(view)
    }

    /// Request cancellation. Returns the view after marking it `stopping` (or
    /// the terminal view when the job already finished). Repeats are allowed.
    pub fn kill(
        &self,
        session_id: &str,
        id: &str,
        reason: Option<String>,
    ) -> Result<BackgroundJobView, String> {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let Some(job) = inner.jobs.get_mut(id) else {
            return Err(format!("Unknown background job: {id}"));
        };
        if job.session_id != session_id {
            return Err(format!(
                "Background job is not visible to this session: {id}"
            ));
        }
        if job.status.is_terminal() {
            return Ok(job.view());
        }
        if job.kill_reason.is_none() {
            job.kill_reason = Some(
                reason
                    .filter(|reason| !reason.trim().is_empty())
                    .unwrap_or_else(|| "cancelled by the user".to_string()),
            );
        }
        job.status = BackgroundJobStatus::Stopping;
        let cancel = job.cancel.clone();
        drop(inner);
        if let Some(cancel) = cancel {
            cancel.cancel();
        }
        let inner = self.inner.lock().expect("background job registry poisoned");
        let view = inner.jobs.get(id).expect("job still registered").view();
        self.persist_inner(&inner);
        self.bump();
        Ok(view)
    }

    /// Cancel every live job that belongs to a session that is being released
    /// (session closed, deleted, or evicted). Without this an owner that goes
    /// away would leave its child process running.
    pub fn cancel_session_jobs(&self, session_id: &str) -> usize {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let mut tokens = Vec::new();
        for job in inner.jobs.values_mut() {
            if job.session_id == session_id && !job.status.is_terminal() {
                job.status = BackgroundJobStatus::Stopping;
                if job.kill_reason.is_none() {
                    job.kill_reason = Some("owner session closed".to_string());
                }
                if let Some(token) = job.cancel.clone() {
                    tokens.push(token);
                }
            }
        }
        if !tokens.is_empty() {
            self.persist_inner(&inner);
            self.bump();
        }
        drop(inner);
        for token in &tokens {
            token.cancel();
        }
        tokens.len()
    }

    /// Cancel every live job. Used when the owning engine shuts down.
    pub fn cancel_all_jobs(&self, reason: &str) -> usize {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let mut tokens = Vec::new();
        for job in inner.jobs.values_mut() {
            if !job.status.is_terminal() {
                job.status = BackgroundJobStatus::Stopping;
                if job.kill_reason.is_none() {
                    job.kill_reason = Some(reason.to_string());
                }
                if let Some(token) = job.cancel.clone() {
                    tokens.push(token);
                }
            }
        }
        if !tokens.is_empty() {
            self.persist_inner(&inner);
            self.bump();
        }
        drop(inner);
        for token in &tokens {
            token.cancel();
        }
        tokens.len()
    }

    /// Drop every record for a session that is being deleted. Called after
    /// cancellation so stale rows do not stay in the registry or the JSON file.
    pub fn remove_session_jobs(&self, session_id: &str) -> usize {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let ids: Vec<String> = inner
            .order
            .iter()
            .filter(|id| {
                inner
                    .jobs
                    .get(*id)
                    .is_some_and(|job| job.session_id == session_id)
            })
            .cloned()
            .collect();
        for id in &ids {
            inner.jobs.remove(id);
            inner.model_cursors.remove(id);
        }
        inner.order.retain(|id| !ids.contains(id));
        if !ids.is_empty() {
            self.persist_inner(&inner);
            self.bump();
        }
        ids.len()
    }

    pub fn list(&self, session_id: &str) -> Vec<BackgroundJobView> {
        let inner = self.inner.lock().expect("background job registry poisoned");
        inner
            .order
            .iter()
            .filter_map(|id| inner.jobs.get(id))
            .filter(|job| job.session_id == session_id)
            .map(JobRecord::view)
            .collect()
    }

    pub fn view(&self, id: &str) -> Option<BackgroundJobView> {
        let inner = self.inner.lock().expect("background job registry poisoned");
        inner.jobs.get(id).map(JobRecord::view)
    }

    /// Every job grouped by session, in registration order. Used by the ACP
    /// push notifier; polling clients can still call the list request.
    pub fn snapshot_by_session(&self) -> Vec<(String, Vec<BackgroundJobView>)> {
        let inner = self.inner.lock().expect("background job registry poisoned");
        let mut groups: Vec<(String, Vec<BackgroundJobView>)> = Vec::new();
        for id in &inner.order {
            let Some(job) = inner.jobs.get(id) else {
                continue;
            };
            match groups
                .iter_mut()
                .find(|(session_id, _)| *session_id == job.session_id)
            {
                Some((_, views)) => views.push(job.view()),
                None => groups.push((job.session_id.clone(), vec![job.view()])),
            }
        }
        groups
    }

    /// Consume the model-facing cursor for one job. The first read after a
    /// (re)connection sees the whole retained ring; subsequent reads return
    /// only what was appended since.
    pub fn read_consuming(&self, id: &str) -> Result<BackgroundJobRead, String> {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        let cursor = *inner.model_cursors.get(id).unwrap_or(&0);
        let Some(job) = inner.jobs.get(id) else {
            return Err(format!("Unknown background job: {id}"));
        };
        let lossy = cursor < job.earliest;
        let mut text = String::new();
        for chunk in job.chunks.iter() {
            if chunk.at + chunk.text.len() as u64 > cursor {
                text.push_str(&chunk.text);
            }
        }
        let view = job.view();
        let total = job.total;
        inner.model_cursors.insert(id.to_string(), total);
        Ok(BackgroundJobRead { text, lossy, view })
    }

    /// Mark the completion notice as already handed to the model.
    pub fn mark_completion_notified(&self, id: &str) -> bool {
        let mut inner = self.inner.lock().expect("background job registry poisoned");
        match inner.jobs.get_mut(id) {
            Some(job) if !job.completion_notified => {
                job.completion_notified = true;
                true
            }
            _ => false,
        }
    }

    pub fn completion_notified(&self, id: &str) -> bool {
        let inner = self.inner.lock().expect("background job registry poisoned");
        inner
            .jobs
            .get(id)
            .is_some_and(|job| job.completion_notified)
    }
}

#[derive(Serialize, Deserialize)]
struct PersistedBackgroundJob {
    session_id: String,
    view: BackgroundJobView,
}

/// Text shown by the model-facing `job_list` tool.
pub fn format_job_line(view: &BackgroundJobView) -> String {
    let suffix = view
        .detail
        .as_deref()
        .map(|detail| format!(" ({detail})"))
        .or_else(|| {
            view.progress
                .as_deref()
                .map(|progress| format!(" ({progress})"))
        })
        .unwrap_or_default();
    format!(
        "{} [{}] {} — {}{}",
        view.id, view.kind, view.status, view.label, suffix
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(session: &str, label: &str) -> BackgroundJobSpec {
        BackgroundJobSpec {
            session_id: session.to_string(),
            kind: "shell".to_string(),
            label: label.to_string(),
        }
    }

    #[test]
    fn register_and_settle_go_through_running_to_completed() {
        let registry = BackgroundJobRegistry::new();
        let (id, cancel) = registry.register(spec("s1", "sleep 30")).unwrap();
        assert!(id.starts_with("shell-"));
        assert_eq!(registry.list("s1")[0].status, "running");

        registry.append(&id, "hello\n", Some("stdout"));
        assert_eq!(registry.read_consuming(&id).unwrap().text, "hello\n");
        assert_eq!(registry.read_consuming(&id).unwrap().text, "");

        let view = registry
            .settle(
                &id,
                BackgroundJobStatus::Completed,
                Some("exit code: 0".into()),
                Some(0),
            )
            .unwrap();
        assert_eq!(view.status, "completed");
        assert_eq!(view.finished_at.is_some(), true);
        assert!(!cancel.is_cancelled());
        assert!(registry
            .settle(&id, BackgroundJobStatus::Failed, None, None)
            .is_none());
    }

    #[test]
    fn kill_marks_stopping_and_cancels_the_token() {
        let registry = BackgroundJobRegistry::new();
        let (id, cancel) = registry.register(spec("s1", "sleep 30")).unwrap();
        let view = registry.kill("s1", &id, None).unwrap();
        assert_eq!(view.status, "stopping");
        assert!(cancel.is_cancelled());
        let view = registry
            .settle(
                &id,
                BackgroundJobStatus::Killed,
                Some("killed".into()),
                None,
            )
            .unwrap();
        assert_eq!(view.status, "killed");
        assert_eq!(
            view.detail.as_deref(),
            Some("cancelled by the user; killed")
        );
    }

    #[test]
    fn kill_checks_session_ownership() {
        let registry = BackgroundJobRegistry::new();
        let (id, _) = registry.register(spec("s1", "x")).unwrap();
        assert!(registry.kill("other", &id, None).is_err());
    }

    #[test]
    fn concurrent_limit_is_per_session() {
        let registry = BackgroundJobRegistry::new();
        for _ in 0..MAX_CONCURRENT_PER_SESSION {
            registry.register(spec("s1", "x")).unwrap();
        }
        assert!(registry.register(spec("s1", "x")).is_err());
        assert!(registry.register(spec("s2", "x")).is_ok());
    }

    #[test]
    fn output_ring_is_bounded_and_read_cursor_marks_loss() {
        let registry = BackgroundJobRegistry::new();
        let (id, _) = registry.register(spec("s1", "x")).unwrap();
        registry.append(&id, &"a".repeat(OUTPUT_RETAIN_BYTES + 100), None);
        let view = registry.view(&id).unwrap();
        assert!(view.output_total as usize == OUTPUT_RETAIN_BYTES + 100);
        assert!(view.output_preview.len() <= OUTPUT_PREVIEW_BYTES);
        let read = registry.read_consuming(&id).unwrap();
        assert!(read.lossy);
        assert!(read.text.len() <= OUTPUT_RETAIN_BYTES);
    }

    #[test]
    fn cancel_session_jobs_stops_only_that_sessions_jobs() {
        let registry = BackgroundJobRegistry::new();
        let (id1, cancel1) = registry.register(spec("s1", "one")).unwrap();
        let (id2, cancel2) = registry.register(spec("s2", "two")).unwrap();

        assert_eq!(registry.cancel_session_jobs("s1"), 1);
        assert!(cancel1.is_cancelled());
        assert!(!cancel2.is_cancelled());
        assert_eq!(registry.view(&id1).unwrap().status, "stopping");
        assert_eq!(registry.view(&id2).unwrap().status, "running");
        let settled = registry
            .settle(
                &id1,
                BackgroundJobStatus::Killed,
                Some("killed".into()),
                None,
            )
            .unwrap();
        assert_eq!(
            settled.detail.as_deref(),
            Some("owner session closed; killed")
        );
    }

    #[test]
    fn completed_job_records_are_pruned_per_session() {
        let registry = BackgroundJobRegistry::new();
        for _ in 0..MAX_RETAINED_JOBS_PER_SESSION + 2 {
            let (id, _) = registry.register(spec("s1", "x")).unwrap();
            registry.settle(
                &id,
                BackgroundJobStatus::Completed,
                Some("exit code: 0".into()),
                Some(0),
            );
        }
        assert_eq!(registry.list("s1").len(), MAX_RETAINED_JOBS_PER_SESSION);
    }

    #[test]
    fn remove_session_jobs_drops_only_that_session() {
        let registry = BackgroundJobRegistry::new();
        registry.register(spec("s1", "one")).unwrap();
        registry.register(spec("s2", "two")).unwrap();
        assert_eq!(registry.remove_session_jobs("s1"), 1);
        assert!(registry.list("s1").is_empty());
        assert_eq!(registry.list("s2").len(), 1);
    }
}
