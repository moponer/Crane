import WebSocket from 'ws';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { Logger } from './gooseServe';

/**
 * The desktop's account models are exposed through a per-account
 * OpenAI-compatible provider. The provider lives in the engine registry (so
 * model pickers and sessions see it) and its Bearer token is stored by the
 * engine's secret store, never by the renderer.
 */
export const ACCOUNT_PROVIDER_NAME = 'Crane 账号';

const REQUEST_TIMEOUT_MS = 10_000;
const PROVIDER_READY_TIMEOUT_MS = 15_000;
const PROVIDER_READY_POLL_MS = 200;

interface ProviderEntry {
  providerId?: string;
  providerName?: string;
  providerType?: string;
  configured?: boolean;
  defaultModel?: string;
}

export interface AccountProviderInput {
  /** Public service origin, for example `https://hermix.cssso.com`. */
  baseUrl: string;
  /** Better Auth account Bearer used by the engine's OpenAI provider. */
  token: string;
  /** Public model ids from `/v1/config/models`. */
  models: string[];
  /** Per-model context windows declared by the account catalog, keyed by model id. */
  modelContextLimits?: Record<string, number>;
  /** Per-model vision support from the account catalog (`capabilities` has `image`). */
  modelVision?: Record<string, boolean>;
  /** Directory holding engine custom-provider JSON files, used to persist vision flags. */
  customProvidersDir?: string;
  defaultModelId?: string | null;
  logger: Logger;
}

type JsonRpcError = { code: number; message: string; data?: unknown };
type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcError;
};

class AcpRpcClient {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (raw) => this.onMessage(raw.toString()));
    socket.on('close', () => this.rejectAll(new Error('ACP connection closed')));
    socket.on('error', () => this.rejectAll(new Error('ACP connection failed')));
  }

  static async connect(acpUrl: string): Promise<AcpRpcClient> {
    const socket = new WebSocket(acpUrl, {
      // The local engine uses a self-signed loopback certificate whose
      // fingerprint is pinned by the main process before this connection.
      rejectUnauthorized: false,
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ACP connection timed out')), REQUEST_TIMEOUT_MS);
      socket.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return new AcpRpcClient(socket);
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request timed out: ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  close(): void {
    this.rejectAll(new Error('ACP client closed'));
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }

  private onMessage(raw: string): void {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(raw) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.id === undefined || message.id === null || message.method !== undefined) return;
    const id = typeof message.id === 'number' ? message.id : Number(message.id);
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (message.error !== undefined) {
      pending.reject(
        new Error(
          `${message.error.message}${message.error.data === undefined ? '' : ` (${String(message.error.data)})`}`
        )
      );
      return;
    }
    pending.resolve(message.result);
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}

const syncQueue = new Map<string, Promise<string | null>>();

/**
 * Persists per-model `supports_vision` into an engine custom-provider file.
 *
 * The ACP custom-provider DTO only carries model names, so vision support has
 * to be written next to the provider config. A boolean applies to every model;
 * a map overrides the models it names and keeps the rest unchanged.
 */
export async function writeCustomProviderVision(
  dir: string,
  providerId: string,
  vision: Record<string, boolean> | boolean
): Promise<boolean> {
  const file = path.join(dir, `${providerId}.json`);
  try {
    const config = JSON.parse(await fs.readFile(file, 'utf8')) as {
      models?: Array<Record<string, unknown>>;
    };
    if (!Array.isArray(config.models)) return false;
    config.models = config.models.map((model) => {
      const name = typeof model.name === 'string' ? model.name : '';
      const current = typeof model.supports_vision === 'boolean' ? model.supports_vision : false;
      const next =
        typeof vision === 'boolean'
          ? vision
          : Object.prototype.hasOwnProperty.call(vision, name)
            ? Boolean(vision[name])
            : current;
      return { ...model, supports_vision: next };
    });
    await fs.writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}


/** Reads the engine's current default provider/model. */
export async function readAcpDefaults(
  acpUrl: string
): Promise<{ providerId: string; modelId: string | null; providerName?: string } | null> {
  const client = await AcpRpcClient.connect(acpUrl);
  try {
    await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'crane-desktop', version: '1' },
    });
    const response = (await client.request('_goose/unstable/defaults/read')) as
      | { providerId?: unknown; modelId?: unknown }
      | undefined;
    if (typeof response?.providerId !== 'string') return null;
    const list = (await client.request('_goose/unstable/providers/list')) as
      | { entries?: ProviderEntry[] }
      | undefined;
    const entry = (list?.entries ?? []).find((item) => item.providerId === response.providerId);
    return {
      providerId: response.providerId,
      modelId: typeof response.modelId === 'string' ? response.modelId : null,
      ...(entry?.providerName ? { providerName: entry.providerName } : {}),
    };
  } finally {
    client.close();
  }
}

/** Serializes syncs for one engine so login/startup never race each other. */
export function syncAccountProvider(acpUrl: string, input: AccountProviderInput): Promise<string | null> {
  const previous = syncQueue.get(acpUrl) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => syncNow(acpUrl, input));
  syncQueue.set(acpUrl, next);
  const cleanup = () => {
    if (syncQueue.get(acpUrl) === next) syncQueue.delete(acpUrl);
  };
  next.then(cleanup, cleanup);
  return next;
}

