import { describe, expect, it } from 'vitest';
import { buildRecipeDraftFromSession } from './sessionRecipe';
import type { Message } from '../types/message';

const message = (role: Message['role'], text: string, userVisible = true): Message => ({
  role,
  content: [{ type: 'text', text }],
  created: 0,
  metadata: { agentVisible: true, userVisible },
});

const labels = {
  description: 'Draft generated from a session.',
  intro: 'Review these steps before running.',
  user: 'User',
  assistant: 'Assistant',
};

describe('buildRecipeDraftFromSession', () => {
  it('builds an editable draft from visible turns', () => {
    const draft = buildRecipeDraftFromSession({
      sessionName: 'Memory work',
      messages: [
        message('user', 'Please add episode editing'),
        message('assistant', 'I added episode editing to the settings page.'),
        message('user', 'Also add auto-save'),
        message('assistant', 'Auto-save is now opt-in.'),
      ],
      labels,
    });

    expect(draft).toMatchObject({
      title: 'Memory work',
      description: labels.description,
      prompt: 'Please add episode editing',
      activities: [],
      parameters: [],
    });
    expect(draft?.instructions).toContain('- User: Please add episode editing');
    expect(draft?.instructions).toContain('- Assistant: Auto-save is now opt-in.');
  });

  it('returns null without a visible user message', () => {
    expect(
      buildRecipeDraftFromSession({
        messages: [message('assistant', 'hidden', false), message('assistant', 'hello')],
        labels,
      })
    ).toBeNull();
  });

  it('truncates the title from the first user message', () => {
    const long = 'a'.repeat(120);
    const draft = buildRecipeDraftFromSession({ messages: [message('user', long)], labels });
    expect(draft?.title).toHaveLength(60);
    expect(draft?.title.endsWith('…')).toBe(true);
  });
});
