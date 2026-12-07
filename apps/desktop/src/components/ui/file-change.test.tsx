import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FileChangeCard } from './file-change';

describe('FileChangeCard', () => {
  it('preserves line breaks in tool errors', () => {
    const error = [
      'No match found for the specified text.',
      '',
      'Did you mean:',
      '```',
      '# 事故警示教育培训文档',
      '```',
    ].join('\n');

    render(<FileChangeCard path="事故警示教育培训文档.md" before="" after="" error={error} />);

    const alert = screen.getByRole('alert');
    expect(alert.tagName).toBe('PRE');
    expect(alert).toHaveClass('whitespace-pre-wrap');
    expect(alert.textContent).toBe(error);
  });
});
