import { randomUUID } from 'node:crypto';

import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
} from '@agentclientprotocol/sdk/unstable';

import {
  CRANE_BACKEND_ID,
  CRANE_HOST_CAPABILITIES,
  CRANE_ACP_METHODS,
  HOST_LIMITS,
  PROMPT_TERMINAL_UPDATES,
} from '../constants';
import type { RemoteHostLogger } from '../logger';
import type { WorkspaceAuthority, WorkspaceEntry } from '../workspaces';
import { WorkspaceError } from '../workspaces';
import type { DirectoryListing } from '../directories';
import { listHostDirectory } from '../directories';
import type { AcpAgent, AcpPromptBlock, AcpSessionInfo } from './agent';
import {
  RemoteRpcError,
  errorCode,
  isRecord,
  optionalInteger,
  optionalString,
  requireRecord,
  requireString,
} from './validate';

export type AcpEventName = 'agent.acp.frame' | 'agent.acp.stream.closed' | 'agent.acp.catalog.changed';

/**
 * Cloud Relay closes a peer that sends more than 120 frames or 16 MiB in one
 * second (crane-cloud `Gateway.checkRate`). `session/load` replays the whole
 * history as individual `session/update` notifications, which easily exceeds
 * that burst and disconnects the Host mid-load, so keep a safety margin.
 */
const OUTBOUND_FRAME_BUDGET = 90;
const OUTBOUND_BYTE_BUDGET = 4 * 1024 * 1024;

export interface AcpPeerChannel {
  readonly connectionId: string;
  publish(event: AcpEventName, data: unknown): Promise<void>;
}

interface BufferedFrame {
  method: string;
  params: unknown;
  bytes: number;
  at: number;
  clientRequestId?: string;
  turnId?: string;
}

interface SessionState {
  nativeId: string;
  cwd: string;
  title?: string;
  owner?: string;
  running: boolean;
  turnId?: string;
  turnClientRequestId?: string;
  cancelRequested: boolean;
  buffer: BufferedFrame[];
  bufferBytes: number;
  loading: boolean;
  updatedAt: number;
  lastTerminal?: { turnId: string; stopReason: string; at: number };
}

