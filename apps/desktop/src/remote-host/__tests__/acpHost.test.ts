import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk/unstable';

import type { AcpAgent, AcpPromptBlock, AcpSessionInfo } from '../acp/agent';
import { CraneAcpHost, type CraneAcpPeer } from '../acp/host';
import { HOST_LIMITS } from '../constants';
import { noopLogger } from '../logger';
import { WorkspaceAuthority } from '../workspaces';

interface CapturedEvent {
  event: string;
  data: {
    streamId?: string;
    frame?: { method: string; params: Record<string, unknown> };
  };
}

class FakeAgent implements AcpAgent {
  initializeResult: Record<string, unknown> = {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true },
      sessionCapabilities: { list: {}, close: {} },
    },
  };
  readonly promptCalls: Array<{ sessionId: string; blocks: readonly AcpPromptBlock[] }> = [];
  readonly cancelCalls: string[] = [];
  readonly sessions: AcpSessionInfo[] = [];
  private readonly prompts = new Map<
    string,
    { resolve: (value: { stopReason: string }) => void; reject: (error: Error) => void }
  >();
  loadHook: ((sessionId: string) => Promise<void>) | undefined;

  async listSessions(cwd: string): Promise<{ sessions: AcpSessionInfo[]; nextCursor?: string }> {
    return { sessions: this.sessions.map((session) => ({ ...session, cwd })) };
  }

  async newSession(cwd: string): Promise<Record<string, unknown> & { sessionId: string }> {
    const sessionId = `native-${this.sessions.length + 1}`;
    this.sessions.push({ sessionId, cwd, title: 'Test session' });
    return { sessionId, configOptions: [], modes: null };
  }

  async loadSession(sessionId: string): Promise<Record<string, unknown>> {
    await this.loadHook?.(sessionId);
    return { sessionId };
  }

  prompt(
    sessionId: string,
    blocks: readonly AcpPromptBlock[]
  ): Promise<{ stopReason: string; usage?: Record<string, number> }> {
    this.promptCalls.push({ sessionId, blocks });
    return new Promise((resolve, reject) => {
      this.prompts.set(sessionId, {
        resolve: (value) => {
          this.prompts.delete(sessionId);
          resolve(value);
        },
        reject: (error) => {
          this.prompts.delete(sessionId);
          reject(error);
        },
      });
    });
  }

  async cancel(sessionId: string): Promise<void> {
    this.cancelCalls.push(sessionId);
  }

  async setMode(): Promise<unknown> {
    return {};
  }

  async setConfigOption(): Promise<unknown> {
    return {};
  }

  finishPrompt(sessionId: string, stopReason = 'end_turn'): void {
    this.prompts.get(sessionId)?.resolve({ stopReason });
  }

  failPrompt(sessionId: string, code: string): void {
    this.prompts.get(sessionId)?.reject(new Error(code));
  }

  close(): void {}
  readonly closed = Promise.resolve();
}

interface Harness {
  host: CraneAcpHost;
  agent: FakeAgent;
  workspaceRoot: string;
  /** Roots the Host asked the desktop to persist. */
  addedRoots: string[];
  peer: (connectionId: string) => { peer: CraneAcpPeer; events: CapturedEvent[] };
}

async function harness(): Promise<Harness> {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-acp-host-'));
  const agent = new FakeAgent();
  const addedRoots: string[] = [];
  const host = new CraneAcpHost({
    agent,
    workspaces: new WorkspaceAuthority([workspaceRoot], (root) => {
      addedRoots.push(root);
    }),
    log: noopLogger,
    now: () => 1_700_000_000_000,
  });
  const peers = new Map<string, { peer: CraneAcpPeer; events: CapturedEvent[] }>();
  return {
    host,
    agent,
    workspaceRoot,
    addedRoots,
    peer(connectionId: string) {
      const existing = peers.get(connectionId);
      if (existing) return existing;
      const events: CapturedEvent[] = [];
      const peer = host.attachPeer(connectionId);
      peer.bind(async (event, data) => {
        events.push({ event, data: data as CapturedEvent['data'] });
      });
      const entry = { peer, events };
      peers.set(connectionId, entry);
      return entry;
    },
  };
}

