import type { SourceEntry, SourceType } from '@aaif/goose-acp-client';
import { getAcpClient } from './acpConnection';
import { stripWindowsExtendedPath } from '../utils/pathUtils';

const SKILL_SOURCE_TYPES: SourceType[] = ['skill', 'builtinSkill'];
const inFlightSkillSourceLoads = new Map<string, Promise<SourceEntry[]>>();
const skillSourcesCache = new Map<string, SourceEntry[]>();

/**
 * Returns the last loaded skill sources for a project dir without triggering a
 * reload, so views can paint instantly and revalidate in the background.
 */
export function peekSkillSources(projectDir: string): SourceEntry[] | undefined {
  return skillSourcesCache.get(projectDir);
}

export async function listSkillSources(
  projectDir: string,
  options: { refresh?: boolean } = {}
): Promise<SourceEntry[]> {
  const cached = skillSourcesCache.get(projectDir);
  if (cached && !options.refresh) {
    return cached;
  }

  const inFlightLoad = inFlightSkillSourceLoads.get(projectDir);
  if (inFlightLoad) {
    return inFlightLoad;
  }

  const load = loadSkillSources(projectDir);
  inFlightSkillSourceLoads.set(projectDir, load);

  try {
    const sources = await load;
    skillSourcesCache.set(projectDir, sources);
    return sources;
  } finally {
    if (inFlightSkillSourceLoads.get(projectDir) === load) {
      inFlightSkillSourceLoads.delete(projectDir);
    }
  }
}

async function loadSkillSources(projectDir: string): Promise<SourceEntry[]> {
  const client = await getAcpClient();
  const responses = await Promise.all(
    SKILL_SOURCE_TYPES.map((type) =>
      client.goose.sourcesList_unstable({
        type,
        projectDir,
      })
    )
  );

  return responses
    .flatMap((response) => response.sources)
    .map((source) => ({ ...source, path: stripWindowsExtendedPath(source.path) }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
        a.path.localeCompare(b.path)
    );
}
