import type { BackgroundJobSessionView, BackgroundJobView } from '@aaif/goose-acp-client';
import { getAcpClient } from './acpConnection';

export async function acpListBackgroundJobs(sessionId: string): Promise<BackgroundJobView[]> {
  const client = await getAcpClient();
  const response = await client.goose.backgroundJobsList_unstable({ sessionId });
  return response.jobs;
}

export async function acpKillBackgroundJob(
  sessionId: string,
  jobId: string,
  reason?: string
): Promise<BackgroundJobView> {
  const client = await getAcpClient();
  const response = await client.goose.backgroundJobsKill_unstable({
    sessionId,
    jobId,
    ...(reason ? { reason } : {}),
  });
  return response.job;
}

export async function acpListAllBackgroundJobs(): Promise<BackgroundJobSessionView[]> {
  const client = await getAcpClient();
  const response = await client.goose.backgroundJobsListAll_unstable({});
  return response.sessions;
}