interface PendingApproval {
  handle: string;
  nativeId: string;
  connectionId: string;
  options: Array<{ optionId: string; kind: string }>;
  /** Original upstream frame params, replayed on stream re-open. */
  frameParams: Record<string, unknown>;
  resolve: (response: RequestPermissionResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface TurnRecord {
  turnId: string;
  clientRequestId: string;
  nativeId: string;
  status: 'running' | 'finished';
  stopReason?: string;
  acceptedAt: number;
}

interface PromptFrameOrigin {
  connectionId: string;
  clientRequestId?: string;
  turnId: string;
}

export interface CraneAcpHostOptions {
  agent: AcpAgent;
  workspaces: WorkspaceAuthority;
  log: RemoteHostLogger;
  now?: () => number;
}

export class CraneAcpHost {
  private readonly agent: AcpAgent;
  private readonly workspaces: WorkspaceAuthority;
  private readonly log: RemoteHostLogger;
  private readonly now: () => number;
  private readonly peers = new Map<string, AcpPeerChannel>();
  private readonly sessions = new Map<string, SessionState>();
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly turns = new Map<string, TurnRecord>();
  private readonly loadSinks = new Map<string, (notification: SessionNotification) => Promise<void>>();
  /** Per-connection outbound budget so a replay cannot trip the Relay limiter. */
  private readonly outbound = new Map<
    string,
    { startedAt: number; frames: number; bytes: number; tail: Promise<void> }
  >();
  private closed = false;

  constructor(options: CraneAcpHostOptions) {
    this.agent = options.agent;
    this.workspaces = options.workspaces;
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  get initializeResult(): Record<string, unknown> {
    return this.agent.initializeResult;
  }

  attachPeer(connectionId: string): CraneAcpPeer {
    if (this.closed) throw new RemoteRpcError('ACP_CONNECTION_CLOSED', 'The ACP host is closed.');
    if (!this.peers.has(connectionId) && this.peers.size >= HOST_LIMITS.maxPeers) {
      throw new RemoteRpcError('RATE_LIMITED', 'Too many Remote ACP peers are active.');
    }
    const peer = new CraneAcpPeer(connectionId, this);
    this.peers.set(connectionId, peer.channel);
    return peer;
  }

  detachPeer(connectionId: string): void {
    this.peers.delete(connectionId);
    for (const state of this.sessions.values()) {
      if (state.owner === connectionId) {
        // Disconnect releases the subscription/ownership, never the run.
        state.owner = undefined;
      }
    }
    for (const [handle, approval] of [...this.approvals]) {
      if (approval.connectionId !== connectionId) continue;
      this.deleteApproval(handle);
      approval.resolve(cancelledOutcome());
    }
    // Only this connection's replay sinks belong to it.
    for (const key of [...this.loadSinks.keys()]) {
      if (key.startsWith(`${connectionId}\0`)) this.loadSinks.delete(key);
    }
    this.outbound.delete(connectionId);
    this.log.info('remote ACP peer detached', { connection: correlation(connectionId) });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [handle, approval] of [...this.approvals]) {
      this.deleteApproval(handle);
      approval.resolve(cancelledOutcome());
    }
    this.loadSinks.clear();
    this.outbound.clear();
    this.peers.clear();
    this.sessions.clear();
    this.turns.clear();
  }

  transportDescription(): Record<string, unknown> {
    return {
      capabilities: [...CRANE_HOST_CAPABILITIES],
      workspaceTypes: [
        {
          id: CRANE_BACKEND_ID,
          name: 'Crane Desktop',
          capability: `agent.acp.${CRANE_BACKEND_ID}.v1`,
          available: !this.closed,
        },
      ],
    };
  }

  // ---------------------------------------------------------------- ACP calls

  async call(connectionId: string, input: unknown): Promise<unknown> {
    const envelope = requireRecord(input, 'The ACP call envelope is invalid.');
    const method = envelope.method;
    if (
      typeof method !== 'string' ||
      !(CRANE_ACP_METHODS as readonly string[]).includes(method) ||
      Object.keys(envelope).some((key) => key !== 'method' && key !== 'params')
    ) {
      throw new RemoteRpcError('METHOD_NOT_ALLOWED', 'The ACP method is not allowlisted for Remote.');
    }
    const params = envelope.params === undefined ? {} : requireRecord(envelope.params, 'The ACP parameters are invalid.');
    this.requireOpen();

    switch (method) {
      case 'initialize':
        return this.initialize(params);
      case 'dsh/workspaceList':
        return this.workspaceList(params, connectionId);
      case 'dsh/workspaceCreate':
        return this.workspaceCreate(params, connectionId);
      case 'dsh/directoryList':
        return this.directoryList(params);
      case 'dsh/sessionList':
        return this.sessionList(params, connectionId);
      case 'session/list':
        return this.listSessions(params);
      case 'session/new':
        return this.newSession(params, connectionId);
      case 'session/load':
        return this.loadSession(params, connectionId);
      case 'session/prompt':
        return this.prompt(params, connectionId);
      case 'session/cancel':
        return this.cancel(params, connectionId);
      case 'session/set_mode':
        return this.setMode(params, connectionId);
      case 'session/set_config_option':
        return this.setConfigOption(params, connectionId);
      default:
        throw new RemoteRpcError('METHOD_NOT_ALLOWED', 'The ACP method is not allowlisted for Remote.');
    }
  }

  async respond(connectionId: string, input: unknown): Promise<{ resolved: true }> {
    const envelope = requireRecord(input, 'The ACP respond envelope is invalid.');
    if (Object.keys(envelope).some((key) => !['requestHandle', 'decision', 'result'].includes(key))) {
      throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP respond envelope is invalid.');
    }
    const requestHandle = requireString(envelope.requestHandle, 128, 'The approval handle is invalid.');
    const decision = envelope.decision;
    if (decision !== 'allow-once' && decision !== 'reject-once' && decision !== 'cancel') {
      throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP approval decision is invalid.');
    }
    if (envelope.result !== undefined) {
      throw new RemoteRpcError('INVALID_MESSAGE', 'Approval results are not accepted by this Host.');
    }

    const pending = this.approvals.get(requestHandle);
    if (pending === undefined) {
      throw new RemoteRpcError(
        'ACP_APPROVAL_NOT_FOUND',
        'The approval is missing, expired, or belongs to another connection.'
      );
    }
    if (pending.connectionId !== connectionId) {
      throw new RemoteRpcError(
        'ACP_APPROVAL_NOT_FOUND',
        'The approval is missing, expired, or belongs to another connection.'
      );
    }
    const state = this.sessions.get(pending.nativeId);
    if (state === undefined || (state.owner !== undefined && state.owner !== connectionId)) {
      throw new RemoteRpcError('ACP_APPROVAL_NOT_FOUND', 'The approval scope is no longer active.');
    }

    // True single-assignment: remove before any await so a replayed decision
    // can never resolve the same upstream request twice.
    this.deleteApproval(requestHandle);

    if (decision === 'cancel') {
      pending.resolve(cancelledOutcome());
      return { resolved: true };
    }
    const kind = decision === 'allow-once' ? 'allow_once' : 'reject_once';
    const option = pending.options.find((candidate) => candidate.kind === kind);
    if (option === undefined) {
      pending.resolve(cancelledOutcome());
      throw new RemoteRpcError('INVALID_MESSAGE', 'The upstream approval has no matching single-use option.');
    }
    pending.resolve({ outcome: { outcome: 'selected', optionId: option.optionId } });
    return { resolved: true };
  }

  async openStream(connectionId: string, input: unknown): Promise<unknown> {
    const params = requireRecord(input, 'The ACP stream parameters are invalid.');
    const streamId = requireString(params.streamId, 128, 'The ACP stream id is invalid.');
    const nativeId = this.workspaces.nativeSessionId(params.sessionId);
    let state = this.sessions.get(nativeId);
    if (state === undefined) {
      // The engine may hold sessions that the current catalog page did not
      // list. A scoped workspace id lets the Client open them without trusting
      // an arbitrary path; the same allowlist validation runs here.
      const scoped = typeof params.workspacePath === 'string' ? params.workspacePath : undefined;
      if (scoped === undefined) {
        throw new RemoteRpcError('ACP_SESSION_NOT_FOUND', 'The ACP session is unknown to this Host.');
      }
      state = this.registerSession(nativeId, await this.resolveCwdParam(scoped));
    }
    this.claim(state, connectionId);
    // Only a live turn needs its buffered frames replayed. Replaying a finished
    // turn here duplicates history: the client opens a stream and then calls
    // session/load, which replays the authoritative transcript.
    if (state.running) await this.replay(connectionId, state);
    await this.deliverPendingApprovals(connectionId, state);
    return { opened: true, streamId, sessionId: this.workspaces.publicSessionId(nativeId) };
  }

  closeStream(input: unknown): { closed: true; streamId: string } {
    const params = requireRecord(input, 'The ACP stream parameters are invalid.');
    const streamId = requireString(params.streamId, 128, 'The ACP stream id is invalid.');
    return { closed: true, streamId };
  }

  // ------------------------------------------------------------------ methods

  private initialize(params: Record<string, unknown>): Record<string, unknown> {
    if (params.backend !== undefined && params.backend !== CRANE_BACKEND_ID) {
      throw new RemoteRpcError('ACP_BACKEND_DISABLED', 'The requested ACP backend is not served by this Host.');
    }
    const engineCapabilities = isRecord(this.initializeResult.agentCapabilities)
      ? this.initializeResult.agentCapabilities
      : {};
    const promptCapabilities = isRecord(engineCapabilities.promptCapabilities)
      ? engineCapabilities.promptCapabilities
      : {};
    const promptTypes: string[] = ['text'];
    if (promptCapabilities.image === true) promptTypes.push('image');
    return {
      protocolVersion:
        typeof params.protocolVersion === 'number' && Number.isSafeInteger(params.protocolVersion)
          ? params.protocolVersion
          : 1,
      agentInfo: { name: CRANE_BACKEND_ID, version: '1' },
      backend: CRANE_BACKEND_ID,
      availableBackends: [CRANE_BACKEND_ID],
      // Clients that omit `cwd` on session/new use this allowlisted workspace.
      defaultWorkspaceId: this.workspaces.publicWorkspaceId(this.workspaces.configuredRoots[0]),
      authMethods: [],
      capabilities: {
        loadSession: engineCapabilities.loadSession === true,
        promptTypes,
        methods: [...CRANE_ACP_METHODS],
      },
      agentCapabilities: engineCapabilities,
    };
  }

  private async workspaceList(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<Array<{ workspaceId: string; path: string; title: string; sessionCount?: number }>> {
    this.requireBackend(params.backend);
    let entries: WorkspaceEntry[];
    try {
      entries = await this.workspaces.list();
    } catch (error) {
      throw mapWorkspaceError(error);
    }
    this.log.debug('remote workspace catalog served', {
      connection: correlation(connectionId),
      count: entries.length,
    });
    return entries.map((entry) => ({
      workspaceId: entry.workspaceId,
      // Legacy field name used by existing DSH catalog clients. Its value is
      // the opaque workspace id, never an absolute host path.
      path: entry.workspaceId,
      title: entry.title,
    }));
  }

  /**
   * Lists directories below `params.path` for the phone's workspace picker.
   *
   * Read-only and non-recursive: only directories are returned, the page is
   * bounded by `HOST_LIMITS.directoryEntries`, and the Host never creates or
   * deletes anything. `path` may be empty, `~`, `~/x`, or an absolute path.
   */
  private async directoryList(params: Record<string, unknown>): Promise<DirectoryListing> {
    try {
      const listing = await listHostDirectory(params.path);
      this.log.debug('remote directory catalog served', {
        entries: listing.entries.length,
        truncated: listing.truncated,
      });
      return listing;
    } catch (error) {
      if (error instanceof WorkspaceError) {
        throw new RemoteRpcError(error.code, error.message);
      }
      throw new RemoteRpcError('ACP_DIRECTORY_UNAVAILABLE', 'The host directory is not available.');
    }
  }

  /**
   * Adds an existing host directory as an allowed remote workspace.
   *
   * The Client submits a real path; the response repeats the opaque
   * `workspaceId` in `path` so a catalog client stores an id, not a path.
   */
  private async workspaceCreate(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<{ workspaceId: string; path: string; title: string }> {
    this.requireBackend(params.backend);
    let entry: WorkspaceEntry;
    try {
      entry = await this.workspaces.addRoot(params.path);
    } catch (error) {
      throw mapWorkspaceError(error);
    }
    this.log.info('remote workspace added', {
      connection: correlation(connectionId),
      workspace: correlation(entry.workspaceId),
    });
    return { workspaceId: entry.workspaceId, path: entry.workspaceId, title: entry.title };
  }

  private async sessionList(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.requireBackend(params.backend);
    const cwd = await this.resolveOptionalCwd(params.path);
    const offset = optionalInteger(params.offset, 0, 100_000) ?? 0;
    const limit = optionalInteger(params.limit, 1, 100) ?? 30;
    const sessions = await this.listAgentSessions(cwd);
    const page = sessions.slice(offset, offset + limit);
    this.log.debug('remote session catalog served', {
      connection: correlation(connectionId),
      count: page.length,
    });
    const items = await Promise.all(
      page.map(async (session) => {
        // A catalog read is the Host's only knowledge of sessions that exist
        // solely in the engine (for example after a desktop restart). Register
        // them here so the client's follow-up stream.open does not fail with
        // ACP_SESSION_NOT_FOUND before it can call session/load.
        const nativeCwd = session.cwd ?? cwd;
        if (nativeCwd !== undefined) {
          this.registerSession(session.sessionId, nativeCwd, undefined, session.title);
        }
        const publicCwd = await this.publicWorkspaceIdOrUndefined(session.cwd ?? cwd);
        return {
          conversationId: session.sessionId,
          title: session.title ?? 'Untitled Session',
          createdAt: parseTimestamp(session.updatedAt),
          updatedAt: parseTimestamp(session.updatedAt),
          ...(publicCwd === undefined ? {} : { cwd: publicCwd }),
          ...(session.running === true ? { running: true } : {}),
        };
      })
    );
    return {
      items,
      ...(params.offset === undefined ? {} : { hasMore: sessions.length > offset + limit }),
    };
  }

  private async listSessions(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const cwd = await this.resolveOptionalCwd(params.cwd);
    const cursor = optionalString(params.cursor, 4096);
    if (cwd !== undefined) {
      const result = await this.agent.listSessions(cwd, cursor);
      return {
        sessions: await Promise.all(
          result.sessions.map(async (session) => ({
            ...session,
            cwd: await this.publicWorkspaceIdOrUndefined(session.cwd ?? cwd),
          }))
        ),
        ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
      };
    }
    // Standard ACP allows an unscoped list; aggregate the allowlisted roots.
    const sessions = await this.listAgentSessions(undefined);
    return {
      sessions: await Promise.all(
        sessions.map(async (session) => ({
          ...session,
          cwd: await this.publicWorkspaceIdOrUndefined(session.cwd),
        }))
      ),
    };
  }

  private async newSession(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.requireBackend(params.backend);
    if (params.mcpServers !== undefined) {
      const servers = params.mcpServers;
      if (!Array.isArray(servers) || servers.length > 0) {
        throw new RemoteRpcError('INVALID_MESSAGE', 'Remote ACP sessions do not accept MCP servers.');
      }
    }
    const cwd =
      params.cwd === undefined || params.cwd === null || params.cwd === ''
        ? this.workspaces.configuredRoots[0]
        : await this.resolveCwdParam(params.cwd);
    const result = await this.agent.newSession(cwd);
    const state = this.registerSession(result.sessionId, cwd, connectionId);
    this.log.info('remote ACP session created', {
      connection: correlation(connectionId),
      session: correlation(state.nativeId),
      configOptions: Array.isArray(result.configOptions) ? result.configOptions.length : 0,
    });
    return { ...result, sessionId: this.workspaces.publicSessionId(state.nativeId) };
  }

  private async loadSession(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.requireBackend(params.backend);
    const nativeId = this.workspaces.nativeSessionId(params.sessionId);
    let state = this.sessions.get(nativeId);
    if (state === undefined) {
      // After a desktop restart the session may exist only in the engine. A
      // catalog read registers it; otherwise a scoped workspacePath lets the
      // caller attach it without trusting an arbitrary path.
      const scoped = typeof params.workspacePath === 'string' ? params.workspacePath : params.cwd;
      if (typeof scoped !== 'string') {
        throw new RemoteRpcError(
          'ACP_SESSION_NOT_FOUND',
          'The session is unknown. Read dsh/sessionList before loading it.'
        );
      }
      state = this.registerSession(nativeId, await this.resolveCwdParam(scoped));
    }
    if (state.loading || state.running) {
      // Replaying into a live turn would interleave history and live output.
      throw new RemoteRpcError('ACP_SESSION_BUSY', 'The ACP session is busy.');
    }
    await this.assertWorkspacePath(state, params.workspacePath);
    this.claim(state, connectionId);
    const sinkKey = `${connectionId}\0${nativeId}`;
    state.loading = true;
    // A long history replays as hundreds of notifications. The Relay rate-limits
    // messages (not updates), so a caller that opts in gets several updates per
    // frame plus an explicit end marker: without it the client can only guess
    // whether replay finished and ends up rendering history as a live stream.
    const batching = params.batchUpdates === true;
    const pendingUpdates: unknown[] = [];
    let pendingBytes = 0;
    let flushChain: Promise<void> = Promise.resolve();
    const flushBatch = (): Promise<void> => {
      if (!batching || pendingUpdates.length === 0) return flushChain;
      const updates = pendingUpdates.splice(0, pendingUpdates.length);
      pendingBytes = 0;
      const frame = { method: 'session/update', params: { sessionId: nativeId, updates } };
      flushChain = flushChain
        .then(() => this.publishTo(state, connectionId, frame))
        .catch(() => undefined);
      return flushChain;
    };
    this.loadSinks.set(sinkKey, async (notification) => {
      if (!batching) {
        await this.publishTo(state, connectionId, {
          method: 'session/update',
          params: notification,
        });
        return;
      }
      const update = (notification as { update?: unknown }).update;
      if (update === undefined) return;
      const size = Buffer.byteLength(JSON.stringify(update), 'utf8');
      if (pendingUpdates.length > 0 && pendingBytes + size > HOST_LIMITS.replayBatchBytes) {
        await flushBatch();
      }
      pendingUpdates.push(update);
      pendingBytes += size;
      if (pendingUpdates.length >= HOST_LIMITS.replayBatchUpdates) await flushBatch();
    });
    try {
      const result = await this.agent.loadSession(nativeId, state.cwd);
      if (batching) {
        await flushBatch();
        await flushChain;
        await this.publishTo(state, connectionId, {
          method: 'session/update',
          params: {
            sessionId: nativeId,
            update: { sessionUpdate: 'history_replay_completed' },
          },
        });
      }
      this.log.info('remote ACP session loaded', {
        session: correlation(nativeId),
        count: Array.isArray(result.configOptions) ? result.configOptions.length : 0,
        event: Array.isArray(result.configOptions)
          ? result.configOptions.map(option => (typeof option === 'object' && option !== null && typeof (option as { id?: unknown }).id === 'string') ? (option as { id: string }).id : '?').join(':').slice(0, 64)
          : 'none',
      });
      return { ...result, sessionId: this.workspaces.publicSessionId(nativeId) };
    } finally {
      if (batching) await flushBatch();
      state.loading = false;
      this.loadSinks.delete(sinkKey);
      state.updatedAt = this.now();
    }
  }

  private async prompt(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.requireBackend(params.backend);
    const nativeId = this.workspaces.nativeSessionId(params.sessionId);
    const state = this.requireSession(nativeId);
    await this.assertWorkspacePath(state, params.workspacePath);
    this.claim(state, connectionId);

    const blocks = parsePromptBlocks(params.prompt);
    const clientRequestId = parseClientRequestId(params._meta);
    const idempotencyKey =
      clientRequestId === undefined ? undefined : `${nativeId}\u0000${clientRequestId}`;

    if (idempotencyKey !== undefined) {
      const previous = this.turns.get(idempotencyKey);
      if (previous !== undefined) {
        // Unknown outcomes are never replayed: report the existing turn instead
        // of sending the prompt to the engine a second time.
        return {
          accepted: false,
          duplicate: true,
          stopReason: previous.status === 'running' ? 'in_progress' : previous.stopReason ?? 'end_turn',
          turnId: previous.turnId,
        };
      }
    }

    if (state.running || state.loading) {
      throw new RemoteRpcError('PROMPT_IN_PROGRESS', 'An ACP reply is already in progress.');
    }

    const turnId = randomUUID();
    const turn: TurnRecord = {
      turnId,
      clientRequestId: clientRequestId ?? turnId,
      nativeId,
      status: 'running',
      acceptedAt: this.now(),
    };
    state.running = true;
    state.turnId = turnId;
    state.turnClientRequestId = clientRequestId;
    state.cancelRequested = false;
    state.buffer = [];
    state.bufferBytes = 0;
    state.updatedAt = this.now();
    if (idempotencyKey !== undefined) this.rememberTurn(idempotencyKey, turn);

    const origin: PromptFrameOrigin = {
      connectionId,
      turnId,
      ...(clientRequestId === undefined ? {} : { clientRequestId }),
    };
    void this.runPrompt(state, turn, blocks, origin, idempotencyKey);
    this.log.info('remote ACP prompt accepted', {
      connection: correlation(connectionId),
      session: correlation(nativeId),
      code: turnId,
    });
    return { accepted: true, stopReason: 'in_progress', turnId };
  }

  private async cancel(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.requireBackend(params.backend);
    const nativeId = this.workspaces.nativeSessionId(params.sessionId);
    const state = this.requireSession(nativeId);
    await this.assertWorkspacePath(state, params.workspacePath);
    this.claim(state, connectionId);
    state.cancelRequested = true;
    for (const [handle, approval] of [...this.approvals]) {
      if (approval.nativeId !== nativeId) continue;
      this.deleteApproval(handle);
      approval.resolve(cancelledOutcome());
    }
    await this.agent.cancel(nativeId);
    this.log.info('remote ACP cancel forwarded', {
      connection: correlation(connectionId),
      session: correlation(nativeId),
    });
    return { stopReason: 'cancelled' };
  }

  private async setMode(params: Record<string, unknown>, connectionId: string): Promise<unknown> {
    this.requireBackend(params.backend);
    const nativeId = this.workspaces.nativeSessionId(params.sessionId);
    const modeId = requireString(params.modeId, 128, 'The ACP mode id is invalid.');
    const state = this.requireSession(nativeId);
    await this.assertWorkspacePath(state, params.workspacePath);
    this.claim(state, connectionId);
    return this.agent.setMode(nativeId, modeId);
  }

  private async setConfigOption(
    params: Record<string, unknown>,
    connectionId: string
  ): Promise<unknown> {
    this.requireBackend(params.backend);
    const nativeId = this.workspaces.nativeSessionId(params.sessionId);
    const configId = requireString(params.configId, 128, 'The ACP config id is invalid.');
    const value = requireString(params.value, 512, 'The ACP config value is invalid.');
    const state = this.requireSession(nativeId);
    await this.assertWorkspacePath(state, params.workspacePath);
    this.claim(state, connectionId);
    return this.agent.setConfigOption(nativeId, configId, value);
  }

  // ------------------------------------------------------- engine -> bridge

  private sinkForNotification(nativeId: string, state: SessionState) {
    if (state.owner !== undefined) {
      const direct = this.loadSinks.get(`${state.owner}\0${nativeId}`);
      if (direct !== undefined) return direct;
    }
    const suffix = `\0${nativeId}`;
    for (const [key, sink] of this.loadSinks) {
      if (key.endsWith(suffix)) return sink;
    }
    return undefined;
  }

  async handleSessionUpdate(notification: SessionNotification): Promise<void> {
    const nativeId = notification.sessionId;
    const state = this.sessions.get(nativeId);
    if (state === undefined) {
      this.log.warn('ACP update for an unknown session dropped', { session: correlation(nativeId) });
      return;
    }
    const sink = this.sinkForNotification(nativeId, state);
    const frame = { method: 'session/update', params: notification };
    if (sink !== undefined) {
      await sink(notification);
      return;
    }
    const update = isRecord(notification.update)
      ? (notification.update as Record<string, unknown>)
      : {};
    const terminal = update.sessionUpdate;
    if (typeof terminal === 'string' && PROMPT_TERMINAL_UPDATES.has(terminal) && state.turnId !== undefined) {
      // The bridge synthesises its own terminal frame from the prompt result;
      // forwarding the engine's raw terminal would duplicate the turn end.
      return;
    }
    await this.publishFrame(state, frame);
  }

  requestPermission = async (request: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
    const nativeId = request.sessionId;
    const state = this.sessions.get(nativeId);
    const ownerId = state?.owner;
    const peer = ownerId === undefined ? undefined : this.peers.get(ownerId);
    if (state === undefined || peer === undefined || ownerId === undefined) {
      // No single remote owner: fail closed instead of broadcasting an approval.
      return cancelledOutcome();
    }
    const options = (Array.isArray(request.options) ? request.options : [])
      .map((option) => {
        if (!isRecord(option)) return undefined;
        const optionId = optionalString(option.optionId, 256);
        const kind = optionalString(option.kind, 32);
        if (optionId === undefined || kind === undefined) return undefined;
        return { optionId, kind };
      })
      .filter((option): option is { optionId: string; kind: string } => option !== undefined);
    if (!options.some((option) => option.kind === 'allow_once')) return cancelledOutcome();

    const handle = `apr_${randomUUID()}`;
    const frameParams = {
      ...request,
      requestHandle: handle,
      upstreamMethod: 'session/request_permission',
    };
    const response = new Promise<RequestPermissionResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (this.approvals.delete(handle)) resolve(cancelledOutcome());
      }, HOST_LIMITS.approvalTtlMs);
      this.approvals.set(handle, {
        handle,
        nativeId,
        connectionId: ownerId,
        options,
        frameParams,
        resolve,
        timer,
      });
    });
    try {
      await peer.publish('agent.acp.frame', {
        streamId: `session:${nativeId}`,
        frame: { method: 'session/request_permission', params: frameParams },
      });
    } catch {
      this.deleteApproval(handle);
      return cancelledOutcome();
    }
    this.log.info('remote ACP approval delivered', {
      session: correlation(nativeId),
      connection: correlation(ownerId),
    });
    return response;
  };

