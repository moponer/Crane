import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

export type GlobalHintsFile = 'hints' | 'agents';

export interface GlobalHintsReadResult {
  file: string;
  filePath: string;
  error: string | null;
  found: boolean;
}

export interface GlobalHintsAccessConfig {
  configRoot: string;
}

interface Candidate {
  root: string;
  filePath: string;
}

const PREFERRED_FILE: Record<GlobalHintsFile, string> = {
  hints: '.cranehints',
  agents: 'AGENTS.md',
};

const FILE_NAMES: Record<GlobalHintsFile, string[]> = {
  hints: ['.cranehints', '.goosehints'],
  agents: ['AGENTS.md'],
};

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function assertInside(base: string, filePath: string): void {
  const relative = path.relative(base, filePath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Global hints path escaped its directory');
  }
}

function missing(filePath: string): GlobalHintsReadResult {
  return { file: '', filePath, error: null, found: false };
}

function failed(filePath: string, error: string): GlobalHintsReadResult {
  return { file: '', filePath, error, found: false };
}

/** Read/write global instruction files under Crane's config directory. */
export class GlobalHintsFileAccess {
  constructor(private readonly config: GlobalHintsAccessConfig) {}

  private roots(): string[] {
    return [path.join(this.config.configRoot, 'config'), this.config.configRoot];
  }

  private candidates(file: GlobalHintsFile): Candidate[] {
    const result: Candidate[] = [];
    for (const root of this.roots()) {
      for (const name of FILE_NAMES[file]) {
        result.push({ root, filePath: path.join(root, name) });
      }
    }
    return result;
  }

  private preferredPath(file: GlobalHintsFile): string {
    return path.join(this.roots()[0], PREFERRED_FILE[file]);
  }

  private async canonicalRoot(root: string): Promise<string | null> {
    try {
      const stat = await fs.stat(root);
      if (!stat.isDirectory()) return null;
      return await fs.realpath(root);
    } catch {
      return null;
    }
  }

  private async resolveExisting(file: GlobalHintsFile): Promise<{
    base: string;
    filePath: string;
    metadata: fsSync.Stats;
  } | null> {
    for (const candidate of this.candidates(file)) {
      const base = await this.canonicalRoot(candidate.root);
      if (!base) continue;

      const filePath = path.join(base, path.basename(candidate.filePath));
      assertInside(base, filePath);

      let metadata: fsSync.Stats;
      try {
        metadata = await fs.lstat(filePath);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }

      if (metadata.isSymbolicLink() || !metadata.isFile()) {
        throw new Error('Global hints path is not a regular file');
      }

      const canonical = await fs.realpath(filePath);
      if (path.dirname(canonical) !== base) {
        throw new Error('Global hints path resolves outside its directory');
      }
      return { base, filePath, metadata };
    }
    return null;
  }

  async read(file: GlobalHintsFile): Promise<GlobalHintsReadResult> {
    let existing: Awaited<ReturnType<GlobalHintsFileAccess['resolveExisting']>>;
    try {
      existing = await this.resolveExisting(file);
    } catch (error) {
      return failed(this.preferredPath(file), error instanceof Error ? error.message : String(error));
    }

    if (!existing) return missing(this.preferredPath(file));

    const noFollow = process.platform === 'win32' ? 0 : fsSync.constants.O_NOFOLLOW;
    try {
      const handle = await fs.open(existing.filePath, fsSync.constants.O_RDONLY | noFollow);
      try {
        const opened = await handle.stat();
        if (
          !opened.isFile() ||
          opened.dev !== existing.metadata.dev ||
          opened.ino !== existing.metadata.ino
        ) {
          return failed(existing.filePath, 'Global hints file changed while it was being opened');
        }
        return {
          file: await handle.readFile('utf8'),
          filePath: existing.filePath,
          error: null,
          found: true,
        };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (isMissing(error)) return missing(existing.filePath);
      return failed(existing.filePath, 'Unable to read global instructions');
    }
  }

  async write(file: GlobalHintsFile, content: string): Promise<boolean> {
    if (typeof content !== 'string') return false;

    try {
      let target: { base: string; filePath: string };
      const existing = await this.resolveExisting(file);
      if (existing) {
        target = existing;
      } else {
        const root = this.roots()[0];
        await fs.mkdir(root, { recursive: true });
        const base = await this.canonicalRoot(root);
        if (!base) return false;
        const filePath = path.join(base, PREFERRED_FILE[file]);
        assertInside(base, filePath);

        try {
          const metadata = await fs.lstat(filePath);
          if (metadata.isSymbolicLink() || !metadata.isFile()) return false;
        } catch (error) {
          if (!isMissing(error)) return false;
        }
        target = { base, filePath };
      }

      const noFollow = process.platform === 'win32' ? 0 : fsSync.constants.O_NOFOLLOW;
      const handle = await fs.open(
        target.filePath,
        fsSync.constants.O_WRONLY | fsSync.constants.O_CREAT | noFollow,
        0o666
      );
      try {
        // Windows rejects O_TRUNC without O_CREAT; truncate explicitly so a
        // shorter hint cannot leave the previous tail behind.
        await handle.truncate(0);
        await handle.writeFile(content, 'utf8');
        return true;
      } finally {
        await handle.close();
      }
    } catch (error) {
      console.error('[GlobalHintsFileAccess] Failed to write global instructions', error);
      return false;
    }
  }
}
