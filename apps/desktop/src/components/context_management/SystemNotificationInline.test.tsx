import { render, screen } from '@testing-library/react';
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
});