  // ------------------------------------------------------------------ internals

  private async runPrompt(
    state: SessionState,
    turn: TurnRecord,
    blocks: AcpPromptBlock[],
    origin: PromptFrameOrigin,
    idempotencyKey: string | undefined
  ): Promise<void> {
    try {
      const result = await this.agent.prompt(state.nativeId, blocks);
      const stopReason = state.cancelRequested ? 'cancelled' : result.stopReason;
      turn.status = 'finished';
      turn.stopReason = stopReason;
      state.lastTerminal = { turnId: turn.turnId, stopReason, at: this.now() };
      await this.publishFrame(
        state,
        {
          method: 'session/update',
          params: {
            sessionId: state.nativeId,
            update: {
              sessionUpdate: 'prompt_completed',
              stopReason,
              turnId: turn.turnId,
              ...(result.usage ? { usage: result.usage } : {}),
            },
          },
        },
        origin
      );
      this.log.info('remote ACP prompt finished', {
        session: correlation(state.nativeId),
        code: stopReason,
      });
    } catch (error) {
      const code = errorCode(error);
      turn.status = 'finished';
      turn.stopReason = 'error';
      state.lastTerminal = { turnId: turn.turnId, stopReason: 'error', at: this.now() };
      await this.publishFrame(
        state,
        {
          method: 'session/update',
          params: {
            sessionId: state.nativeId,
            update: { sessionUpdate: 'prompt_failed', code, turnId: turn.turnId },
          },
        },
        origin
      ).catch(() => undefined);
      this.log.warn('remote ACP prompt failed', {
        session: correlation(state.nativeId),
        code,
      });
    } finally {
      state.running = false;
      state.turnId = undefined;
      state.turnClientRequestId = undefined;
      state.cancelRequested = false;
      state.updatedAt = this.now();
      if (idempotencyKey !== undefined) {
        const record = this.turns.get(idempotencyKey);
        if (record !== undefined) record.status = 'finished';
      }
    }
  }

