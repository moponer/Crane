import type { Message } from '../types/message';
import { parseMemoryFile, serializeMemoryFile, type MemoryEntry } from './memoryFiles';

export const PROJECT_PROFILE_CATEGORY = 'project_profile';
export const PROJECT_PROFILE_MAX_ENTRIES = 30;

export interface BuildProjectProfileInput {
  sessionId: string;
  sessionName?: string | null;
  messages: Message[];
  project?: string;
  now?: Date;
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

function compact(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function safeId(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, '-');
}

/** Build one deterministic profile entry from a completed turn. */
export function buildProjectProfileEntry(
  input: BuildProjectProfileInput
): MemoryEntry | null {
  const userTexts = input.messages
    .filter((message) => message.role === 'user')
    .map(visibleText)
    .filter((text): text is string => Boolean(text));
  const assistantTexts = input.messages
    .filter((message) => message.role === 'assistant')
    .map(visibleText)
    .filter((text): text is string => Boolean(text));

  if (userTexts.length === 0 && assistantTexts.length === 0) return null;

  const title = compact(input.sessionName?.trim() || userTexts[0] || 'Untitled session', 80);
  const request = compact(userTexts[userTexts.length - 1] || userTexts[0] || '', 200);
  const outcome = compact(assistantTexts[assistantTexts.length - 1] || '', 260);
  const project = input.project?.trim();
  const updated = (input.now ?? new Date()).toISOString();

  const content = [
    `Project: ${project || 'unknown'}`,
    `Session: ${title}`,
    `Latest request: ${request || 'n/a'}`,
    `Outcome: ${outcome || 'n/a'}`,
    `Updated: ${updated}`,
  ].join('\n');

  return {
    id: `profile-${safeId(input.sessionId)}`,
    tags: [
      'profile',
      `session:${safeId(input.sessionId)}`,
      ...(project ? [project.replace(/\s+/g, '-')] : []),
    ],
    content,
  };
}

/** Upsert by session tag and keep only the most recent entries. */
export function mergeProjectProfile(
  raw: string | null,
  entry: MemoryEntry,
  maxEntries = PROJECT_PROFILE_MAX_ENTRIES
): string {
  const entries = parseMemoryFile(raw ?? '');
  const sessionTag = entry.tags.find((tag) => tag.startsWith('session:'));
  const index = sessionTag
    ? entries.findIndex((existing) => existing.tags.includes(sessionTag))
    : -1;
  if (index >= 0) {
    entries[index] = entry;
  } else {
    entries.push(entry);
  }
  return serializeMemoryFile(entries.slice(-maxEntries));
}
