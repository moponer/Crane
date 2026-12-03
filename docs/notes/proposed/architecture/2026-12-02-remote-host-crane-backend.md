# Capability note: `agent.acp.crane.v1` Remote Host

Status: implemented (P0) · 2026-12-02  
Owner: Crane desktop Remote Host  
Upstream contract: DSH Remote Protocol v1 (`ds-harness-remote`, MIT)  
Related: [账号云、多桌面编排与 RN 移动端](./2026-12-02-account-cloud-orchestration-architecture.md)

This note is the required written declaration for adding a new Remote ACP
backend/capability (`crane`) to the existing `agent.acp.*` data plane. It does
**not** modify the shared DSH protocol version: `crane` is a new backend id that
travels inside the existing `agent.acp.*` RPC/event envelope, exactly like
`cursor`, `claude`, `pi`, `opencode`, `hermes` and `kimi`.

## 1. Identity

| Field | Value |
|---|---|
| ACP backend id | `crane` (fixed) |
| Host capability | `agent.acp.crane.v1` |
| Shared data plane | `agent.acp.v1` |
| Workspace id | `crane:cwd:` + host-owned opaque value (salted SHA-256 of the canonical path; never the path itself) |
| Session id | `crane:` + native crane-engine session id |
| Transport | DSH Remote v1 Relay (Noise IK) in P0; P2P/TURN not declared |
| Engine | loopback `crane-engine serve` ACP over `ws://127.0.0.1:<port>/acp` |

`backend` defaults to `crane` and any other value is rejected with
`ACP_BACKEND_DISABLED`. Workspace ids without the `crane:cwd:` prefix and
session ids without the `crane:` prefix are rejected with
`ACP_WORKSPACE_UNAVAILABLE` / `INVALID_MESSAGE`.

## 2. RPC surface

Top-level Remote RPC allowlist (no generic ACP passthrough):

```
harness.transport.describe
agent.acp.call
agent.acp.respond
agent.acp.stream.open
agent.acp.stream.close
```

`agent.acp.call` method allowlist (`{ method, params }`):

| Method | Notes |
|---|---|
| `initialize` | returns backend-neutral capabilities built from the real ACP `initialize` response (prompt types, `loadSession`, engine `agentCapabilities`) |
| `session/new` | `cwd` is a trusted workspace id or allowlisted absolute path; `mcpServers` must be empty |
| `session/load` | history replay; rejected with `ACP_SESSION_BUSY` while a turn runs. A session created before a desktop restart is re-attached after a catalog read, or by passing `workspacePath` |
| `session/list` | standard ACP list; `cwd` optional (aggregates allowlisted roots) |
| `session/prompt` | accepts immediately, streams `session/update`, finishes with a terminal frame |
| `session/cancel` | forwards the ACP cancel notification, resolves pending approvals for the session |
| `session/set_mode` | pass-through |
| `session/set_config_option` | model / thinking / other engine config options |
| `dsh/workspaceList` | returns `{ workspaceId, path, title }`; `path` is the same opaque id for legacy DSH consumers, never an absolute path |
| `dsh/sessionList` | returns `{ items: [{ conversationId, title, createdAt, updatedAt, cwd }], hasMore? }` |

Not implemented in P0: `dsh/sessionHistory` (history is delivered through
`session/load` replay), `dsh/selectModel`, `dsh/sessionModes`,
`dsh/sessionCommands`, `dsh/selectPermission`, `dsh/sessionArchive`,
`dsh/toolCall`, `dsh/sessionRename/Pin/Unpin`, transfer/stream-tool endpoints
and direct Files/Terminal access. Those requests get `METHOD_NOT_ALLOWED`.

`harness.transport.describe` returns:

```json
{
  "capabilities": ["transport.relay", "agent.acp.v1", "agent.acp.crane.v1"],
  "workspaceTypes": [
    { "id": "crane", "name": "Crane Desktop", "capability": "agent.acp.crane.v1", "available": true }
  ]
}
```

Large messages use the protocol's built-in `DSHF` secure fragmentation
(4 MiB reassembly limit); the separate `agent.acp.transfer.v1` capability is
therefore intentionally not declared.

## 3. Events

| Event | Data |
|---|---|
| `agent.acp.frame` | `{ streamId: "session:<nativeId>", frame: { method, params } }` |
| `agent.acp.stream.closed` | not emitted in P0 (no per-tool streams) |