  private async publishFrame(
    state: SessionState,
    frame: { method: string; params: unknown },
    origin?: PromptFrameOrigin
  ): Promise<void> {
    const bytes = Buffer.byteLength(JSON.stringify(frame), 'utf8');
    if (bytes > HOST_LIMITS.maxFrameBytes) {
      this.log.warn('ACP frame dropped as too large', { bytes, method: frame.method });
      return;
    }
    this.bufferFrame(state, frame, bytes, origin);
    if (state.owner === undefined) return;
    await this.publishTo(state, state.owner, frame, origin);
  }

  private async publishTo(
    state: SessionState,
    connectionId: string,
    frame: { method: string; params: unknown },
    origin?: PromptFrameOrigin
  ): Promise<void> {
    const peer = this.peers.get(connectionId);
    if (peer === undefined) return;
    let outbound = frame;
    if (
      origin !== undefined &&
      origin.connectionId === connectionId &&
      origin.clientRequestId !== undefined &&
      isRecord(frame.params) &&
      isRecord(frame.params.update)
    ) {
      outbound = {
        method: frame.method,
        params: {
          ...frame.params,
          update: { ...frame.params.update, clientRequestId: origin.clientRequestId },
        },
      };
    }
    try {
      const payload = {
        streamId: `session:${state.nativeId}`,
        frame: outbound,
      };
      await this.paceOutbound(connectionId, Buffer.byteLength(JSON.stringify(payload), 'utf8'));
      await peer.publish('agent.acp.frame', payload);
    } catch (error) {
      this.log.warn('ACP frame delivery failed; keeping it for replay', {
        session: correlation(state.nativeId),
        code: errorCode(error),
      });
    }
  }

