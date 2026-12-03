import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WebSocketConstructor } from '@agentclientprotocol/sdk/experimental/ws-client';

import type { ControlWebSocketConstructor } from '../controlChannel';
import { RemoteHostService } from '../hostService';
import { noopLogger } from '../logger';
import { MemorySecretStore } from '../secrets';
import { MockCoordinator, TestClient, WebSocket as WsWebSocket, newIdentity } from './mockCoordinator';

/**
 * Manual end-to-end smoke against a real `crane-engine serve`.
 *
 * Start an isolated engine, then run:
 *   CRANE_ENGINE_SMOKE_ACP_URL=ws://127.0.0.1:18777/acp?token=... \
 *   pnpm vitest run src/remote-host/__tests__/engine-smoke.manual.test.ts
 *
 * Skipped by default so CI never depends on a provider or a local model.
 */
const acpUrl = process.env.CRANE_ENGINE_SMOKE_ACP_URL;
const toolEnabled = process.env.CRANE_ENGINE_SMOKE_TOOL === '1';
const cancelEnabled = process.env.CRANE_ENGINE_SMOKE_CANCEL === '1';

function approvalFrames(client: TestClient): Array<Record<string, unknown>> {
  return client.events
    .filter((message) => message.type === 'event')
    .map(
      (message) =>
        (
          message.payload as {
            event: string;
            data: { frame?: { method: string; params: Record<string, unknown> } };
          }
        ).data
    )
    .filter((data) => data.frame?.method === 'session/request_permission')
    .map((data) => data.frame!.params);
}

function updates(client: TestClient): Array<Record<string, unknown>> {
  return client.events
    .filter((message) => message.type === 'event')
    .map(
      (message) =>
        (
          message.payload as {
            event: string;
            data: { frame?: { method: string; params: Record<string, unknown> } };
          }
        ).data
    )
    .filter((data) => data.frame?.method === 'session/update')
    .map((data) => data.frame!.params.update as Record<string, unknown>);
}

async function eventually<T>(probe: () => T | undefined | false, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Condition was not met in time.');
}

