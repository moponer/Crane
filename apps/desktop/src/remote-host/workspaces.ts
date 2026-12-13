import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { CRANE_SESSION_PREFIX, CRANE_WORKSPACE_PREFIX, HOST_LIMITS } from './constants';

export class WorkspaceError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export interface WorkspaceEntry {
  workspaceId: string;
  title: string;
  /** Absolute host path. Never sent to the Client outside of the encoded id. */
  path: string;
}

const NATIVE_SESSION_ID = /^[A-Za-z0-9_-]{1,240}$/;
const OPAQUE_WORKSPACE_VALUE = /^[0-9a-f]{64}$/;

/**
 * Turns host directory paths into `crane:cwd:<host-owned-value>` ids and back.
 *
 * The public value is a salted SHA-256 of the canonical path, not the path
 * itself, so the catalog never exposes an absolute workspace path to the
 * phone. The mapping is deterministic across restarts without extra storage.
 *
 * For migration only, the older `crane:cwd:<encodeURIComponent(path)>` form is
 * still accepted as input, as is a raw absolute path inside a configured root.
 * Neither legacy form is ever emitted by this build.
 */
export class WorkspaceAuthority {
  private readonly roots: string[];
  private readonly onRootAdded: ((root: string) => void | Promise<void>) | undefined;

  constructor(
    roots: readonly string[],
    onRootAdded?: (root: string) => void | Promise<void>
  ) {
    if (roots.length === 0) {
      throw new WorkspaceError(
        'ACP_WORKSPACE_UNAVAILABLE',
        'No remote workspace roots are configured.'
      );
    }
    this.roots = [...roots];
    this.onRootAdded = onRootAdded;
  }

  get configuredRoots(): readonly string[] {
    return this.roots;
  }

  /**
   * Adds an existing directory as a new allowed workspace (the phone's picker).
   *
   * Only a validated, canonical directory is appended, the total is bounded,
   * and the caller's persistence hook must succeed — otherwise the root is
   * rolled back so an in-memory workspace never outlives a failed save.
   */
  async addRoot(candidate: unknown): Promise<WorkspaceEntry> {
    const real = await this.resolveExistingDirectory(candidate);
    for (const root of this.roots) {
      let realRoot: string;
      try {
        realRoot = await fs.realpath(root);
      } catch {
        continue;
      }
      if (pathKey(realRoot) === pathKey(real)) return this.entryFor(realRoot);
    }
    if (this.roots.length >= HOST_LIMITS.maxWorkspaceRoots) {
      throw new WorkspaceError(
        'ACP_WORKSPACE_LIMIT',
        `At most ${HOST_LIMITS.maxWorkspaceRoots} remote workspaces are supported.`
      );
    }
    this.roots.push(real);
    try {
      await this.onRootAdded?.(real);
    } catch {
      const index = this.roots.indexOf(real);
      if (index >= 0) this.roots.splice(index, 1);
      throw new WorkspaceError(
        'ACP_WORKSPACE_UNAVAILABLE',
        'The workspace could not be saved on the host.'
      );
    }
    return this.entryFor(real);
  }

  publicWorkspaceId(absolutePath: string): string {
    return `${CRANE_WORKSPACE_PREFIX}${opaqueValue(absolutePath)}`;
  }

  publicSessionId(nativeSessionId: string): string {
    return `${CRANE_SESSION_PREFIX}${nativeSessionId}`;
  }

  /**
   * Extracts the native id from a public session id. Ids without the Crane
   * prefix are rejected so a Client cannot address another backend's session.
   */
  nativeSessionId(publicSessionId: unknown): string {
    if (typeof publicSessionId !== 'string' || !publicSessionId.startsWith(CRANE_SESSION_PREFIX)) {
      throw new WorkspaceError('INVALID_MESSAGE', 'The session id is not a Crane session id.');
    }
    const nativeId = publicSessionId.slice(CRANE_SESSION_PREFIX.length);
    if (!NATIVE_SESSION_ID.test(nativeId)) {
      throw new WorkspaceError('INVALID_MESSAGE', 'The session id is malformed.');
    }
    return nativeId;
  }