  /**
   * Serialise outbound frames for one connection and hold bursts to the Relay
   * budget. Frames arrive in order, so a tail promise preserves ordering.
   */
  private paceOutbound(connectionId: string, bytes: number): Promise<void> {
    let window = this.outbound.get(connectionId);
    if (window === undefined) {
      window = { startedAt: Date.now(), frames: 0, bytes: 0, tail: Promise.resolve() };
      this.outbound.set(connectionId, window);
    }
    const current = window;
    current.tail = current.tail.then(async () => {
      const started = Date.now();
      if (started - current.startedAt >= 1000) {
        current.startedAt = started;
        current.frames = 0;
        current.bytes = 0;
      }
      if (current.frames >= OUTBOUND_FRAME_BUDGET || current.bytes + bytes > OUTBOUND_BYTE_BUDGET) {
        const wait = 1000 - (Date.now() - current.startedAt);
        if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
        current.startedAt = Date.now();
        current.frames = 0;
        current.bytes = 0;
      }
      current.frames += 1;
      current.bytes += bytes;
    });
    return current.tail;
  }

  private bufferFrame(
    state: SessionState,
    frame: { method: string; params: unknown },
    bytes: number,
    origin?: PromptFrameOrigin
  ): void {
    state.buffer.push({
      method: frame.method,
      params: frame.params,
      bytes,
      at: this.now(),
      ...(origin?.clientRequestId === undefined ? {} : { clientRequestId: origin.clientRequestId }),
      ...(origin?.turnId === undefined ? {} : { turnId: origin.turnId }),
    });
    state.bufferBytes += bytes;
    while (state.bufferBytes > HOST_LIMITS.sessionFrameBytes && state.buffer.length > 1) {
      const removed = state.buffer.shift();
      if (removed === undefined) break;
      state.bufferBytes -= removed.bytes;
    }
  }