Frames emitted by the Host:

- `session/update` — upstream ACP updates, plus synthesized
  `{ sessionUpdate: "prompt_completed", stopReason, turnId, clientRequestId?, usage? }`
  and `{ sessionUpdate: "prompt_failed", code, turnId }`.
- `session/request_permission` — upstream permission request plus Host fields
  `requestHandle`, `upstreamMethod: "session/request_permission"`.

Only the connection that owns the session receives live frames. During
`session/load`, replayed `session/update` frames go only to the requesting
connection. `agent.acp.frame` uses `streamId: "session:<nativeId>"` so clients
can match frames after a reconnect even if their local stream ids diverge.

## 4. Approval contract

`agent.acp.respond` accepts exactly:

```json
{ "requestHandle": "apr_...", "decision": "allow-once" | "reject-once" | "cancel" }
```

- The Host maps the decision to the upstream option whose `kind` is
  `allow_once` / `reject_once`; it never assumes a fixed option id.
- `allow_always` / `reject_always` are never selected or persisted.
- A handle is single-assignment, bound to the session, backend and owning
  `connectionId`; a second or foreign response gets
  `ACP_APPROVAL_NOT_FOUND`.
- When the owning Remote connection disconnects, its pending approvals are
  answered `cancelled` upstream. P0 does **not** broadcast an approval to other
  devices.
- Default approval TTL is 5 minutes; expiry is also `cancelled`.

## 5. Prompt idempotency and reconnect

`session/prompt` may carry
`_meta["openandroidintelligence/clientRequestId"]` (1–128 characters). The Host
strips `_meta` before calling the engine and remembers
`(nativeSessionId, clientRequestId) -> turnId`.

- Duplicate while running or after completion returns
  `{ accepted: false, duplicate: true, turnId, stopReason }` **without**
  re-sending the prompt. Unknown outcomes are never replayed.
- A retry after failure must use a new `clientRequestId`; ids are intentionally
  not reused for a new attempt.
- Disconnect releases session subscription/ownership but never cancels the
  engine run. Up to 2 MiB of recent frames are buffered per session (5 minute
  TTL window) and replayed on the next `agent.acp.stream.open`.
- `session/load` is rejected while a turn is running (`ACP_SESSION_BUSY`);
  reconnect during a live turn uses `agent.acp.stream.open` replay instead.

## 6. Security boundaries

- The desktop is outbound-only: no inbound ACP listener is opened for Remote.
- Every `connect.incoming` performs a membership-protected
  `GET /api/v1/devices/{clientDeviceId}` with the host's own device token, then
  requires `role=client`, matching `deviceId` and matching `identityKey`.
- The first successful key is pinned; a later key change for the same device is
  rejected (no automatic rotation in P0). Cross-account lookups fail with
  `DEVICE_NOT_FOUND` and are rejected.
- Noise IK is the vendored upstream implementation. Relay ciphertext is never
  decrypted or logged by the coordinator; the Host never logs plaintext.
- Device private key and token pair are stored through Electron `safeStorage`
  in a single encrypted blob. If OS secure storage is unavailable, persistence
  fails instead of writing plaintext.
- Remote approval and mutation require session ownership; a second connection
  gets `ACP_SESSION_OWNED`.
- Logs whitelist a small set of non-sensitive fields and only correlation
  hashes for ids; prompts, paths, tokens, keys and tool output are dropped.

## 7. Explicit non-goals in P0

- P2P/TURN/lan transport negotiation (Relay only; signaling frames ignored).
- `Harness`/`Codex` domains, `harness.remote.*`, plugin routes, workspace upload,
  direct file/terminal tools, session archive and multi-connection fan-out.
- Workflow-level run/step/attempt ids and orchestrator scopes: the Workflow
  Worker is just another same-account Remote Client in P0. Retry/idempotency is
  per `clientRequestId`; durable workflow state stays in the cloud.
- Images/Tools: the engine may emit image prompts, but the P0 mobile contract is
  not verified for image payloads.

## 8. Verification evidence

See `apps/desktop/src/remote-host/README.md` §Verification for commands and
observed results: unit tests, in-process Relay E2E, a manual real
`crane-engine` smoke, and a manual E2E against crane-cloud's real
`RemoteGateway`/HTTP routes (in-memory store, no PostgreSQL).
