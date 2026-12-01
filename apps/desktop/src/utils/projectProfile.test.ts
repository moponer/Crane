import { describe, expect, it } from 'vitest';
import type { Message } from '../types/message';
import {
  buildProjectProfileEntry,
  mergeProjectProfile,
  PROJECT_PROFILE_MAX_ENTRIES,
} from './projectProfile';

const message = (role: 'user' | 'assistant', text: string): Message => ({
  role,
  created: 0,
  content: [{ type: 'text', text }],
  metadata: { userVisible: true, agentVisible: true },
});

describe('project profile entries', () => {
  it('builds a compact profile from the latest turn', () => {
    const entry = buildProjectProfileEntry({
      sessionId: 'session-1',
      sessionName: '登录页修复',
      project: 'crane',
      messages: [
        message('user', '修复登录页的错误提示'),
        message('assistant', '已修复并补了测试'),
        message('user', '再检查一下移动端'),
        message('assistant', '移动端也验证通过'),
      ],
      now: new Date('2026-12-01T12:00:00.000Z'),
    });

    expect(entry).not.toBeNull();
    expect(entry!.tags).toEqual(['profile', 'session:session-1', 'crane']);
    expect(entry!.content).toContain('Project: crane');
    expect(entry!.content).toContain('Session: 登录页修复');
    expect(entry!.content).toContain('Latest request: 再检查一下移动端');
    expect(entry!.content).toContain('Outcome: 移动端也验证通过');
    expect(entry!.content).toContain('Updated: 2026-12-01T12:00:00.000Z');
  });

  it('returns null when there is no visible text', () => {
    expect(buildProjectProfileEntry({ sessionId: 'empty', messages: [] })).toBeNull();
  });

  it('upserts by session and keeps the profile bounded', () => {
    const entry = (sessionId: string, outcome: string) =>
      buildProjectProfileEntry({
        sessionId,
        project: 'crane',
        messages: [message('user', 'do work'), message('assistant', outcome)],
      })!;

    const first = mergeProjectProfile(null, entry('a', 'first'));
    const updated = mergeProjectProfile(first, entry('a', 'second'));
    expect(updated.match(/# profile/g)).toHaveLength(1);
    expect(updated).toContain('Outcome: second');

    let raw = updated;
    for (let index = 0; index < PROJECT_PROFILE_MAX_ENTRIES + 3; index += 1) {
      raw = mergeProjectProfile(raw, entry(`s${index}`, `outcome ${index}`));
    }
    expect(raw.match(/# profile/g)).toHaveLength(PROJECT_PROFILE_MAX_ENTRIES);
  });
});
