import { render, screen } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { describe, expect, it } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { SystemNotificationInline } from './SystemNotificationInline';

function renderNotification(message: string) {
  return render(
    <SystemNotificationInline
      notification={{ notificationType: 'inlineMessage', msg: message }}
    />,
    { wrapper: IntlTestWrapper }
  );
}

describe('SystemNotificationInline', () => {
  it('renders compaction completion as a visible separator', () => {
    renderNotification('Compaction complete');

    const separator = screen.getByTestId('compaction-divider');
    expect(separator).toHaveAttribute('role', 'separator');
    expect(separator).toHaveTextContent('Compaction complete');
  });

  it('keeps auto-compaction progress as inline text', () => {
    renderNotification(
      'Exceeded auto-compact threshold of 160k tokens. Performing auto-compaction…'
    );

    expect(screen.queryByTestId('compaction-divider')).not.toBeInTheDocument();
    expect(screen.getByText(/Exceeded auto-compact threshold/)).toBeInTheDocument();
  });

  it('localizes the post-compaction archive notice', () => {
    render(
      <SystemNotificationInline
        notification={{
          notificationType: 'inlineMessage',
          msg: 'Context compacted — earlier messages archived',
        }}
      />,
      {
        wrapper: ({ children }) => (
          <IntlProvider
            locale="zh-CN"
            messages={{ 'systemNotification.contextCompacted': '上下文已压缩 — 较早的消息已归档' }}
          >
            {children}
          </IntlProvider>
        ),
      }
    );

    expect(screen.getByText('上下文已压缩 — 较早的消息已归档')).toBeInTheDocument();
    expect(screen.queryByText('Context compacted — earlier messages archived')).not.toBeInTheDocument();
  });
});
