import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { WebSocketConstructor } from '@agentclientprotocol/sdk/experimental/ws-client';

import type { ControlWebSocketConstructor } from '../controlChannel';
import type { RemoteHostConfig } from '../config';
import { RemoteHostService, type RemoteHostStatus } from '../hostService';
import { noopLogger } from '../logger';
import { MemorySecretStore } from '../secrets';
import { MockAcpServer } from './mockAcpServer';
import { MockCoordinator, TestClient, WebSocket as WsWebSocket, newIdentity } from './mockCoordinator';

interface FrameEvent {
  streamId: string;
  frame: { method: string; params: Record<string, unknown> };
}

function frameEvents(client: TestClient, method: string): FrameEvent[] {
  return client.events
    .filter((message) => message.type === 'event')
    .map((message) => (message.payload as { event: string; data: FrameEvent }).data)
    .filter((data) => data.frame?.method === method);
}

function updates(client: TestClient): Array<Record<string, unknown>> {
  return frameEvents(client, 'session/update').map((data) => data.frame.params.update as Record<string, unknown>);
}

async function eventually<T>(
  probe: () => T | undefined | false,
  timeoutMs = 5000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Condition was not met in time.');
}

async function waitForStatus(
  service: RemoteHostService,
  state: RemoteHostStatus['state'],
  timeoutMs = 5000
): Promise<RemoteHostStatus> {
  return eventually(
    () => (service.getStatus().state === state ? service.getStatus() : undefined),
    timeoutMs
  );
}

async function createService(
  coordinator: MockCoordinator,
  acp: MockAcpServer,
  workspaceRoot: string,
  secrets: MemorySecretStore,
  accountToken = 'account-a-token'
): Promise<RemoteHostService> {
  const config: RemoteHostConfig = {
    enabled: true,
    baseUrl: coordinator.baseUrl,
    allowInsecureHttp: true,
    deviceName: 'Crane Test Host',
    workspaceRoots: [workspaceRoot],
    accountAccessToken: accountToken,
  };
  return RemoteHostService.create({
    config,
    secrets,
    log: noopLogger,
    version: 'test-version',
    reconnectMaxDelayMs: 20,
    controlWebSocket: WsWebSocket as unknown as ControlWebSocketConstructor,
    acpWebSocket: WsWebSocket as unknown as WebSocketConstructor,
    resolveAcpUrl: async () => acp.acpUrl,
  });
}

async function openTunnel(
  coordinator: MockCoordinator,
  client: TestClient
): Promise<void> {
  await coordinator.sendControl('connect.incoming', {
    connectionId: client.options.connectionId,
    clientDeviceId: client.options.clientDeviceId,
    clientIdentityKey: client.options.clientIdentity.publicKey,
    authorization: 'account',
    preferredTransports: ['relay'],
  });
  await eventually(() =>
    coordinator.controlFrames.some(
      (frame) =>
        frame.type === 'connect.accepted' &&
        (frame.payload as { connectionId?: string }).connectionId === client.options.connectionId
    )
  );
  await client.handshake();
  await eventually(() => client.complete);
}

