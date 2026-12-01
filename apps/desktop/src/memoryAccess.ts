import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EPISODES_FILE,
  parseEpisodes,
  serializeEpisodes,
  type MemoryEpisode,
} from './utils/memoryEpisodes';
import { parseMemoryFile } from './utils/memoryFiles';
import {
  MEMORY_META_FILE,
  ensureMemoryMeta,
  parseMemoryMeta,
  serializeMemoryMeta,
  type MemoryMetaFile,
} from './utils/memoryMeta';

export type MemoryScope = 'global' | 'local';

export interface MemoryCategoryInfo {
  name: string;
  scope: MemoryScope;
  entryCount: number;
  filePath: string;
}

export interface MemoryStoreConfig {
  /** Root of Crane config, e.g. %APPDATA%\Crane\crane on Windows. */
  configRoot: string;
}

/** Resolve Crane config root consistently with main.ts (set-custom-provider-vision). */
export function getCraneConfigRoot(
  appData: string,
  platform: string = process.platform
): string {
  return platform === 'win32' ? path.join(appData, 'Crane', 'crane') : path.join(appData, 'crane');
}

function globalMemoryDir(configRoot: string): string {
  return path.join(configRoot, 'config', 'memory');
}

function localMemoryDir(workingDirectory: string): string {
  return path.join(workingDirectory, '.crane', 'memory');
}

function baseDir(configRoot: string, scope: MemoryScope, workingDirectory?: string | null): string {
  if (scope === 'global') return globalMemoryDir(configRoot);
  if (!workingDirectory) {
    throw new Error('A working directory is required for local memories');
  }
  return localMemoryDir(workingDirectory);
}

