import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

export interface HintsReadResult {
  file: string;
  filePath: string;
  error: string | null;
  found: boolean;
}

function missing(filePath: string): HintsReadResult {
  return { file: '', filePath, error: null, found: false };
}

function failed(filePath: string, error: string): HintsReadResult {
  return { file: '', filePath, error, found: false };
}

async function canonicalDirectory(directory: string): Promise<string | null> {
  if (!path.isAbsolute(directory)) return null;
  try {
    if (!fsSync.statSync(directory).isDirectory()) return null;
    return await fs.realpath(directory);
  } catch {
    return null;
  }
}

/** Read/write .cranehints inside an explicitly resolved session directory. */
export class HintsFileAccess {
  async read(directory: string): Promise<HintsReadResult> {
    const base = await canonicalDirectory(directory);
    if (!base) return failed(directory, 'Unable to resolve the working directory');

    const cranePath = path.join(base, '.cranehints');
    const legacyPath = path.join(base, '.goosehints');
    let filePath = cranePath;
    try {
      await fs.lstat(cranePath);
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') {
        return failed(cranePath, 'Unable to inspect .cranehints');
      }
      try {
        await fs.lstat(legacyPath);
        filePath = legacyPath;
      } catch {
        filePath = cranePath;
      }
    }

    try {
      const metadata = await fs.lstat(filePath);
      if (metadata.isSymbolicLink()) return failed(filePath, 'Refusing to read a symbolic link');
      if (!metadata.isFile()) return failed(filePath, '.cranehints is not a regular file');

      const canonical = await fs.realpath(filePath);
      if (path.dirname(canonical) !== base) {
        return failed(filePath, '.cranehints resolves outside the working directory');
      }

      const noFollow = process.platform === 'win32' ? 0 : fsSync.constants.O_NOFOLLOW;
      const handle = await fs.open(canonical, fsSync.constants.O_RDONLY | noFollow);
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino) {
          return failed(filePath, '.cranehints changed while it was being opened');
        }
        return { file: await handle.readFile('utf8'), filePath, error: null, found: true };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return missing(filePath);
      return failed(filePath, 'Unable to read .cranehints');
    }
  }

  async write(directory: string, content: string): Promise<boolean> {
    if (typeof content !== 'string') return false;
    const base = await canonicalDirectory(directory);
    if (!base) return false;

    const filePath = path.join(base, '.cranehints');
    const noFollow = process.platform === 'win32' ? 0 : fsSync.constants.O_NOFOLLOW;
    try {
      let metadata;
      try {
        metadata = await fs.lstat(filePath);
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'ENOENT') return false;
        const handle = await fs.open(
          filePath,
          fsSync.constants.O_WRONLY | fsSync.constants.O_CREAT | fsSync.constants.O_EXCL | noFollow,
          0o666
        );
        try {
          await handle.writeFile(content, 'utf8');
          return true;
        } finally {
          await handle.close();
        }
      }

      if (metadata.isSymbolicLink() || !metadata.isFile()) return false;
      const handle = await fs.open(filePath, fsSync.constants.O_WRONLY | noFollow);
      try {
        // Windows rejects O_TRUNC without O_CREAT here; truncate separately so
        // a shorter hint cannot leave the previous tail behind.
        await handle.truncate(0);
        await handle.writeFile(content, 'utf8');
        return true;
      } finally {
        await handle.close();
      }
    } catch (error) {
      console.error('[HintsFileAccess] Failed to write .cranehints', error);
      return false;
    }
  }
}
