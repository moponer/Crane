/**
 * Crane Remote Host fixed contract values.
 *
 * These strings are wire-visible. Keeping them in one module prevents drift
 * between the control channel, the ACP bridge and the mobile client.
 */

/** Fixed ACP backend id registered with the DSH Remote protocol. */
export const CRANE_BACKEND_ID = 'crane' as const;

/** Public workspace id prefix used by `dsh/workspaceList` and `session/new`. */
export const CRANE_WORKSPACE_PREFIX = `${CRANE_BACKEND_ID}:cwd:` as const;

/** Public session id prefix used by every session-scoped ACP method. */
export const CRANE_SESSION_PREFIX = `${CRANE_BACKEND_ID}:` as const;

/**
 * Capabilities advertised in `hello`, `hello.ack` negotiation bookkeeping and
 * `harness.transport.describe`.
 *
 * Only capabilities that this build actually implements are listed. Large
 * history/frames travel through the protocol's own secure fragmentation, so the
 * ACP `transfer` capability is intentionally NOT declared.
 */
export const CRANE_HOST_CAPABILITIES = [
  'transport.relay',
  'agent.acp.v1',
  `agent.acp.${CRANE_BACKEND_ID}.v1`,
] as const;

/**
 * Fixed `agent.acp.call` method allowlist. Anything else is rejected with
 * `METHOD_NOT_ALLOWED`; there is no generic ACP passthrough.
 */
export const CRANE_ACP_METHODS = [
  'initialize',
  'session/new',
  'session/load',
  'session/list',
  'session/prompt',
  'session/cancel',
  'session/set_mode',
  'session/set_config_option',
  'dsh/workspaceList',
  'dsh/workspaceCreate',
  'dsh/directoryList',
  'dsh/sessionList',
] as const;

export type CraneAcpMethod = (typeof CRANE_ACP_METHODS)[number];

const craneAcpMethodSet: ReadonlySet<string> = new Set(CRANE_ACP_METHODS);

export function isCraneAcpMethod(value: unknown): value is CraneAcpMethod {
  return typeof value === 'string' && craneAcpMethodSet.has(value);
}

/**
 * Current Remote v1 top-level RPC allowlist. `agent.acp.*` is the data plane,
 * `harness.transport.describe` is the mandatory capability probe.
 */
export const CRANE_RPC_METHODS = [
  'harness.transport.describe',
  'agent.acp.call',
  'agent.acp.respond',
  'agent.acp.stream.open',
  'agent.acp.stream.close',
] as const;

export type CraneRpcMethod = (typeof CRANE_RPC_METHODS)[number];

const craneRpcMethodSet: ReadonlySet<string> = new Set(CRANE_RPC_METHODS);

export function isCraneRpcMethod(value: unknown): value is CraneRpcMethod {
  return typeof value === 'string' && craneRpcMethodSet.has(value);
}

/** Session update methods that act as the terminal signal of a prompt turn. */
export const PROMPT_TERMINAL_UPDATES = new Set(['prompt_completed', 'prompt_failed']);

/** Bounded in-memory buffers so a disconnected phone cannot exhaust memory. */
export const HOST_LIMITS = {
  /** Per-session replay window for update frames. */
  sessionFrameBytes: 2 * 1024 * 1024,
  /** Hard cap for one ACP frame pushed into the secure channel. */
  maxFrameBytes: 4 * 1024 * 1024,
  /** Remembered prompt idempotency records per host instance. */
  idempotencyRecords: 512,
  /** Active remote peers (phones + workflow workers). */
  maxPeers: 8,
  /** Active replayable sessions. */
  maxSessions: 64,
  /** Idle session replay TTL. */
  sessionFrameTtlMs: 5 * 60_000,
  /** Pending approval lifetime: long enough for a phone to answer. */
  approvalTtlMs: 5 * 60_000,
  /** Max concurrent ACP calls per peer. */
  maxPendingCallsPerPeer: 32,
  /** Configured + phone-added remote workspaces (bounds the settings list). */
  maxWorkspaceRoots: 32,
  /** Directory entries returned by one `dsh/directoryList` page. */
  directoryEntries: 200,
  /** Longest accepted directory path / title for the workspace picker. */
  directoryPathLength: 4096,
  /**
   * `session/load` replay batches: the Relay counts messages, not updates, so
   * coalescing several `session/update` notifications into one frame keeps a
   * long history from dripping out over the 90-frames-per-second budget.
   */
  replayBatchUpdates: 24,
  /** Byte ceiling for one replay batch (well under `maxFrameBytes`). */
  replayBatchBytes: 512 * 1024,
} as const;