  private async replay(connectionId: string, state: SessionState): Promise<void> {
    const peer = this.peers.get(connectionId);
    if (peer === undefined) return;
    const frames = [...state.buffer];
    for (const buffered of frames) {
      let params = buffered.params;
      if (
        buffered.clientRequestId !== undefined &&
        this.now() - buffered.at < HOST_LIMITS.sessionFrameTtlMs &&
        isRecord(params) &&
        isRecord(params.update)
      ) {
        params = { ...params, update: { ...params.update, clientRequestId: buffered.clientRequestId } };
      }
      try {
        const payload = {
          streamId: `session:${state.nativeId}`,
          frame: { method: buffered.method, params },
        };
        await this.paceOutbound(connectionId, Buffer.byteLength(JSON.stringify(payload), 'utf8'));
        await peer.publish('agent.acp.frame', payload);
      } catch {
        return;
      }
    }
  }

  private async deliverPendingApprovals(connectionId: string, state: SessionState): Promise<void> {
    const peer = this.peers.get(connectionId);
    if (peer === undefined) return;
    for (const approval of this.approvals.values()) {
      if (approval.nativeId !== state.nativeId || approval.connectionId !== connectionId) continue;
      const payload = {
        streamId: `session:${state.nativeId}`,
        frame: {
          method: 'session/request_permission',
          params: approval.frameParams,
        },
      };
      await this.paceOutbound(connectionId, Buffer.byteLength(JSON.stringify(payload), 'utf8'));
      await peer
        .publish('agent.acp.frame', payload)
        .catch(() => undefined);
    }
  }