  /**
   * Resolves a public workspace id to a real directory below one of the
   * configured roots. Symlinks are resolved first and re-checked, so a
   * workspace cannot escape its root through a link.
   */
  async resolveWorkspaceId(workspaceId: unknown): Promise<string> {
    if (typeof workspaceId !== 'string' || !workspaceId.startsWith(CRANE_WORKSPACE_PREFIX)) {
      throw new WorkspaceError('ACP_WORKSPACE_UNAVAILABLE', 'The workspace id is not a Crane workspace id.');
    }
    let raw = workspaceId.slice(CRANE_WORKSPACE_PREFIX.length);
    // Compatibility: older clients pass the whole id through
    // `encodeURIComponent` again (or as a raw path in the `path` field).
    for (let depth = 0; depth < 3; depth += 1) {
      if (raw.startsWith(CRANE_WORKSPACE_PREFIX)) {
        raw = raw.slice(CRANE_WORKSPACE_PREFIX.length);
        continue;
      }
      if (!raw.includes('%')) break;
      try {
        const decoded = decodeURIComponent(raw);
        if (decoded === raw) break;
        raw = decoded;
      } catch {
        throw new WorkspaceError('ACP_WORKSPACE_UNAVAILABLE', 'The workspace id is malformed.');
      }
    }

    if (OPAQUE_WORKSPACE_VALUE.test(raw)) {
      const real = await this.matchingOpaqueValue(raw);
      if (real === undefined) {
        throw new WorkspaceError(
          'ACP_WORKSPACE_UNAVAILABLE',
          'The workspace is not allowed for remote access.'
        );
      }
      return real;
    }
    return this.resolvePath(raw);
  }

  /** Resolves a raw directory path (used by `session/new`'s `cwd`). */
  async resolvePath(candidate: unknown): Promise<string> {
    const real = await this.resolveExistingDirectory(candidate);
    const root = await this.matchingRoot(real);
    if (root === undefined) {
      throw new WorkspaceError(
        'ACP_WORKSPACE_UNAVAILABLE',
        'The workspace is not allowed for remote access.'
      );
    }
    return real;
  }

  /**
   * Canonical absolute path of an existing directory, without the root check.
   * `addRoot` uses it for a directory that is not a workspace yet.
   */
  private async resolveExistingDirectory(candidate: unknown): Promise<string> {
    const target = typeof candidate === 'string' ? candidate.trim() : '';
    if (
      target.length === 0 ||
      target.length > HOST_LIMITS.directoryPathLength ||
      target.includes('\0')
    ) {
      throw new WorkspaceError('ACP_WORKSPACE_UNAVAILABLE', 'The workspace path is invalid.');
    }
    if (!path.isAbsolute(target)) {
      throw new WorkspaceError('ACP_WORKSPACE_UNAVAILABLE', 'The workspace path must be absolute.');
    }

    try {
      const real = await fs.realpath(target);
      const stat = await fs.stat(real);
      if (!stat.isDirectory()) {
        throw new WorkspaceError('ACP_WORKSPACE_UNAVAILABLE', 'The workspace is not a directory.');
      }
      return real;
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError('ACP_WORKSPACE_UNAVAILABLE', 'The workspace is not available.');
    }
  }

  async list(): Promise<WorkspaceEntry[]> {
    const entries: WorkspaceEntry[] = [];
    const seen = new Set<string>();
    for (const root of this.roots) {
      let real: string;
      try {
        real = await fs.realpath(root);
        const stat = await fs.stat(real);
        if (!stat.isDirectory()) continue;
      } catch {
        continue;
      }
      const key = pathKey(real);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(this.entryFor(real));
    }
    entries.sort((left, right) => left.title.localeCompare(right.title));
    return entries;
  }

  /** Maps any allowed path (including a nested session cwd) to its root id. */
  async workspaceIdForPath(absolutePath: string): Promise<string | undefined> {
    const root = await this.matchingRoot(await fs.realpath(absolutePath).catch(() => absolutePath));
    return root === undefined ? undefined : this.publicWorkspaceId(root);
  }

  private entryFor(real: string): WorkspaceEntry {
    return {
      workspaceId: this.publicWorkspaceId(real),
      title: path.basename(real) || real,
      path: real,
    };
  }

  private async matchingRoot(realPath: string): Promise<string | undefined> {
    const target = pathKey(realPath);
    for (const root of this.roots) {
      let realRoot: string;
      try {
        realRoot = await fs.realpath(root);
      } catch {
        continue;
      }
      // P0: only catalog roots are addressable. A descendant path supplied by
      // a Client is rejected so the phone cannot browse arbitrary directories
      // under an allowed root.
      if (target === pathKey(realRoot)) return realRoot;
    }
    return undefined;
  }

  private async matchingOpaqueValue(value: string): Promise<string | undefined> {
    for (const root of this.roots) {
      let realRoot: string;
      try {
        realRoot = await fs.realpath(root);
        if (!(await fs.stat(realRoot)).isDirectory()) continue;
      } catch {
        continue;
      }
      // The catalog hashes the canonical path; accept the configured path
      // spelling too so a caller that echoed a configured root also matches.
      if (opaqueValue(realRoot) === value || opaqueValue(root) === value) return realRoot;
    }
    return undefined;
  }
}

function opaqueValue(absolutePath: string): string {
  return createHash('sha256')
    .update(`crane-workspace-v1\0${pathKey(absolutePath)}`)
    .digest('hex');
}

function pathKey(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