/** Ensure a resolved filePath stays inside baseDir (defense against traversal). */
function assertInside(baseDirPath: string, filePath: string): void {
  const relative = path.relative(baseDirPath, filePath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Memory path escaped its directory');
  }
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

export class MemoryAccess {
  constructor(private readonly config: MemoryStoreConfig) {}

  async listCategories(
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<MemoryCategoryInfo[]> {
    const base = baseDir(this.config.configRoot, scope, workingDirectory);
    let files: string[];
    try {
      files = await fs.readdir(base);
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }

    const categories: MemoryCategoryInfo[] = [];
    for (const file of files) {
      if (!file.endsWith('.txt')) continue;
      const filePath = path.join(base, file);
      assertInside(base, filePath);
      try {
        const stat = await fs.lstat(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const raw = await fs.readFile(filePath, 'utf8');
        const entryCount = raw.split('\n\n').filter((block) => block.trim()).length;
        categories.push({
          name: file.slice(0, -4),
          scope,
          entryCount,
          filePath,
        });
      } catch {
        // Skip categories we can't read rather than failing the whole list.
      }
    }
    return categories.sort((a, b) => a.name.localeCompare(b.name));
  }

  async readCategory(
    category: string,
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<string | null> {
    const base = baseDir(this.config.configRoot, scope, workingDirectory);
    const filePath = path.join(base, `${category}.txt`);
    assertInside(base, filePath);
    try {
      const stat = await fs.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      return await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  async writeCategory(
    category: string,
    scope: MemoryScope,
    content: string,
    workingDirectory?: string | null
  ): Promise<boolean> {
    const base = baseDir(this.config.configRoot, scope, workingDirectory);
    const filePath = path.join(base, `${category}.txt`);
    assertInside(base, filePath);
    try {
      await fs.mkdir(base, { recursive: true });
      await fs.writeFile(filePath, content, 'utf8');
      return true;
    } catch (error) {
      console.error('[MemoryAccess] Failed to write memory category', error);
      return false;
    }
  }

  async deleteCategory(
    category: string,
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<boolean> {
    const base = baseDir(this.config.configRoot, scope, workingDirectory);
    const filePath = path.join(base, `${category}.txt`);
    assertInside(base, filePath);
    try {
      await fs.unlink(filePath);
      return true;
    } catch (error) {
      if (isMissingFile(error)) return true;
      console.error('[MemoryAccess] Failed to delete memory category', error);
      return false;
    }
  }

  private metaPath(
    scope: MemoryScope,
    workingDirectory?: string | null
  ): { base: string; filePath: string } {
    const base = baseDir(this.config.configRoot, scope, workingDirectory);
    const filePath = path.join(base, MEMORY_META_FILE);
    assertInside(base, filePath);
    return { base, filePath };
  }

  private async assertMetaRegularOrMissing(filePath: string): Promise<void> {
    try {
      const stat = await fs.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Memory metadata path is not a regular file');
      }
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }

  async readMeta(
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<MemoryMetaFile> {
    const { filePath } = this.metaPath(scope, workingDirectory);
    await this.assertMetaRegularOrMissing(filePath);
    try {
      return parseMemoryMeta(await fs.readFile(filePath, 'utf8'));
    } catch (error) {
      if (isMissingFile(error)) return parseMemoryMeta(null);
      throw error;
    }
  }

  async writeMeta(
    scope: MemoryScope,
    meta: MemoryMetaFile,
    workingDirectory?: string | null
  ): Promise<boolean> {
    const { base, filePath } = this.metaPath(scope, workingDirectory);
    try {
      await this.assertMetaRegularOrMissing(filePath);
      await fs.mkdir(base, { recursive: true });
      await fs.writeFile(filePath, serializeMemoryMeta(meta), 'utf8');
      return true;
    } catch (error) {
      console.error('[MemoryAccess] Failed to write memory metadata', error);
      return false;
    }
  }

  /** Record first-seen time for existing entries in a sidecar file. */
  async ensureMeta(
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<MemoryMetaFile> {
    const categories = await this.listCategories(scope, workingDirectory);
    const groups = await Promise.all(
      categories.map(async (category) => ({
        category: category.name,
        entries: parseMemoryFile(
          (await this.readCategory(category.name, scope, workingDirectory)) ?? ''
        ),
      }))
    );
    const current = await this.readMeta(scope, workingDirectory);
    const ensured = ensureMemoryMeta(current, groups, new Date());
    if (ensured.changed) {
      await this.writeMeta(scope, ensured.meta, workingDirectory);
    }
    return ensured.meta;
  }

  private episodesPath(
    scope: MemoryScope,
    workingDirectory?: string | null
  ): { base: string; filePath: string } {
    const base = baseDir(this.config.configRoot, scope, workingDirectory);
    const filePath = path.join(base, EPISODES_FILE);
    assertInside(base, filePath);
    return { base, filePath };
  }

  private async assertRegularOrMissing(filePath: string): Promise<void> {
    try {
      const stat = await fs.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Episodes path is not a regular file');
      }
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }

  private async readEpisodes(filePath: string): Promise<MemoryEpisode[]> {
    try {
      await this.assertRegularOrMissing(filePath);
      const raw = await fs.readFile(filePath, 'utf8');
      return parseEpisodes(raw);
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
  }

  async listEpisodes(
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<MemoryEpisode[]> {
    const { filePath } = this.episodesPath(scope, workingDirectory);
    return this.readEpisodes(filePath);
  }

  async addEpisode(
    episode: MemoryEpisode,
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<boolean> {
    const { base, filePath } = this.episodesPath(scope, workingDirectory);
    try {
      await this.assertRegularOrMissing(filePath);
      const episodes = await this.readEpisodes(filePath);
      if (episodes.some((item) => item.id === episode.id)) return true;
      await fs.mkdir(base, { recursive: true });
      await fs.writeFile(filePath, serializeEpisodes([...episodes, episode]), 'utf8');
      return true;
    } catch (error) {
      console.error('[MemoryAccess] Failed to add episode', error);
      return false;
    }
  }

  async upsertEpisode(
    episode: MemoryEpisode,
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<boolean> {
    const { base, filePath } = this.episodesPath(scope, workingDirectory);
    try {
      await this.assertRegularOrMissing(filePath);
      const episodes = await this.readEpisodes(filePath);
      const index = episodes.findIndex((item) => item.id === episode.id);
      const next = [...episodes];
      if (index >= 0) next[index] = episode;
      else next.push(episode);
      await fs.mkdir(base, { recursive: true });
      await fs.writeFile(filePath, serializeEpisodes(next), 'utf8');
      return true;
    } catch (error) {
      console.error('[MemoryAccess] Failed to upsert episode', error);
      return false;
    }
  }

  async deleteEpisode(
    id: string,
    scope: MemoryScope,
    workingDirectory?: string | null
  ): Promise<boolean> {
    const { filePath } = this.episodesPath(scope, workingDirectory);
    try {
      await this.assertRegularOrMissing(filePath);
      const episodes = await this.readEpisodes(filePath);
      const remaining = episodes.filter((episode) => episode.id !== id);
      if (remaining.length === episodes.length) return true;
      await fs.writeFile(filePath, serializeEpisodes(remaining), 'utf8');
      return true;
    } catch (error) {
      if (isMissingFile(error)) return true;
      console.error('[MemoryAccess] Failed to delete episode', error);
      return false;
    }
  }
}
