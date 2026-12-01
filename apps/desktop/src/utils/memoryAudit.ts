import type { MemoryEpisode } from './memoryEpisodes';
import type { MemoryEntry } from './memoryFiles';
import {
  memoryEntryKey,
  DEFAULT_MEMORY_EXPIRY_DAYS,
  type MemoryMetaFile,
} from './memoryMeta';

export type MemoryAuditScope = 'global' | 'local';
export type MemoryAuditIssueKind =
  | 'emptyCategory'
  | 'duplicateMemory'
  | 'shortEntry'
  | 'duplicateEpisode'
  | 'contradiction'
  | 'staleMemory';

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

export interface MemoryAuditOptions {
  meta?: Partial<Record<MemoryAuditScope, MemoryMetaFile>>;
  now?: Date;
  expiryDays?: number;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

type ClaimRelation = 'use' | 'prefer' | 'enable';

interface ClaimPattern {
  relation: ClaimRelation;
  positive: RegExp[];
  negative: RegExp[];
}

interface MemoryClaim {
  id: string;
  scope: MemoryAuditScope;
  category: string;
  relation: ClaimRelation;
  value: string;
  negative: boolean;
  original: string;
}

const CLAIM_PATTERNS: ClaimPattern[] = [
  {
    relation: 'use',
    positive: [/\b(?:uses?|using)\s+(.+)$/],
    negative: [
      /\b(?:does not|doesn't|do not|don't|never|no longer|stopped)\s+(?:uses?|using)\s+(.+)$/,
      /(?:不使用|不用|不再使用|没用|没有使用)\s*(.+)$/,
    ],
  },
  {
    relation: 'prefer',
    positive: [
      /\b(?:prefers?|likes?|loves?)\s+(.+)$/,
      /(?:偏好|喜欢|偏爱)\s*(.+)$/,
    ],
    negative: [
      /\b(?:does not|doesn't|do not|don't|never)\s+(?:prefer|like|love)\s+(.+)$/,
      /\b(?:dislikes?|avoids?|hates?)\s+(.+)$/,
      /(?:不喜欢|不偏好|不偏爱|讨厌|避免)\s*(.+)$/,
    ],
  },
  {
    relation: 'enable',
    positive: [/\b(?:enables?|enabled?)\s+(.+)$/, /(?:启用|开启)\s*(.+)$/],
    negative: [/\b(?:disables?|disabled?)\s+(.+)$/, /(?:禁用|关闭)\s*(.+)$/],
  },
];

function normalizeValue(value: string): string {
  return normalize(value)
    .replace(/^[-*]\s+/, '')
    .replace(/[.!?。！？,，;；]+$/, '')
    .replace(/^(?:the|a|an)\s+/, '')
    .trim();
}

function extractClaims(
  entry: MemoryEntry,
  scope: MemoryAuditScope,
  category: string
): MemoryClaim[] {
  const normalized = normalize(entry.content).replace(/[’]/g, "'");
  const clauses = normalized.split(/[\n;；。]+/);
  const claims: MemoryClaim[] = [];

  for (const clause of clauses) {
    const text = clause.replace(/^[-*]\s+/, '').trim();
    if (text.length < 3) continue;

    for (const pattern of CLAIM_PATTERNS) {
      const negativeMatch = pattern.negative.map((regex) => text.match(regex)).find(Boolean);
      if (negativeMatch?.[1]) {
        claims.push({
          id: entry.id,
          scope,
          category,
          relation: pattern.relation,
          value: normalizeValue(negativeMatch[1]),
          negative: true,
          original: text,
        });
        break;
      }

      const positiveMatch = pattern.positive.map((regex) => text.match(regex)).find(Boolean);
      if (positiveMatch?.[1]) {
        claims.push({
          id: entry.id,
          scope,
          category,
          relation: pattern.relation,
          value: normalizeValue(positiveMatch[1]),
          negative: false,
          original: text,
        });
        break;
      }
    }
  }

  return claims;
}

/** Detect simple, explainable hygiene issues without modifying any data. */
export function auditMemories(
  categories: MemoryAuditCategory[],
  episodeGroups: MemoryAuditEpisodeGroup[],
  options: MemoryAuditOptions = {}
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

  const claimGroups = new Map<string, MemoryClaim[]>();
  for (const group of categories) {
    for (const entry of group.entries) {
      for (const claim of extractClaims(entry, group.scope, group.category)) {
        if (!claim.value) continue;
        const key = `${claim.relation}:${claim.value}`;
        const claims = claimGroups.get(key) ?? [];
        claims.push(claim);
        claimGroups.set(key, claims);
      }
    }
  }
  for (const [key, claims] of claimGroups) {
    const positive = claims.find((claim) => !claim.negative);
    const negative = claims.find((claim) => claim.negative);
    if (!positive || !negative || positive.id === negative.id) continue;
    issues.push({
      id: `contradiction-${key}`,
      kind: 'contradiction',
      scope: positive.scope,
      category: positive.category,
      labels: [positive.original, negative.original],
      count: 2,
    });
  }

  if (options.meta) {
    const expiryDays = Math.max(1, Math.floor(options.expiryDays ?? DEFAULT_MEMORY_EXPIRY_DAYS));
    const nowMs = (options.now ?? new Date()).getTime();
    const thresholdMs = expiryDays * 24 * 60 * 60 * 1000;
    for (const group of categories) {
      const meta = options.meta[group.scope];
      if (!meta) continue;
      const stale = group.entries.filter((entry) => {
        const record = meta.entries[memoryEntryKey(group.category, entry)];
        if (!record) return false;
        const createdAt = Date.parse(record.createdAt);
        return Number.isFinite(createdAt) && nowMs - createdAt >= thresholdMs;
      });
      if (stale.length === 0) continue;
      issues.push({
        id: `stale-${group.scope}-${group.category}`,
        kind: 'staleMemory',
        scope: group.scope,
        category: group.category,
        labels: [group.category],
        count: stale.length,
      });
    }
  }

  return issues;
}