describe('RemoteHostService over the DSH Remote v1 Relay', () => {
  let coordinator: MockCoordinator;
  let acp: MockAcpServer;
  let workspaceRoot: string;
  let secrets: MemorySecretStore;
  let service: RemoteHostService;
  let hostDeviceId: string;
  let hostPublicKey: string;

  beforeEach(async () => {
    coordinator = new MockCoordinator();
    await coordinator.start();
    acp = new MockAcpServer();
    await acp.start();
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-remote-e2e-'));
    secrets = new MemorySecretStore();
    service = await createService(coordinator, acp, workspaceRoot, secrets);
    await service.start();
    const online = await waitForStatus(service, 'online');
    hostDeviceId = online.device!.deviceId;
    const stored = await secrets.load();
    hostPublicKey = stored.identity!.publicKey;
  });

  afterEach(async () => {
    await service.stop();
    await acp.stop();
    await coordinator.stop();
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  it('completes a permission-gated conversation over an opaque Relay', async () => {
    acp.requirePermission = true;
    const clientIdentity = newIdentity();
    coordinator.registerClient('account-a', clientIdentity.publicKey, 'phone-a');
    const client = new TestClient({
      coordinator,
      clientDeviceId: 'phone-a',
      clientIdentity,
      hostDeviceId,
      hostPublicKey,
      connectionId: 'conn-1',
    });
    await openTunnel(coordinator, client);

    const init = (await client.request('agent.acp.call', {
      method: 'initialize',
      params: { protocolVersion: 1, backend: 'crane' },
    })) as Record<string, unknown>;
    expect(init.backend).toBe('crane');

    const describe = (await client.request('harness.transport.describe', {})) as {
      capabilities: string[];
      workspaceTypes: Array<{ id: string; available: boolean }>;
    };
    expect(describe.capabilities).toContain('agent.acp.crane.v1');
    expect(describe.workspaceTypes[0]).toMatchObject({ id: 'crane', available: true });

    const workspaces = (await client.request('agent.acp.call', {
      method: 'dsh/workspaceList',
      params: {},
    })) as Array<{ workspaceId: string; path: string; title: string }>;
    expect(workspaces[0].workspaceId).toMatch(/^crane:cwd:[0-9a-f]{64}$/);
    expect(workspaces[0].workspaceId).not.toContain(workspaceRoot);
    expect(workspaces[0].path).toBe(workspaces[0].workspaceId);

    const created = (await client.request('agent.acp.call', {
      method: 'session/new',
      params: { cwd: workspaces[0].workspaceId, mcpServers: [] },
    })) as { sessionId: string; configOptions: unknown[] };
    expect(created.sessionId.startsWith('crane:')).toBe(true);
    expect(created.configOptions).toHaveLength(1);

    // Legacy absolute-path input remains accepted for migration only.
    const legacy = (await client.request('agent.acp.call', {
      method: 'session/new',
      params: { cwd: workspaceRoot, mcpServers: [] },
    })) as { sessionId: string };
    expect(legacy.sessionId.startsWith('crane:')).toBe(true);

    await client.request('agent.acp.stream.open', {
      streamId: 'stream-1',
      sessionId: created.sessionId,
    });

    const accepted = (await client.request('agent.acp.call', {
      method: 'session/prompt',
      params: {
        sessionId: created.sessionId,
        prompt: [{ type: 'text', text: 'please run the tests' }],
        _meta: { 'openandroidintelligence/clientRequestId': 'e2e-req-1' },
      },
    })) as Record<string, unknown>;
    expect(accepted.accepted).toBe(true);

    const permission = (await eventually(() => {
      const frames = frameEvents(client, 'session/request_permission');
      return frames.length > 0 ? frames[0] : undefined;
    })) as FrameEvent;
    const handle = permission.frame.params.requestHandle as string;
    expect(handle).toMatch(/^apr_/);
    expect((permission.frame.params.toolCall as { title: string }).title).toBe('Run the test suite');

    await client.request('agent.acp.respond', { requestHandle: handle, decision: 'allow-once' });
    await eventually(() => acp.lastPermissionOutcome !== undefined);
    expect(acp.lastPermissionOutcome).toEqual({
      outcome: 'selected',
      optionId: 'allow-once-id',
    });

    const terminal = (await eventually(() => {
      return updates(client).find((update) => update.sessionUpdate === 'prompt_completed');
    })) as Record<string, unknown>;
    expect(terminal.stopReason).toBe('end_turn');
    expect(terminal.turnId).toBe(accepted.turnId);
    expect(terminal.clientRequestId).toBe('e2e-req-1');

    const chunks = updates(client)
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.content as { text?: string }).text);
    expect(chunks).toEqual(
      expect.arrayContaining(['engine reply chunk 1', 'engine reply chunk 2'])
    );
    expect(acp.promptCount).toBe(1);

    // Relay must only ever carry Noise ciphertext.
    expect(coordinator.relayCiphertexts.length).toBeGreaterThan(0);
    for (const ciphertext of coordinator.relayCiphertexts) {
      expect(ciphertext).not.toContain('engine reply');
      expect(ciphertext).not.toContain('please run the tests');
      expect(ciphertext).not.toContain('configOptions');
    }
  });

  it('rejects a cross-account peer and a forged identity key', async () => {
    const clientIdentity = newIdentity();
    coordinator.registerClient('account-b', clientIdentity.publicKey, 'phone-b');
    await coordinator.sendControl('connect.incoming', {
      connectionId: 'conn-cross',
      clientDeviceId: 'phone-b',
      clientIdentityKey: clientIdentity.publicKey,
      authorization: 'account',
      preferredTransports: ['relay'],
    });
    await eventually(() =>
      coordinator.controlFrames.some(
        (frame) =>
          frame.type === 'connect.rejected' &&
          (frame.payload as { connectionId?: string }).connectionId === 'conn-cross' &&
          (frame.payload as { code?: string }).code === 'membership'
      )
    );

    const forged = newIdentity();
    await coordinator.sendControl('connect.incoming', {
      connectionId: 'conn-forged',
      clientDeviceId: 'phone-b',
      clientIdentityKey: forged.publicKey,
      authorization: 'account',
      preferredTransports: ['relay'],
    });
    await eventually(() =>
      coordinator.controlFrames.some(
        (frame) =>
          frame.type === 'connect.rejected' &&
          (frame.payload as { connectionId?: string }).connectionId === 'conn-forged'
      )
    );

    await coordinator.sendControl('connect.incoming', {
      connectionId: 'conn-ghost',
      clientDeviceId: 'ghost-device',
      clientIdentityKey: newIdentity().publicKey,
      authorization: 'account',
      preferredTransports: ['relay'],
    });
    await eventually(() =>
      coordinator.controlFrames.some(
        (frame) =>
          frame.type === 'connect.rejected' &&
          (frame.payload as { connectionId?: string }).connectionId === 'conn-ghost' &&
          (frame.payload as { code?: string }).code === 'membership'
      )
    );
    expect(service.getStatus().peers).toHaveLength(0);
  });

  it('keeps the run alive across a disconnect and never replays the prompt', async () => {
    acp.holdPrompts = true;
    const clientIdentity = newIdentity();
    coordinator.registerClient('account-a', clientIdentity.publicKey, 'phone-a');
    const first = new TestClient({
      coordinator,
      clientDeviceId: 'phone-a',
      clientIdentity,
      hostDeviceId,
      hostPublicKey,
      connectionId: 'conn-run-1',
    });
    await openTunnel(coordinator, first);

    const created = (await first.request('agent.acp.call', {
      method: 'session/new',
      params: { cwd: workspaceRoot, mcpServers: [] },
    })) as { sessionId: string };
    await first.request('agent.acp.stream.open', { streamId: 's1', sessionId: created.sessionId });
    const accepted = (await first.request('agent.acp.call', {
      method: 'session/prompt',
      params: {
        sessionId: created.sessionId,
        prompt: [{ type: 'text', text: 'long running task' }],
        _meta: { 'openandroidintelligence/clientRequestId': 'e2e-hold-1' },
      },
    })) as Record<string, unknown>;
    await eventually(() => updates(first).some((update) => update.sessionUpdate === 'agent_message_chunk'));

    // The coordinator tells the Host that this client's connection went away.
    await coordinator.sendControl('error', {
      code: 'CONNECTION_FAILED',
      message: 'client disconnected',
      retryable: true,
      connectionId: 'conn-run-1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(acp.cancelCount).toBe(0);
    expect(acp.promptCount).toBe(1);
    expect(service.getStatus().peers).toHaveLength(0);

    const second = new TestClient({
      coordinator,
      clientDeviceId: 'phone-a',
      clientIdentity,
      hostDeviceId,
      hostPublicKey,
      connectionId: 'conn-run-2',
    });
    await openTunnel(coordinator, second);
    await second.request('agent.acp.stream.open', {
      streamId: 's2',
      sessionId: created.sessionId,
    });
    const replayed = updates(second)
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.content as { text?: string }).text);
    expect(replayed).toEqual(
      expect.arrayContaining(['engine reply chunk 1', 'engine reply chunk 2'])
    );

    const duplicate = (await second.request('agent.acp.call', {
      method: 'session/prompt',
      params: {
        sessionId: created.sessionId,
        prompt: [{ type: 'text', text: 'long running task' }],
        _meta: { 'openandroidintelligence/clientRequestId': 'e2e-hold-1' },
      },
    })) as Record<string, unknown>;
    expect(duplicate.accepted).toBe(false);
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.turnId).toBe(accepted.turnId);

    acp.finishPrompt('end_turn');
    await eventually(() =>
      updates(second).some((update) => update.sessionUpdate === 'prompt_completed')
    );
    expect(acp.promptCount).toBe(1);
    expect(acp.cancelCount).toBe(0);
  });

  it('fails closed when the device is revoked', async () => {
    const clientIdentity = newIdentity();
    coordinator.registerClient('account-a', clientIdentity.publicKey, 'phone-a');
    const client = new TestClient({
      coordinator,
      clientDeviceId: 'phone-a',
      clientIdentity,
      hostDeviceId,
      hostPublicKey,
      connectionId: 'conn-revoke',
    });
    await openTunnel(coordinator, client);
    expect(service.getStatus().peers).toHaveLength(1);

    await coordinator.sendControl('error', {
      code: 'DEVICE_REVOKED',
      message: 'revoked',
      retryable: false,
    });
    await waitForStatus(service, 'revoked');
    expect(service.getStatus().peers).toHaveLength(0);
    const stored = await secrets.load();
    expect(stored.credentials).toBeUndefined();
  });

  it('rotates the device token after a 4002 control close', async () => {
    const before = await waitForStatus(service, 'online');
    expect(before.device!.deviceId).toBe(hostDeviceId);
    coordinator.hostSocket?.close(4002, 'AUTH_INVALID');
    await eventually(() => service.getStatus().state === 'online' && coordinator.refreshCount > 0, 8000);
    expect(coordinator.refreshCount).toBeGreaterThanOrEqual(1);
  });

  it('reconnects after the coordinator replaces the control connection', async () => {
    await waitForStatus(service, 'online');
    coordinator.hostSocket?.close(4003, 'CONNECTION_REPLACED');
    await eventually(
      () => service.getStatus().state === 'online' && coordinator.hostSocket?.readyState === 1,
      8000
    );
  });

  it('keeps retrying when a token refresh fails with 500', async () => {
    await waitForStatus(service, 'online');
    coordinator.failNextRefresh = true;
    coordinator.hostSocket?.close(4002, 'AUTH_INVALID');
    await eventually(() => coordinator.refreshFailureCount > 0, 8000);
    await waitForStatus(service, 'online', 10_000);
  });

  it('registers two desktops under one account with distinct device ids', async () => {
    const secondSecrets = new MemorySecretStore();
    const second = await createService(coordinator, acp, workspaceRoot, secondSecrets);
    await second.start();
    await waitForStatus(second, 'online');
    try {
      const ids = [service.getStatus().device!.deviceId, second.getStatus().device!.deviceId];
      expect(new Set(ids).size).toBe(2);
      for (const id of ids) {
        expect(coordinator.devices.get(id)?.account).toBe('account-a');
        expect(coordinator.devices.get(id)?.role).toBe('host');
      }
    } finally {
      await second.stop();
    }
    // The first host reconnects after the mock coordinator's single control
    // socket was replaced; the service is still healthy.
    await eventually(() => service.getStatus().state !== 'error', 5000);
  });

  it('revokes the device and clears local credentials when asked', async () => {
    const before = await secrets.load();
    expect(before.credentials).toBeDefined();
    await service.revoke();
    expect(service.getStatus().state).toBe('revoked');
    expect(coordinator.devices.get(hostDeviceId)?.revoked).toBe(true);
    const after = await secrets.load();
    expect(after.credentials).toBeUndefined();
    expect(after.identity).toBeUndefined();
  });

  it('keeps the control channel alive with heartbeat ping/pong', async () => {
    coordinator.heartbeatIntervalMs = 40;
    // The running connection negotiated the default interval; force a new one.
    coordinator.hostSocket?.close(1000, 'renegotiate');
    await eventually(() => coordinator.hostSocket?.readyState === 1, 5000);
    await eventually(() => coordinator.pingCount >= 1, 8000);
    expect(service.getStatus().state).toBe('online');
  }, 20_000);
});