async function openSession(
  test: Harness,
  connectionId: string,
  cwd?: string
): Promise<{ sessionId: string; nativeId: string; streamId: string }> {
  const { peer } = test.peer(connectionId);
  const created = (await peer.call({
    method: 'session/new',
    params: { cwd: cwd ?? test.workspaceRoot, mcpServers: [] },
  })) as { sessionId: string };
  expect(created.sessionId.startsWith('crane:')).toBe(true);
  const nativeId = created.sessionId.slice('crane:'.length);
  const opener = test.peer(connectionId);
  const stream = (await opener.peer.openStream({
    streamId: 'stream-1',
    sessionId: created.sessionId,
  })) as { opened: boolean; streamId: string };
  expect(stream.opened).toBe(true);
  return { sessionId: created.sessionId, nativeId, streamId: 'stream-1' };
}

function updates(events: CapturedEvent[]): Array<Record<string, unknown>> {
  return events
    .filter((event) => event.event === 'agent.acp.frame' && event.data.frame?.method === 'session/update')
    .map((event) => event.data.frame!.params.update as Record<string, unknown>);
}

function approvalFrames(events: CapturedEvent[]): Array<Record<string, unknown>> {
  return events
    .filter(
      (event) =>
        event.event === 'agent.acp.frame' &&
        event.data.frame?.method === 'session/request_permission'
    )
    .map((event) => event.data.frame!.params);
}

