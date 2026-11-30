import type { Recipe } from '../recipe';
import type { Message } from '../types/message';

export interface RecipeDraftLabels {
  description: string;
  intro: string;
  user: string;
  assistant: string;
}

export interface BuildRecipeDraftInput {
  sessionName?: string | null;
  messages: Message[];
  labels: RecipeDraftLabels;
}

function visibleText(message: Message): string | null {
  if (message.metadata?.userVisible === false) return null;
  const text = message.content
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => (item.type === 'text' ? item.text : ''))
    .join('\n')
    .trim();
  return text || null;
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** Build an editable recipe draft from the visible turns of a session. */
export function buildRecipeDraftFromSession(input: BuildRecipeDraftInput): Recipe | null {
  const turns: Array<{ user?: string; assistant?: string }> = [];
  for (const message of input.messages) {
    const text = visibleText(message);
    if (!text) continue;
    const last = turns[turns.length - 1];
    if (!last || last.assistant) {
      turns.push(message.role === 'user' ? { user: text } : { assistant: text });
    } else if (message.role === 'assistant') {
      last.assistant = text;
    } else {
      turns.push({ user: text });
    }
  }

  const firstUser = turns.find((turn) => turn.user)?.user;
  if (!firstUser) return null;

  const titleSource = input.sessionName?.trim() || firstUser;
  const title = truncate(titleSource, 60);
  const stepLines = turns
    .slice(0, 5)
    .flatMap((turn) => [
      turn.user ? `- ${input.labels.user}: ${truncate(turn.user, 160)}` : '',
      turn.assistant ? `- ${input.labels.assistant}: ${truncate(turn.assistant, 160)}` : '',
    ])
    .filter(Boolean);

  return {
    version: '1.0.0',
    title,
    description: input.labels.description,
    instructions: [input.labels.intro, ...stepLines].join('\n'),
    prompt: firstUser,
    activities: [],
    parameters: [],
    sub_recipes: [],
    settings: {},
  };
}
