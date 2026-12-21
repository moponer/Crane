import { describe, expect, it } from 'vitest';

import { isDuplicateQueueEntry } from './ChatInput';
import type { QueuedMessage } from './MessageQueue';

function queued(content: string, timestamp: number, images = 0): QueuedMessage {
  return {
    id: `${content}-${timestamp}`,
    content,
    timestamp,
    images: Array.from({ length: images }, () => ({
      dataUrl: 'data:image/png;base64,AAAA',
      mimeType: 'image/png',
    })) as QueuedMessage['images'],
  };
}

describe('isDuplicateQueueEntry', () => {
  it('treats the same text queued twice in quick succession as one message', () => {
    const queue = [queued('你好', 1_000)];
    expect(isDuplicateQueueEntry(queue, '你好', 0, 1_200)).toBe(true);
  });

  it('allows the same text again once the window has passed', () => {
    const queue = [queued('你好', 1_000)];
    expect(isDuplicateQueueEntry(queue, '你好', 0, 3_000)).toBe(false);
  });

  it('keeps different text or a different image count', () => {
    const queue = [queued('你好', 1_000, 1)];
    expect(isDuplicateQueueEntry(queue, '你好吗', 1, 1_100)).toBe(false);
    expect(isDuplicateQueueEntry(queue, '你好', 0, 1_100)).toBe(false);
  });

  it('ignores an empty queue', () => {
    expect(isDuplicateQueueEntry([], '你好', 0, 1_000)).toBe(false);
  });
});