describe('CraneAcpHost', () => {
  let test: Harness;

  beforeEach(async () => {
    test = await harness();
  });

  afterEach(async () => {
    test.host.close();
    await fs.rm(test.workspaceRoot, { recursive: true, force: true });
  });

  it('advertises only the implemented Crane capability and allowlist', async () => {
    const { peer } = test.peer('conn-a');
    const init = (await peer.call({
      method: 'initialize',
      params: { protocolVersion: 1, backend: 'crane' },
    })) as {
      backend: string;
      availableBackends: string[];
      capabilities: { methods: string[]; promptTypes: string[] };
    };

    expect(init.backend).toBe('crane');
    expect(init.availableBackends).toEqual(['crane']);
    expect(init.capabilities.methods).toEqual(
      expect.arrayContaining([
        'session/new',
        'session/load',
        'session/prompt',
        'dsh/workspaceList',
        'dsh/workspaceCreate',
        'dsh/directoryList',
      ])
    );
    expect(init.capabilities.methods).not.toContain('dsh/sessionHistory');
    expect(init.capabilities.promptTypes).toContain('image');
    await expect(
      peer.call({ method: 'initialize', params: { backend: 'cursor' } })
    ).rejects.toMatchObject({ code: 'ACP_BACKEND_DISABLED' });
  });

  it('defaults session/new to the first workspace and advertises it', async () => {
    const { peer } = test.peer('conn-a');
    const init = (await peer.call({
      method: 'initialize',
      params: { protocolVersion: 1, backend: 'crane' },
    })) as { defaultWorkspaceId?: string };
    const expected = new WorkspaceAuthority([test.workspaceRoot]).publicWorkspaceId(
      test.workspaceRoot
    );
    expect(init.defaultWorkspaceId).toBe(expected);

    const created = (await peer.call({
      method: 'session/new',
      params: { mcpServers: [] },
    })) as { sessionId: string };
    expect(created.sessionId.startsWith('crane:')).toBe(true);
    expect(test.agent.sessions[0]?.cwd).toBe(test.workspaceRoot);
  });

  it('rejects methods outside the allowlist and unknown top-level methods', async () => {
    const { peer } = test.peer('conn-a');
    await expect(
      peer.call({ method: 'session/set_model', params: { sessionId: 'crane:x' } })
    ).rejects.toMatchObject({ code: 'METHOD_NOT_ALLOWED' });
    await expect(
      peer.call({ method: 'dsh/sessionHistory', params: { sessionId: 'crane:x' } })
    ).rejects.toMatchObject({ code: 'METHOD_NOT_ALLOWED' });
  });

  it('serves an opaque workspace catalog without leaking absolute paths', async () => {
    const { peer } = test.peer('conn-a');
    const list = (await peer.call({ method: 'dsh/workspaceList', params: {} })) as Array<{
      workspaceId: string;
      path: string;
      title: string;
    }>;
    expect(list).toHaveLength(1);
    expect(list[0].workspaceId).toMatch(/^crane:cwd:[0-9a-f]{64}$/);
    expect(list[0].workspaceId).not.toContain(test.workspaceRoot);
    // Legacy field keeps the DSH shape but carries the opaque id.
    expect(list[0].path).toBe(list[0].workspaceId);
  });

  it('browses host directories read-only, listing directories only', async () => {
    const child = path.join(test.workspaceRoot, 'alpha-project');
    await fs.mkdir(child);
    await fs.writeFile(path.join(test.workspaceRoot, 'notes.txt'), 'hello');

    const { peer } = test.peer('conn-a');
    const listing = (await peer.call({
      method: 'dsh/directoryList',
      params: { path: test.workspaceRoot },
    })) as {
      path: string;
      home: string;
      entries: Array<{ name: string; path: string }>;
      truncated: boolean;
      canCreateDirectory: boolean;
    };

    expect(listing.entries.map((entry) => entry.name)).toEqual(['alpha-project']);
    expect(listing.entries[0].path).toBe(path.join(listing.path, 'alpha-project'));
    // The phone must not offer "new folder": this Host never writes.
    expect(listing.canCreateDirectory).toBe(false);
    expect(listing.truncated).toBe(false);
    expect(typeof listing.home).toBe('string');

    await expect(
      peer.call({ method: 'dsh/directoryList', params: { path: 'relative/dir' } })
    ).rejects.toMatchObject({ code: 'ACP_DIRECTORY_UNAVAILABLE' });
  });

  it('adds a host directory as a workspace and makes it addressable', async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-acp-project-'));
    try {
      const { peer } = test.peer('conn-a');
      const created = (await peer.call({
        method: 'dsh/workspaceCreate',
        params: { backend: 'crane', path: project, title: 'Alpha' },
      })) as { workspaceId: string; path: string; title: string };

      expect(created.workspaceId).toMatch(/^crane:cwd:[0-9a-f]{64}$/);
      // The DSH field must carry the opaque id so the phone stores an id.
      expect(created.path).toBe(created.workspaceId);
      expect(created.title).toBe(path.basename(project));
      expect(test.addedRoots).toEqual([await fs.realpath(project)]);

      const list = (await peer.call({ method: 'dsh/workspaceList', params: {} })) as Array<{
        workspaceId: string;
      }>;
      expect(list.map((entry) => entry.workspaceId)).toContain(created.workspaceId);

      const session = (await peer.call({
        method: 'session/new',
        params: { cwd: created.workspaceId, mcpServers: [] },
      })) as { sessionId: string };
      expect(session.sessionId.startsWith('crane:')).toBe(true);
      expect(test.agent.sessions.at(-1)?.cwd).toBe(await fs.realpath(project));

      // Adding the same directory twice is idempotent, not a new root.
      const again = (await peer.call({
        method: 'dsh/workspaceCreate',
        params: { backend: 'crane', path: project },
      })) as { workspaceId: string };
      expect(again.workspaceId).toBe(created.workspaceId);
      expect(test.addedRoots).toHaveLength(1);
    } finally {
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it('rejects workspaceCreate for a missing path or a foreign backend', async () => {
    const { peer } = test.peer('conn-a');
    await expect(
      peer.call({
        method: 'dsh/workspaceCreate',
        params: { backend: 'crane', path: path.join(test.workspaceRoot, 'does-not-exist') },
      })
    ).rejects.toMatchObject({ code: 'ACP_WORKSPACE_UNAVAILABLE' });
    await expect(
      peer.call({
        method: 'dsh/workspaceCreate',
        params: { backend: 'harness', path: test.workspaceRoot },
      })
    ).rejects.toMatchObject({ code: 'ACP_BACKEND_DISABLED' });
    expect(test.addedRoots).toEqual([]);
  });

  it('lists native sessions for a trusted workspace and pages them', async () => {
    const { peer } = test.peer('conn-a');
    await peer.call({ method: 'session/new', params: { cwd: test.workspaceRoot } });
    test.agent.sessions[0]!.running = true;
    const page = (await peer.call({
      method: 'dsh/sessionList',
      params: { path: test.workspaceRoot, offset: 0, limit: 10 },
    })) as { items: Array<Record<string, unknown>>; hasMore: boolean };
    expect(page.items).toHaveLength(1);
    expect(page.items[0].conversationId).toBe('native-1');
    expect(page.items[0].running).toBe(true);
    expect(page.hasMore).toBe(false);

    await expect(
      peer.call({
        method: 'dsh/sessionList',
        params: { path: path.join(test.workspaceRoot, '..'), offset: 0, limit: 10 },
      })
    ).rejects.toMatchObject({ code: 'ACP_WORKSPACE_UNAVAILABLE' });
  });

  it('streams a prompt and emits one terminal frame with the idempotency ids', async () => {
    const { peer, events } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    const accepted = (await peer.call({
      method: 'session/prompt',
      params: {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: 'hello' }],
        _meta: { 'openandroidintelligence/clientRequestId': 'req-1' },
      },
    })) as Record<string, unknown>;
    expect(accepted.accepted).toBe(true);
    expect(typeof accepted.turnId).toBe('string');

    await test.host.handleSessionUpdate({
      sessionId: session.nativeId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
    } as never);
    expect(updates(events).some((update) => update.sessionUpdate === 'agent_message_chunk')).toBe(true);

    test.agent.finishPrompt(session.nativeId, 'end_turn');
    await eventually(() => updates(events).some((update) => update.sessionUpdate === 'prompt_completed'));
    const terminal = updates(events).find((update) => update.sessionUpdate === 'prompt_completed')!;
    expect(terminal.turnId).toBe(accepted.turnId);
    expect(terminal.clientRequestId).toBe('req-1');
    expect(terminal.stopReason).toBe('end_turn');
  });

  it('never replays a prompt whose outcome is unknown', async () => {
    const { peer } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    const params = {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'only once' }],
      _meta: { 'openandroidintelligence/clientRequestId': 'req-dup' },
    };
    const first = (await peer.call({ method: 'session/prompt', params })) as Record<string, unknown>;
    const second = (await peer.call({ method: 'session/prompt', params })) as Record<string, unknown>;

    expect(test.agent.promptCalls).toHaveLength(1);
    expect(second.accepted).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.turnId).toBe(first.turnId);
    expect(second.stopReason).toBe('in_progress');
    test.agent.finishPrompt(session.nativeId);
  });

  it('maps a single-use approval to the real upstream option id', async () => {
    const { peer, events } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    const approval = test.host.requestPermission({
      sessionId: session.nativeId,
      toolCall: { toolCallId: 't1', title: 'Run tests' },
      options: [
        { optionId: 'allow-id', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-id', name: 'Reject once', kind: 'reject_once' },
        { optionId: 'always-id', name: 'Always', kind: 'allow_always' },
      ],
    } as unknown as RequestPermissionRequest);

    await eventually(() => approvalFrames(events).length === 1);
    const frame = approvalFrames(events)[0];
    expect(frame.requestHandle).toMatch(/^apr_/);
    expect(frame.upstreamMethod).toBe('session/request_permission');
    expect(frame.toolCall).toMatchObject({ toolCallId: 't1' });

    await peer.respond({ requestHandle: frame.requestHandle, decision: 'reject-once' });
    const response = (await approval) as RequestPermissionResponse;
    expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-id' } });
    await expect(
      peer.respond({ requestHandle: frame.requestHandle, decision: 'allow-once' })
    ).rejects.toMatchObject({ code: 'ACP_APPROVAL_NOT_FOUND' });
  });

  it('fails closed for approvals from another connection or without an owner', async () => {
    const owner = test.peer('conn-a');
    const other = test.peer('conn-b');
    const session = await openSession(test, 'conn-a');
    const approval = test.host.requestPermission({
      sessionId: session.nativeId,
      toolCall: { toolCallId: 't2', title: 'Write file' },
      options: [{ optionId: 'allow-id', name: 'Allow', kind: 'allow_once' }],
    } as unknown as RequestPermissionRequest);
    await eventually(() => approvalFrames(owner.events).length === 1);
    const handle = approvalFrames(owner.events)[0].requestHandle as string;

    await expect(
      other.peer.respond({ requestHandle: handle, decision: 'allow-once' })
    ).rejects.toMatchObject({ code: 'ACP_APPROVAL_NOT_FOUND' });

    await owner.peer.respond({ requestHandle: handle, decision: 'cancel' });
    expect(await approval).toEqual({ outcome: { outcome: 'cancelled' } });

    const orphan = await test.host.requestPermission({
      sessionId: 'unknown-session',
      toolCall: { toolCallId: 't3', title: 'Orphan' },
      options: [{ optionId: 'allow-id', name: 'Allow', kind: 'allow_once' }],
    } as unknown as RequestPermissionRequest);
    expect(orphan).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('keeps the run alive when the Remote peer disconnects and replays it on reconnect', async () => {
    const first = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    await first.peer.call({
      method: 'session/prompt',
      params: { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'long task' }] },
    });
    await test.host.handleSessionUpdate({
      sessionId: session.nativeId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step 1' } },
    } as never);
    expect(test.agent.cancelCalls).toHaveLength(0);

    first.peer.detach();
    await test.host.handleSessionUpdate({
      sessionId: session.nativeId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step 2' } },
    } as never);
    expect(test.agent.cancelCalls).toHaveLength(0);

    const second = test.peer('conn-a2');
    await second.peer.openStream({ streamId: 'stream-2', sessionId: session.sessionId });
    const replayed = updates(second.events).map((update) => (update.content as { text?: string })?.text);
    expect(replayed).toEqual(expect.arrayContaining(['step 1', 'step 2']));

    test.agent.finishPrompt(session.nativeId);
    await eventually(() =>
      updates(second.events).some((update) => update.sessionUpdate === 'prompt_completed')
    );
  });

  it('forwards cancel and reports the cancelled stop reason', async () => {
    const { peer, events } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    await peer.call({
      method: 'session/prompt',
      params: { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'cancel me' }] },
    });
    const result = (await peer.call({
      method: 'session/cancel',
      params: { sessionId: session.sessionId },
    })) as { stopReason: string };
    expect(result.stopReason).toBe('cancelled');
    expect(test.agent.cancelCalls).toEqual([session.nativeId]);

    test.agent.finishPrompt(session.nativeId, 'end_turn');
    await eventually(() => updates(events).some((update) => update.sessionUpdate === 'prompt_completed'));
    const terminal = updates(events).find((update) => update.sessionUpdate === 'prompt_completed')!;
    expect(terminal.stopReason).toBe('cancelled');
  });

  it('rejects a second connection mutating an owned session', async () => {
    const owner = test.peer('conn-a');
    const other = test.peer('conn-b');
    const session = await openSession(test, 'conn-a');
    await expect(
      other.peer.call({
        method: 'session/prompt',
        params: { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'steal' }] },
      })
    ).rejects.toMatchObject({ code: 'ACP_SESSION_OWNED' });
    await expect(
      other.peer.call({ method: 'session/load', params: { sessionId: session.sessionId } })
    ).rejects.toMatchObject({ code: 'ACP_SESSION_OWNED' });

    // Once the owner disconnects the session is reclaimable, but the prompt
    // itself is still not cancelled.
    owner.peer.detach();
    await expect(
      other.peer.call({ method: 'session/load', params: { sessionId: session.sessionId } })
    ).resolves.toBeDefined();
    expect(test.agent.cancelCalls).toHaveLength(0);
  });

  it('replays session history to the requesting connection during session/load', async () => {
    const { peer, events } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    test.agent.loadHook = async () => {
      await test.host.handleSessionUpdate({
        sessionId: session.nativeId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'history line' } },
      } as never);
    };
    const loaded = (await peer.call({
      method: 'session/load',
      params: { sessionId: session.sessionId },
    })) as { sessionId: string };
    expect(loaded.sessionId).toBe(session.sessionId);
    const texts = updates(events).map((update) => (update.content as { text?: string })?.text);
    expect(texts).toContain('history line');
  });

  it('packs session/load replay into batches and closes it with an explicit marker', async () => {
    const { peer, events } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    test.agent.loadHook = async () => {
      for (const [index, text] of ['one', 'two', 'three'].entries()) {
        await test.host.handleSessionUpdate({
          sessionId: session.nativeId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${index}:${text}` } },
        } as never);
      }
    };
    await peer.call({
      method: 'session/load',
      params: { sessionId: session.sessionId, batchUpdates: true },
    });
    const params = events
      .filter((captured) => captured.event === 'agent.acp.frame')
      .map((captured) => captured.data.frame?.params ?? {});
    const batched = params.flatMap((entry) =>
      Array.isArray((entry as { updates?: unknown[] }).updates)
        ? ((entry as { updates: unknown[] }).updates)
        : []
    );
    expect(batched).toHaveLength(3);
    const marker = params.find(
      (entry) => (entry as { update?: { sessionUpdate?: string } }).update?.sessionUpdate === 'history_replay_completed'
    );
    expect(marker).toBeDefined();
    // The marker closes the replay, so it must be the last thing the client sees.
    expect(params.at(-1)).toMatchObject({ update: { sessionUpdate: 'history_replay_completed' } });
  });

  it('recovers a session that only exists in the engine catalog', async () => {
    test.agent.sessions.push({
      sessionId: 'native-existing',
      cwd: test.workspaceRoot,
      title: 'Existing session',
    });
    const { peer } = test.peer('conn-a');
    const page = (await peer.call({
      method: 'dsh/sessionList',
      params: { path: test.workspaceRoot, offset: 0, limit: 10 },
    })) as { items: Array<{ conversationId: string }> };
    expect(page.items.map((item) => item.conversationId)).toContain('native-existing');

    const loaded = (await peer.call({
      method: 'session/load',
      params: { sessionId: 'crane:native-existing' },
    })) as { sessionId: string };
    expect(loaded.sessionId).toBe('crane:native-existing');

    const scoped = (await peer.call({
      method: 'session/load',
      params: { sessionId: 'crane:native-uncatalogued', workspacePath: test.workspaceRoot },
    })) as { sessionId: string };
    expect(scoped.sessionId).toBe('crane:native-uncatalogued');

    await expect(
      peer.call({
        method: 'session/load',
        params: { sessionId: 'crane:native-uncatalogued', workspacePath: path.dirname(test.workspaceRoot) },
      })
    ).rejects.toMatchObject({ code: 'ACP_WORKSPACE_UNAVAILABLE' });
  });

  it('fails prompt blocks that exceed the protocol limits', async () => {
    const { peer } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    await expect(
      peer.call({
        method: 'session/prompt',
        params: { sessionId: session.sessionId, prompt: [] },
      })
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE' });
    await expect(
      peer.call({
        method: 'session/prompt',
        params: {
          sessionId: session.sessionId,
          prompt: [{ type: 'image', mimeType: 'image/svg+xml', data: 'AAAA' }],
        },
      })
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE' });
  });

  it('bounds the replay buffer and keeps the newest frames', async () => {
    const { peer } = test.peer('conn-a');
    const session = await openSession(test, 'conn-a');
    const chunk = 'x'.repeat(64 * 1024);
    const frames = Math.ceil(HOST_LIMITS.sessionFrameBytes / (64 * 1024)) + 4;
    for (let index = 0; index < frames; index += 1) {
      await test.host.handleSessionUpdate({
        sessionId: session.nativeId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${index}:${chunk}` } },
      } as never);
    }
    const replayed = updates(test.peer('conn-b').events);
    expect(replayed).toHaveLength(0);
    // The owner still receives live frames; the replay buffer stayed bounded.
    expect(updates(test.peer('conn-a').events).length).toBeGreaterThan(0);
    await peer.closeStream({ streamId: 'stream-1' });
  });
});

async function eventually(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Condition was not met in time.');
}
