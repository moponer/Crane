use super::*;

use crate::agents::background_jobs::registry;

impl AcpConnection {
    pub(super) async fn on_list_background_jobs(
        &self,
        req: ListBackgroundJobsRequest,
    ) -> Result<ListBackgroundJobsResponse, agent_client_protocol::Error> {
        let session_id = req.session_id.trim();
        if session_id.is_empty() {
            return Err(
                agent_client_protocol::Error::invalid_params().data("sessionId cannot be empty")
            );
        }
        Ok(ListBackgroundJobsResponse {
            jobs: registry().list(session_id),
        })
    }

    pub(super) async fn on_kill_background_job(
        &self,
        req: BackgroundJobKillRequest,
    ) -> Result<BackgroundJobKillResponse, agent_client_protocol::Error> {
        match registry().kill(&req.session_id, &req.job_id, req.reason) {
            Ok(job) => Ok(BackgroundJobKillResponse { job }),
            Err(message) => Err(agent_client_protocol::Error::invalid_params().data(message)),
        }
    }

    pub(super) async fn on_list_all_background_jobs(
        &self,
        _req: ListAllBackgroundJobsRequest,
    ) -> Result<ListAllBackgroundJobsResponse, agent_client_protocol::Error> {
        Ok(ListAllBackgroundJobsResponse {
            sessions: registry()
                .snapshot_by_session()
                .into_iter()
                .map(|(session_id, jobs)| BackgroundJobSessionView { session_id, jobs })
                .collect(),
        })
    }

    /// Forward background-job roster changes to the client as
    /// `_goose/unstable/session/update` notifications. One forwarder per
    /// connection; it watches the registry revision so every mutation (from
    /// tools or from the web client's kill) reaches the UI without polling.
    pub(super) async fn start_background_job_forwarder(
        self: &Arc<Self>,
        cx: &ConnectionTo<Client>,
    ) {
        let weak = Arc::downgrade(self);
        let cx = cx.clone();
        tokio::spawn(async move {
            let mut last = registry().revision();
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                let Some(connection) = weak.upgrade() else {
                    break;
                };
                let current = registry().revision();
                if current == last {
                    continue;
                }
                last = current;
                for (session_id, jobs) in registry().snapshot_by_session() {
                    if let Err(error) = cx.send_notification(GooseSessionNotification {
                        session_id: session_id.clone(),
                        update: GooseSessionUpdate::BackgroundJobUpdate(BackgroundJobUpdate {
                            jobs,
                        }),
                    }) {
                        warn!(
                            session_id = %session_id,
                            %error,
                            "Failed to forward background job update"
                        );
                    }
                }
                drop(connection);
            }
        });
    }
}