  private registerSession(
    nativeId: string,
    cwd: string,
    connectionId?: string,
    title?: string
  ): SessionState {
    const existing = this.sessions.get(nativeId);
    if (existing !== undefined) {
      existing.cwd = cwd;
      if (connectionId !== undefined) existing.owner = connectionId;
      if (title !== undefined) existing.title = title;
      existing.updatedAt = this.now();
      return existing;
    }
    if (this.sessions.size >= HOST_LIMITS.maxSessions) this.evictOldestSession();
    const state: SessionState = {
      nativeId,
      cwd,
      ...(title === undefined ? {} : { title }),
      ...(connectionId === undefined ? {} : { owner: connectionId }),
      running: false,
      cancelRequested: false,
      buffer: [],
      bufferBytes: 0,
      loading: false,
      updatedAt: this.now(),
    };
    this.sessions.set(nativeId, state);
    return state;
  }

  private evictOldestSession(): void {
    let oldest: SessionState | undefined;
    for (const state of this.sessions.values()) {
      if (state.running) continue;
      if (oldest === undefined || state.updatedAt < oldest.updatedAt) oldest = state;
    }
    if (oldest !== undefined) this.sessions.delete(oldest.nativeId);
  }

  private requireSession(nativeId: string): SessionState {
    const state = this.sessions.get(nativeId);
    if (state === undefined) {
      throw new RemoteRpcError(
        'ACP_SESSION_NOT_FOUND',
        'The session is unknown. Open or load it before mutating it.'
      );
    }
    return state;
  }

  private claim(state: SessionState, connectionId: string): void {
    if (state.owner === connectionId) return;
    if (state.owner === undefined) {
      state.owner = connectionId;
      return;
    }
    if (this.peers.has(state.owner)) {
      throw new RemoteRpcError('ACP_SESSION_OWNED', 'Another Remote connection owns this ACP session.');
    }
    state.owner = connectionId;
  }

  private requireBackend(backend: unknown): void {
    if (backend !== undefined && backend !== CRANE_BACKEND_ID) {
      throw new RemoteRpcError('ACP_BACKEND_DISABLED', 'The requested ACP backend is not served by this Host.');
    }
  }

  private async resolveCwdParam(value: unknown): Promise<string> {
    try {
      if (typeof value === 'string' && value.startsWith('crane:cwd:')) {
        return await this.workspaces.resolveWorkspaceId(value);
      }
      return await this.workspaces.resolvePath(value);
    } catch (error) {
      throw mapWorkspaceError(error);
    }
  }

  /** `undefined`/empty means "all allowlisted workspaces" for read-only lists. */
  private async resolveOptionalCwd(value: unknown): Promise<string | undefined> {
    if (value === undefined || value === null || value === '') return undefined;
    return this.resolveCwdParam(value);
  }

  private async publicWorkspaceIdOrUndefined(cwd: string | undefined): Promise<string | undefined> {
    if (cwd === undefined || cwd === '') return undefined;
    return this.workspaces.workspaceIdForPath(cwd);
  }

  private async assertWorkspacePath(
    state: SessionState,
    value: unknown
  ): Promise<void> {
    if (value === undefined) return;
    const requested = await this.resolveCwdParam(value);
    if (requested !== state.cwd) {
      throw new RemoteRpcError(
        'ACP_WORKSPACE_UNAVAILABLE',
        'The session does not belong to this workspace.'
      );
    }
  }

