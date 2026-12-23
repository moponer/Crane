import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../i18n/test-utils';
import BackgroundJobsPanel from './BackgroundJobsPanel';
import { acpKillBackgroundJob, acpListBackgroundJobs } from '../acp/backgroundJobs';

vi.mock('../acp/backgroundJobs', () => ({
  acpListBackgroundJobs: vi.fn(),
  acpKillBackgroundJob: vi.fn(),
}));

const listMock = vi.mocked(acpListBackgroundJobs);
const killMock = vi.mocked(acpKillBackgroundJob);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BackgroundJobsPanel', () => {
  it('renders nothing while the session has no background jobs', async () => {
    listMock.mockResolvedValue([]);
    const { container } = render(<BackgroundJobsPanel sessionId="s1" />, {
      wrapper: IntlTestWrapper,
    });
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows only an icon button and opens the job card on click', async () => {
    listMock.mockResolvedValue([
      {
        id: 'shell-abc',
        kind: 'shell',
        label: 'sleep 30',
        status: 'running',
        startedAt: Date.now(),
        outputTotal: 5,
        outputPreview: 'hello',
      },
    ]);
    killMock.mockResolvedValue({
      id: 'shell-abc',
      kind: 'shell',
      label: 'sleep 30',
      status: 'stopping',
      startedAt: Date.now(),
      outputTotal: 5,
      outputPreview: 'hello',
    });

    render(<BackgroundJobsPanel sessionId="s1" />, { wrapper: IntlTestWrapper });

    const trigger = await screen.findByRole('button', { name: 'Background jobs' });
    // The card is not inline until asked for.
    expect(screen.queryByText('1 running')).not.toBeInTheDocument();
    fireEvent.click(trigger);

    await screen.findByText('1 running');
    expect(screen.getByText('1 running')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show output' }));
    expect(screen.getByText('hello')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(killMock).toHaveBeenCalledWith('s1', 'shell-abc'));
  });
});
