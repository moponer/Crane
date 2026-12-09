import { describe, it, expect } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import { CommandOutput } from './command-output';
import { IntlTestWrapper } from '../../i18n/test-utils';

const renderWithIntl = (ui: React.ReactElement) => render(ui, { wrapper: IntlTestWrapper });

describe('CommandOutput', () => {
  it('collapses long output and toggles by button or double-click', () => {
    const text = Array.from({ length: 60 }, (_, index) => `line ${index}`).join('\n');
    renderWithIntl(<CommandOutput text={text} />);

    const expand = screen.getByRole('button', { name: /Show all 60 lines/ });
    expect(expand).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(expand);
    expect(screen.getByRole('button', { name: /Collapse/ })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.doubleClick(screen.getByText('line 0'));
    expect(screen.getByRole('button', { name: /Show all 60 lines/ })).toBeInTheDocument();
  });

  it('keeps short output without a collapse control', () => {
    renderWithIntl(<CommandOutput text={'a\nb'} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('syntax-highlights code-like output', () => {
    const code = `'use strict';\nvar api = window.api;\ndocument.addEventListener('click', function () {});`;
    const { container } = renderWithIntl(<CommandOutput text={code} />);
    expect(container.querySelectorAll('.token').length).toBeGreaterThan(0);
  });
});