  private async listAgentSessions(cwd: string | undefined): Promise<AcpSessionInfo[]> {
    if (cwd !== undefined) return this.collectSessions(cwd);
    const sessions: AcpSessionInfo[] = [];
    const seen = new Set<string>();
    for (const workspace of await this.workspaces.list()) {
      for (const session of await this.collectSessions(workspace.path)) {
        if (seen.has(session.sessionId)) continue;
        seen.add(session.sessionId);
        sessions.push(session);
      }
    }
    return sessions;
  }

  private async collectSessions(cwd: string): Promise<AcpSessionInfo[]> {
    const sessions: AcpSessionInfo[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = await this.agent.listSessions(cwd, cursor);
      for (const session of result.sessions) {
        await this.trackListedSession(session, cwd);
      }
      sessions.push(...result.sessions);
      if (result.nextCursor === undefined || seenCursors.has(result.nextCursor)) break;
      seenCursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    return sessions;
  }

  /**
   * Catalogue reads double as the session-authority registration path: the
   * engine's `SessionInfo.cwd` is re-validated against the allowlist roots, so
   * a later `session/load`/`stream.open` can reclaim the session without
   * trusting a Client-supplied path.
   */
  private async trackListedSession(session: AcpSessionInfo, fallbackCwd: string): Promise<void> {
    const existing = this.sessions.get(session.sessionId);
    if (existing !== undefined) return;
    let cwd: string;
    try {
      cwd = await this.workspaces.resolvePath(session.cwd ?? fallbackCwd);
    } catch {
      return;
    }
    this.registerSession(session.sessionId, cwd, undefined, session.title);
  }

  private rememberTurn(key: string, turn: TurnRecord): void {
    this.turns.set(key, turn);
    while (this.turns.size > HOST_LIMITS.idempotencyRecords) {
      const oldest = this.turns.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.turns.delete(oldest);
    }
  }

  private deleteApproval(handle: string): void {
    const approval = this.approvals.get(handle);
    if (approval === undefined) return;
    clearTimeout(approval.timer);
    this.approvals.delete(handle);
  }

  private requireOpen(): void {
    if (this.closed) throw new RemoteRpcError('ACP_CONNECTION_CLOSED', 'The ACP host is closed.');
  }
}

/** Per-connection facade handed to the RPC router. */
export class CraneAcpPeer {
  readonly channel: AcpPeerChannel;

  constructor(
    readonly connectionId: string,
    private readonly host: CraneAcpHost
  ) {
    this.channel = {
      connectionId,
      publish: (event, data) =>
        this.publisher === undefined
          ? Promise.reject(new Error('The Remote peer is not attached to a secure channel.'))
          : this.publisher(event, data),
    };
  }

  private publisher: ((event: AcpEventName, data: unknown) => Promise<void>) | undefined;

  bind(publisher: (event: AcpEventName, data: unknown) => Promise<void>): void {
    this.publisher = publisher;
  }

  call(input: unknown): Promise<unknown> {
    return this.host.call(this.connectionId, input);
  }

  transportDescription(): Record<string, unknown> {
    return this.host.transportDescription();
  }

  respond(input: unknown): Promise<{ resolved: true }> {
    return this.host.respond(this.connectionId, input);
  }

  openStream(input: unknown): Promise<unknown> {
    return this.host.openStream(this.connectionId, input);
  }

  closeStream(input: unknown): { closed: true; streamId: string } {
    return this.host.closeStream(input);
  }

  detach(): void {
    this.publisher = undefined;
    this.host.detachPeer(this.connectionId);
  }
}

function parsePromptBlocks(value: unknown): AcpPromptBlock[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
    throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP prompt blocks are invalid.');
  }
  const blocks: AcpPromptBlock[] = [];
  let images = 0;
  for (const item of value) {
    if (!isRecord(item)) throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP prompt block is invalid.');
    if (item.type === 'text') {
      const text = requireString(item.text, 256 * 1024, 'The ACP prompt text is invalid.');
      blocks.push({ type: 'text', text });
      continue;
    }
    if (item.type === 'image') {
      images += 1;
      if (images > 4) throw new RemoteRpcError('INVALID_MESSAGE', 'At most 4 images are accepted.');
      const mimeType = item.mimeType;
      if (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/webp' && mimeType !== 'image/gif') {
        throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP image type is not supported.');
      }
      const data = requireString(item.data, Math.ceil((8 * 1024 * 1024) / 3) * 4, 'The ACP image data is invalid.');
      if (Buffer.from(data, 'base64').byteLength > 8 * 1024 * 1024) {
        throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP image exceeds the size limit.');
      }
      blocks.push({ type: 'image', mimeType, data });
      continue;
    }
    throw new RemoteRpcError('INVALID_MESSAGE', 'The ACP prompt block type is not supported.');
  }
  return blocks;
}

function parseClientRequestId(meta: unknown): string | undefined {
  if (!isRecord(meta)) return undefined;
  const value = meta['openandroidintelligence/clientRequestId'];
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\r\n\0]/.test(value)) {
    return undefined;
  }
  return value.trim().length > 0 ? value : undefined;
}

function cancelledOutcome(): RequestPermissionResponse {
  return { outcome: { outcome: 'cancelled' } };
}

function mapWorkspaceError(error: unknown): RemoteRpcError {
  if (error instanceof WorkspaceError) {
    return new RemoteRpcError(error.code, error.message);
  }
  return new RemoteRpcError('ACP_WORKSPACE_UNAVAILABLE', 'The ACP workspace is not available.');
}

function parseTimestamp(value: string | undefined): number {
  if (value === undefined) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function correlation(value: string): string {
  // Short, non-reversible correlation id; never log raw ids or paths.
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
