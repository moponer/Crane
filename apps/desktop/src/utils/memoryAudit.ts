import type { MemoryEpisode } from './memoryEpisodes';
import type { MemoryEntry } from './memoryFiles';

export type MemoryAuditScope = 'global' | 'local';
export type MemoryAuditIssueKind =
  | 'emptyCategory'
  | 'duplicateMemory'
  | 'shortEntry'
  | 'duplicateEpisode';

export interface MemoryAuditCategory {
  scope: MemoryAuditScope;
  category: string;
  entries: MemoryEntry[];
}

export interface MemoryAuditEpisodeGroup {
  scope: MemoryAuditScope;
  episodes: MemoryEpisode[];
}

export interface MemoryAuditIssue {
  id: string;
  kind: MemoryAuditIssueKind;
  scope: MemoryAuditScope;
  category?: string;
  labels: string[];
  count: number;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Detect simple, explainable hygiene issues without modifying any data. */
export function auditMemories(
  categories: MemoryAuditCategory[],
  episodeGroups: MemoryAuditEpisodeGroup[]
): MemoryAuditIssue[] {
  const issues: MemoryAuditIssue[] = [];

  for (const group of categories) {
    if (group.entries.length === 0) {
      issues.push({
        id: `empty-${group.scope}-${group.category}`,
        kind: 'emptyCategory',
        scope: group.scope,
        category: group.category,
        labels: [group.category],
        count: 0,
      });
    }

    const short = group.entries.filter((entry) => normalize(entry.content).length < 3);
    if (short.length > 0) {
      issues.push({
        id: `short-${group.scope}-${group.category}`,
        kind: 'shortEntry',
        scope: group.scope,
        category: group.category,
        labels: [group.category],
        count: short.length,
      });
    }
  }

  const memoryBuckets = new Map<string, MemoryAuditIssue>();
  for (const group of categories) {
    for (const entry of group.entries) {
      const key = normalize(entry.content);
      if (!key) continue;
      const existing = memoryBuckets.get(key);
      if (existing) {
        existing.count += 1;
        if (!existing.labels.includes(group.category)) existing.labels.push(group.category);
      } else {
        memoryBuckets.set(key, {
          id: `duplicate-memory-${group.scope}-${group.category}-${entry.id}`,
          kind: 'duplicateMemory',
          scope: group.scope,
          category: group.category,
          labels: [group.category],
          count: 1,
        });
      }
    }
  }
  for (const issue of memoryBuckets.values()) {
    if (issue.count > 1) issues.push(issue);
  }

  const episodeBuckets = new Map<string, MemoryAuditIssue>();
  for (const group of episodeGroups) {
    for (const episode of group.episodes) {
      const key = normalize(`${episode.title}\n${episode.summary}`);
      if (!key) continue;
      const existing = episodeBuckets.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        episodeBuckets.set(key, {
          id: `duplicate-episode-${group.scope}-${episode.id}`,
          kind: 'duplicateEpisode',
          scope: group.scope,
          labels: [episode.title],
          count: 1,
        });
      }
    }
  }
  for (const issue of episodeBuckets.values()) {
    if (issue.count > 1) issues.push(issue);
  }

  return issues;
}