describe.skipIf(!acpUrl)('Remote Host against a real crane-engine', () => {
  let coordinator: MockCoordinator;
  let service: RemoteHostService;
  let workspaceRoot: string;
  let secrets: MemorySecretStore;

  beforeEach(async () => {
    coordinator = new MockCoordinator();
    await coordinator.start();
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-engine-live-'));
    secrets = new MemorySecretStore();
    service = await RemoteHostService.create({
      config: {
        enabled: true,
        baseUrl: coordinator.baseUrl,
        allowInsecureHttp: true,
        deviceName: 'Crane Live Host',
        workspaceRoots: [workspaceRoot],
        accountAccessToken: 'account-a-token',
      },
      secrets,
      log: noopLogger,
      version: 'smoke',
      reconnectMaxDelayMs: 20,
      controlWebSocket: WsWebSocket as unknown as ControlWebSocketConstructor,
      acpWebSocket: WsWebSocket as unknown as WebSocketConstructor,
      resolveAcpUrl: async () => acpUrl,
    });
    await service.start();
    await eventually(() => service.getStatus().state === 'online');
  });

  afterEach(async () => {
    await service.stop();
    await coordinator.stop();
    await fs
      .rm(workspaceRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
      .catch(() => undefined);
  }, 30_000);

  it('streams a real model turn over Relay', { timeout: 180_000 }, async () => {
    const identity = newIdentity();
    coordinator.registerClient('account-a', identity.publicKey, 'phone-live');
    const stored = await secrets.load();
    const client = new TestClient({
      coordinator,
      clientDeviceId: 'phone-live',
      clientIdentity: identity,
      hostDeviceId: service.getStatus().device!.deviceId,
      hostPublicKey: stored.identity!.publicKey,
      connectionId: 'conn-live',
    });
    await coordinator.sendControl('connect.incoming', {
      connectionId: 'conn-live',
      clientDeviceId: 'phone-live',
      clientIdentityKey: identity.publicKey,
      authorization: 'account',
      preferredTransports: ['relay'],
    });
    await eventually(() =>
      coordinator.controlFrames.some(
        (frame) =>
          frame.type === 'connect.accepted' &&
          (frame.payload as { connectionId?: string }).connectionId === 'conn-live'
      )
    );
    await client.handshake();
    await eventually(() => client.complete);

    const init = (await client.request('agent.acp.call', {
      method: 'initialize',
      params: { protocolVersion: 1, backend: 'crane' },
    })) as { backend: string; capabilities: { methods: string[] } };
    expect(init.backend).toBe('crane');

    const created = (await client.request('agent.acp.call', {
      method: 'session/new',
      params: { cwd: workspaceRoot, mcpServers: [] },
    })) as { sessionId: string; configOptions: unknown[] };
    expect(created.sessionId.startsWith('crane:')).toBe(true);

    await client.request('agent.acp.stream.open', {
      streamId: 'live',
      sessionId: created.sessionId,
    });

    const accepted = (await client.request('agent.acp.call', {
      method: 'session/prompt',
      params: {
        sessionId: created.sessionId,
        prompt: [{ type: 'text', text: 'Reply with exactly the word CRANE_OK and nothing else.' }],
        _meta: { 'openandroidintelligence/clientRequestId': 'live-1' },
      },
    })) as { turnId: string; accepted: boolean };
    expect(accepted.accepted).toBe(true);

    const terminal = (await eventually(() =>
      updates(client).find((update) => update.sessionUpdate === 'prompt_completed')
    )) as Record<string, unknown>;
    expect(terminal.turnId).toBe(accepted.turnId);
    expect(terminal.clientRequestId).toBe('live-1');
    expect(terminal.stopReason).toBe('end_turn');

    const text = updates(client)
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.content as { text?: string }).text ?? '')
      .join('');
    expect(text).toContain('CRANE_OK');

    const relayed = coordinator.relayCiphertexts.join('\n');
    expect(relayed).not.toContain('CRANE_OK');
    expect(relayed.length).toBeGreaterThan(0);
  });

  it.skipIf(!toolEnabled)(
    'completes a real tool approval through the single-use mapping',
    { timeout: 180_000 },
    async () => {
      const identity = newIdentity();
      coordinator.registerClient('account-a', identity.publicKey, 'phone-tool');
      const stored = await secrets.load();
      const client = new TestClient({
        coordinator,
        clientDeviceId: 'phone-tool',
        clientIdentity: identity,
        hostDeviceId: service.getStatus().device!.deviceId,
        hostPublicKey: stored.identity!.publicKey,
        connectionId: 'conn-tool',
      });
      await coordinator.sendControl('connect.incoming', {
        connectionId: 'conn-tool',
        clientDeviceId: 'phone-tool',
        clientIdentityKey: identity.publicKey,
        authorization: 'account',
        preferredTransports: ['relay'],
      });
      await eventually(() =>
        coordinator.controlFrames.some(
          (frame) =>
            frame.type === 'connect.accepted' &&
            (frame.payload as { connectionId?: string }).connectionId === 'conn-tool'
        )
      );
      await client.handshake();
      await eventually(() => client.complete);

      const created = (await client.request('agent.acp.call', {
        method: 'session/new',
        params: { cwd: workspaceRoot, mcpServers: [] },
      })) as { sessionId: string };
      await client.request('agent.acp.stream.open', {
        streamId: 'tool',
        sessionId: created.sessionId,
      });
      await client.request('agent.acp.call', {
        method: 'session/prompt',
        params: {
          sessionId: created.sessionId,
          prompt: [
            {
              type: 'text',
              text:
                'Use the developer shell tool to run exactly: echo CRANE_TOOL_OK\n' +
                'Then answer with the command output only.',
            },
          ],
          _meta: { 'openandroidintelligence/clientRequestId': 'tool-1' },
        },
      });

      const approval = (await eventually(() => {
        const frames = approvalFrames(client);
        return frames.length > 0 ? frames[0] : undefined;
      }, 120_000)) as Record<string, unknown>;
      expect(typeof approval.requestHandle).toBe('string');
      const options = approval.options as Array<{ kind: string }>;
      expect(options.some((option) => option.kind === 'allow_once')).toBe(true);

      await client.request('agent.acp.respond', {
        requestHandle: approval.requestHandle as string,
        decision: 'allow-once',
      });

      const terminal = (await eventually(
        () => updates(client).find((update) => update.sessionUpdate === 'prompt_completed'),
        120_000
      )) as Record<string, unknown>;
      expect(terminal.stopReason).toBe('end_turn');
    }
  );

  it.skipIf(!cancelEnabled)(
    'forwards cancel and reports a cancelled turn',
    { timeout: 180_000 },
    async () => {
      const identity = newIdentity();
      coordinator.registerClient('account-a', identity.publicKey, 'phone-cancel');
      const stored = await secrets.load();
      const client = new TestClient({
        coordinator,
        clientDeviceId: 'phone-cancel',
        clientIdentity: identity,
        hostDeviceId: service.getStatus().device!.deviceId,
        hostPublicKey: stored.identity!.publicKey,
        connectionId: 'conn-cancel',
      });
      await coordinator.sendControl('connect.incoming', {
        connectionId: 'conn-cancel',
        clientDeviceId: 'phone-cancel',
        clientIdentityKey: identity.publicKey,
        authorization: 'account',
        preferredTransports: ['relay'],
      });
      await eventually(() =>
        coordinator.controlFrames.some(
          (frame) =>
            frame.type === 'connect.accepted' &&
            (frame.payload as { connectionId?: string }).connectionId === 'conn-cancel'
        )
      );
      await client.handshake();
      await eventually(() => client.complete);

      const created = (await client.request('agent.acp.call', {
        method: 'session/new',
        params: { cwd: workspaceRoot, mcpServers: [] },
      })) as { sessionId: string };
      await client.request('agent.acp.stream.open', {
        streamId: 'cancel',
        sessionId: created.sessionId,
      });
      await client.request('agent.acp.call', {
        method: 'session/prompt',
        params: {
          sessionId: created.sessionId,
          prompt: [
            {
              type: 'text',
              text: 'Count from 1 to 500, one number per line, with no other text.',
            },
          ],
          _meta: { 'openandroidintelligence/clientRequestId': 'cancel-1' },
        },
      });
      const cancel = (await client.request('agent.acp.call', {
        method: 'session/cancel',
        params: { sessionId: created.sessionId },
      })) as { stopReason: string };
      expect(cancel.stopReason).toBe('cancelled');

      const terminal = (await eventually(
        () => updates(client).find((update) => update.sessionUpdate === 'prompt_completed'),
        120_000
      )) as Record<string, unknown>;
      expect(terminal.stopReason).toBe('cancelled');
    }
  );
});
