import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CRANE_WORKSPACE_PREFIX } from '../constants';
import { WorkspaceAuthority, WorkspaceError } from '../workspaces';

async function makeTemp(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('WorkspaceAuthority', () => {
  let root: string;
  let outside: string;
  let authority: WorkspaceAuthority;

  beforeEach(async () => {
    root = await makeTemp('crane-ws-root-');
    outside = await makeTemp('crane-ws-outside-');
    authority = new WorkspaceAuthority([root]);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  it('encodes a workspace as an opaque crane:cwd id and resolves it back', async () => {
    const id = authority.publicWorkspaceId(root);
    expect(id.startsWith(CRANE_WORKSPACE_PREFIX)).toBe(true);
    expect(id.slice(CRANE_WORKSPACE_PREFIX.length)).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain(root);
    await expect(authority.resolveWorkspaceId(id)).resolves.toBe(await fs.realpath(root));
  });

  it('still accepts the legacy encoded-path form for migration', async () => {
    const legacy = CRANE_WORKSPACE_PREFIX + encodeURIComponent(await fs.realpath(root));
    await expect(authority.resolveWorkspaceId(legacy)).resolves.toBe(await fs.realpath(root));
  });

  it('tolerates a catalog id that an older DSH client re-encodes', async () => {
    const real = await fs.realpath(root);
    const doubled = CRANE_WORKSPACE_PREFIX + encodeURIComponent(authority.publicWorkspaceId(real));
    await expect(authority.resolveWorkspaceId(doubled)).resolves.toBe(real);
  });

  it('lists only configured roots', async () => {
    const entries = await authority.list();
    expect(entries).toHaveLength(1);
    expect(entries[0].path).toBe(await fs.realpath(root));
    expect(entries[0].workspaceId).toBe(authority.publicWorkspaceId(entries[0].path));
  });

  it('rejects a nested directory that is not itself a catalog root', async () => {
    const nested = path.join(root, 'packages', 'app');
    await fs.mkdir(nested, { recursive: true });
    await expect(authority.resolvePath(nested)).rejects.toMatchObject({
      code: 'ACP_WORKSPACE_UNAVAILABLE',
    });
  });

  it('rejects a path outside every configured root', async () => {
    await expect(authority.resolvePath(outside)).rejects.toMatchObject({
      code: 'ACP_WORKSPACE_UNAVAILABLE',
    });
  });

  it('rejects path traversal that resolves outside the root', async () => {
    const escape = path.join(root, '..', path.basename(outside));
    await expect(authority.resolvePath(escape)).rejects.toBeInstanceOf(WorkspaceError);
  });

  it('rejects relative and missing paths', async () => {
    await expect(authority.resolvePath('relative/path')).rejects.toMatchObject({
      code: 'ACP_WORKSPACE_UNAVAILABLE',
    });
    await expect(authority.resolvePath(path.join(root, 'missing'))).rejects.toMatchObject({
      code: 'ACP_WORKSPACE_UNAVAILABLE',
    });
  });

  it('rejects a junction/symlink that escapes the root', async () => {
    const link = path.join(root, 'escape');
    try {
      await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      // Hosts without symlink support cannot exercise this case.
      return;
    }
    await expect(authority.resolvePath(link)).rejects.toMatchObject({
      code: 'ACP_WORKSPACE_UNAVAILABLE',
    });
  });

  it('requires the crane: prefix for workspace and session ids', async () => {
    await expect(authority.resolveWorkspaceId(`cursor:cwd:${root}`)).rejects.toMatchObject({
      code: 'ACP_WORKSPACE_UNAVAILABLE',
    });
    expect(() => authority.nativeSessionId('cursor:abc')).toThrow(WorkspaceError);
    expect(authority.publicSessionId('abc-123')).toBe('crane:abc-123');
    expect(authority.nativeSessionId('crane:abc-123')).toBe('abc-123');
  });
});
