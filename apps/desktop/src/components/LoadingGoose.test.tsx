import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { IntlTestWrapper } from '../i18n/test-utils';
import LoadingGoose from './LoadingGoose';
import { ChatState } from '../types/chatState';

describe('LoadingGoose', () => {
  it('localizes the engine compaction progress text', () => {
    render(<LoadingGoose message="Compacting the conversation..." chatState={ChatState.Thinking} />, {
      wrapper: IntlTestWrapper,
    });

    expect(screen.getByTestId('loading-indicator')).toHaveTextContent(
      'Crane is compacting the conversation...'
    );
  });

  it('keeps unknown progress text as is', () => {
    render(<LoadingGoose message="Still working" chatState={ChatState.Thinking} />, {
      wrapper: IntlTestWrapper,
    });

    expect(screen.getByTestId('loading-indicator')).toHaveTextContent('Still working');
  });
});