async function syncNow(acpUrl: string, input: AccountProviderInput): Promise<string | null> {
  if (input.models.length === 0) {
    input.logger.info('[account-provider] no models returned by the account; skipping provider sync');
    return null;
  }
  const client = await AcpRpcClient.connect(acpUrl);
  try {
    await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'crane-desktop', version: '1' },
    });

    const provider = {
      engine: 'openai',
      displayName: ACCOUNT_PROVIDER_NAME,
      apiUrl: `${input.baseUrl.replace(/\/+$/, '')}/v1`,
      apiKey: input.token,
      models: input.models,
      // 账号网关聚合多家上游模型，引擎无法从模型名推断窗口大小；
      // 把云端声明的 contextWindow 一并下发，避免统一落到 128K 兜底。
      modelContextLimits: input.modelContextLimits ?? {},
      supportsStreaming: true,
      headers: {},
      requiresAuth: true,
      catalogProviderId: null,
      basePath: null,
      toolshim: false,
      preservesThinking: false,
    };

    const existing = await findAccountProvider(client);
    let providerId: string;
    if (existing?.providerId !== undefined) {
      providerId = existing.providerId;
      await client.request('_goose/unstable/providers/custom/update', {
        providerId,
        ...provider,
      });
    } else {
      const created = (await client.request(
        '_goose/unstable/providers/custom/create',
        provider
      )) as { providerId?: unknown };
      if (typeof created?.providerId !== 'string') {
        throw new Error('The engine did not return a provider id for the account models.');
      }
      providerId = created.providerId;
    }

    if (input.customProvidersDir && input.modelVision) {
      const patched = await writeCustomProviderVision(
        input.customProvidersDir,
        providerId,
        input.modelVision
      );
      if (patched) {
        // Reload so the engine registers the per-model vision flags. A failure
        // here only postpones the flags to the next reload; the provider itself
        // is already usable.
        try {
          await client.request('_goose/unstable/providers/custom/update', {
            providerId,
            ...provider,
          });
        } catch (error) {
          input.logger.error('[account-provider] vision flags reload failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    await waitForProviderReady(client, providerId);

    if (input.defaultModelId && input.models.includes(input.defaultModelId)) {
      await client.request('_goose/unstable/defaults/save', {
        providerId,
        modelId: input.defaultModelId,
      });
    }
    input.logger.info('[account-provider] account models synced', {
      models: input.models.length,
      defaultModelId: input.defaultModelId ?? null,
    });
    return providerId;
  } finally {
    client.close();
  }
}

async function findAccountProvider(client: AcpRpcClient): Promise<ProviderEntry | undefined> {
  const response = (await client.request('_goose/unstable/providers/list')) as
    | { entries?: ProviderEntry[] }
    | undefined;
  return (response?.entries ?? []).find((entry) => entry.providerName === ACCOUNT_PROVIDER_NAME);
}

async function waitForProviderReady(client: AcpRpcClient, providerId: string): Promise<void> {
  const deadline = Date.now() + PROVIDER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = (await client.request('_goose/unstable/providers/list', {
      providerIds: [providerId],
    })) as { entries?: ProviderEntry[] } | undefined;
    const entry = response?.entries?.find((item) => item.providerId === providerId);
    if (entry?.configured === true) return;
    await new Promise((resolve) => setTimeout(resolve, PROVIDER_READY_POLL_MS));
  }
}

const removeQueue = new Map<string, Promise<void>>();

/** Removes the account provider and restores a usable default provider. */
export function removeAccountProvider(
  acpUrl: string,
  previous: { providerId: string; modelId: string | null } | null,
  logger: Logger
): Promise<void> {
  const queued = removeQueue.get(acpUrl) ?? Promise.resolve();
  const next = queued.catch(() => undefined).then(() => removeNow(acpUrl, previous, logger));
  removeQueue.set(acpUrl, next);
  const cleanup = () => {
    if (removeQueue.get(acpUrl) === next) removeQueue.delete(acpUrl);
  };
  next.then(cleanup, cleanup);
  return next;
}

async function removeNow(
  acpUrl: string,
  previous: { providerId: string; modelId: string | null } | null,
  logger: Logger
): Promise<void> {
  const client = await AcpRpcClient.connect(acpUrl);
  try {
    await client.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'crane-desktop', version: '1' },
    });

    const accountProvider = await findAccountProvider(client);
    const accountId = accountProvider?.providerId;
    const candidates = [
      previous?.providerId === accountId ? null : previous,
      { providerId: 'magpie', modelId: null },
    ].filter((item): item is { providerId: string; modelId: string | null } => item !== null);

    let restored = false;
    for (const candidate of candidates) {
      const entries = (await client.request('_goose/unstable/providers/list', {
        providerIds: [candidate.providerId],
      })) as { entries?: ProviderEntry[] };
      const entry = entries?.entries?.find((item) => item.providerId === candidate.providerId);
      if (entry?.configured !== true) continue;
      await client.request('_goose/unstable/defaults/save', {
        providerId: candidate.providerId,
        modelId: candidate.modelId ?? entry.defaultModel ?? null,
      });
      restored = true;
      break;
    }
    if (!restored) {
      await client.request('_goose/unstable/defaults/clear').catch(() => undefined);
    }

    if (accountId !== undefined) {
      await client.request('_goose/unstable/providers/custom/delete', {
        providerId: accountId,
      });
    }
    logger.info('[account-provider] account provider removed');
  } finally {
    client.close();
  }
}
