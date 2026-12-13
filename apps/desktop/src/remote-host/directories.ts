import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HOST_LIMITS } from './constants';
import { WorkspaceError } from './workspaces';

export interface DirectoryEntry {
  name: string;
  /** Absolute host path of the child directory. */
  path: string;
  hidden: boolean;
}

export interface DirectoryListing {
  /** Canonical directory that was listed. */
  path: string;
  /** The Host user's home directory, the picker's default location. */
  home: string;
  crumbs: DirectoryEntry[];
  entries: DirectoryEntry[];
  truncated: boolean;
  /**
   * This Host never creates directories for a Remote picker; the phone only
   * offers "new folder" when the Host says it can.
   */
  canCreateDirectory: boolean;
}

const MAX_CRUMBS = 32;

/**
 * Read-only directory browsing for the Remote workspace picker.
 *
 * Only directory *names* are returned: no file contents, no recursion, no
 * writes. The picker has to reach directories that are not configured as
 * workspaces yet, otherwise a phone could never start a task in a new project,
 * so absolute paths are accepted. The workspace itself only becomes
 * addressable after `dsh/workspaceCreate`, which re-validates the directory
 * and persists it as an allowed root.
 */
export async function listHostDirectory(candidate: unknown): Promise<DirectoryListing> {
  const home = os.homedir();
  const real = await resolveExistingDirectory(expandHome(candidate, home));

  let dirents;
  try {
    dirents = await fs.readdir(real, { withFileTypes: true });
  } catch {
    throw new WorkspaceError('ACP_DIRECTORY_UNAVAILABLE', 'The directory is not readable.');
  }

  const names = dirents
    .map((dirent) => ({ name: dirent.name, isDirectory: dirent.isDirectory(), isLink: dirent.isSymbolicLink() }))
    .filter((dirent) => dirent.isDirectory || dirent.isLink)
    .map((dirent) => dirent.name)
    .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));

  const entries: DirectoryEntry[] = [];
  let truncated = false;
  for (const name of names) {
    if (entries.length >= HOST_LIMITS.directoryEntries) {
      truncated = true;
      break;
    }
    const child = path.join(real, name);
    try {
      // `readdir` marks symlinks/junctions as links; resolve them so a link to
      // a file is not offered as a folder, while links to directories are.
      const stat = await fs.stat(child);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }
    entries.push({ name, path: child, hidden: name.startsWith('.') });
  }

  return {
    path: real,
    home,
    crumbs: buildCrumbs(real, home),
    entries,
    truncated,
    canCreateDirectory: false,
  };
}

/** Resolves an absolute path (or `~`) to a canonical existing directory. */
export async function resolveExistingDirectory(candidate: unknown): Promise<string> {
  if (
    typeof candidate !== 'string' ||
    candidate.trim().length === 0 ||
    candidate.length > HOST_LIMITS.directoryPathLength ||
    candidate.includes('\0')
  ) {
    throw new WorkspaceError('ACP_DIRECTORY_UNAVAILABLE', 'The directory path is invalid.');
  }
  const trimmed = candidate.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new WorkspaceError('ACP_DIRECTORY_UNAVAILABLE', 'The directory path must be absolute.');
  }
  try {
    const real = await fs.realpath(trimmed);
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) {
      throw new WorkspaceError('ACP_DIRECTORY_UNAVAILABLE', 'The path is not a directory.');
    }
    return real;
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError('ACP_DIRECTORY_UNAVAILABLE', 'The directory is not available.');
  }
}

function expandHome(candidate: unknown, home: string): unknown {
  if (typeof candidate !== 'string') return candidate;
  const trimmed = candidate.trim();
  if (trimmed === '' || trimmed === '~') return home;
  if (trimmed === '~/' || trimmed === '~\\') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(home, trimmed.slice(2));
  }
  return candidate;
}

function buildCrumbs(target: string, home: string): DirectoryEntry[] {
  const crumbs: DirectoryEntry[] = [];
  let current = target;
  while (crumbs.length < MAX_CRUMBS) {
    crumbs.unshift({
      name: current === home ? '~' : path.basename(current) || current,
      path: current,
      hidden: false,
    });
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return crumbs;
}
