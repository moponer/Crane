import fs from 'node:fs/promises';
import path from 'node:path';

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
}
