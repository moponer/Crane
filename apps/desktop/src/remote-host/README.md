# Crane Remote Host (P0)

Desktop-side Remote Host connector for the account-cloud architecture:

```text
Crane Mobile / Workflow Worker
  → DSH Remote v1 coordinator (REMOTE_BASE_URL)
  → outbound WebSocket control channel + Noise/Relay
  → this module
  → loopback ACP (ws://127.0.0.1:<port>/acp)
  → crane-engine
```

No inbound ACP port is opened. The desktop dials out; Relay only carries Noise
ciphertext.

The wire contract and capability declaration are documented in
[`docs/notes/proposed/architecture/2026-12-02-remote-host-crane-backend.md`](../../../../docs/notes/proposed/architecture/2026-12-02-remote-host-crane-backend.md).
The cross-repo P0 contract is `crane-cloud/docs/P0_INTEGRATION.md` (Remote
Protocol v1, Better Auth account, `crane:cwd:<host-owned-value>`, relay-only).

## Layout

| Path | Responsibility |
|---|---|
| `constants.ts` | backend id, prefixes, capability set, RPC/method allowlists, limits |
| `config.ts` | config validation, base URL and control URL derivation |
| `secrets.ts` | identity + device credentials + pinned peers; Windows/macOS/Linux OS-encrypted blob |
| `credentials.ts` | registration bootstrap, single-flight refresh, revoke, fail-closed clear |
| `serverApi.ts` | minimal coordinator REST (`register`, `refresh`, `devices/:id`, `devices/self`) |
| `controlChannel.ts` | hello/ack, frame limits, ping/pong, close classification |
| `tunnel.ts` | Noise IK responder, `DSHF` fragmentation, Relay send/receive |
| `rpcPeer.ts` | fixed top-level RPC allowlist + events |
| `acp/host.ts` | session ownership, catalog, prompt streaming, approvals, idempotency, replay |
| `acp/agent.ts` | ACP client over loopback WebSocket (`@agentclientprotocol/sdk`) |
| `hostService.ts` | device verification, membership, reconnect, revocation, status |
| `vendor/` | verbatim MIT upstream protocol + Noise code (see `vendor/README.md`) |

Electron wiring: `src/remoteHostRuntime.ts`, IPC in `src/main.ts`, preload API
`window.electron.remoteHost`.

## Enabling it

The primary entry is **Settings → Remote** in the desktop app:

1. enter the Remote service URL (default `https://hermix.cssso.com`),
2. sign in with the Crane account email/password,
3. choose a distinguishable desktop name (for example `desktop-home`),
4. add one or more allowed workspace folders,
5. press **Sign in and enable**.

The account password is kept in main-process memory only for the bootstrap
request; it is never written to settings, logs or the secret store. The issued
device private key and access/refresh tokens are persisted through Electron
`safeStorage` in `<userData>/remote-host/secrets.bin`. **Revoke device** deletes
the device credentials and the local identity so the next sign-in registers a
fresh key.

The status card shows the current state, device id, account and connected client
count; **Help → Remote Host Status** opens the same minimal diagnostics outside
Settings.

P0 also keeps the environment/settings bootstrap for automation:

`settings.json` (under the Crane userData directory):

```json
{
  "remoteHost": {
    "enabled": true,
    "baseUrl": "https://remote.example.com",
    "deviceName": "Crane Workstation",
    "workspaceRoots": ["D:\\work\\my-project"]
  }
}
```

Environment overrides:

| Variable | Meaning |
|---|---|
| `CRANE_REMOTE_BASE_URL` | overrides `remoteHost.baseUrl` |
| `CRANE_REMOTE_ENABLED=1` | force-enable without editing settings |
| `CRANE_REMOTE_ACCOUNT_TOKEN` | account Bearer (Better Auth session) used **only** for the first `POST /api/v1/devices/register`; ignored once device credentials exist |
| `CRANE_REMOTE_ACCOUNT_EMAIL` / `CRANE_REMOTE_ACCOUNT_PASSWORD` | optional Better Auth bootstrap when no account token is given; only the signed-in Bearer is used once for registration, the password is never persisted |
| `CRANE_REMOTE_AUTH_ORIGIN` | trusted `Origin` sent only to `/api/auth/*` (default: the coordinator origin, production `https://hermix.cssso.com`) |
| `CRANE_REMOTE_ALLOW_INSECURE_HTTP=1` | allow `http://127.0.0.1` coordinators for local development only |

Rules:

- `workspaceRoots` is required and fail-closed; there is no implicit home-dir
  fallback. Only a path that *is* one of these roots can be addressed remotely;
  descendants are rejected.
- A Remote Client can still start a task in a new project: `dsh/workspaceCreate`
  adds one existing host directory as a new root. The Host validates it
  (absolute, canonical, a directory), appends it, and persists it into
  `settings.remoteHost.workspaceRoots`, so it survives a restart. At most
  `HOST_LIMITS.maxWorkspaceRoots` (32) roots are allowed; a save failure rolls
  the new root back.
- `workspaceRoots` is an addressability allowlist, not a filesystem sandbox:
  the ACP agent itself already has file tools. The real boundary is the account
  membership plus the Noise tunnel with a pinned identity key, so browsing a
  host directory to pick a workspace cannot weaken the transport.
- `baseUrl` must be HTTPS unless loopback + the insecure flag is set.
- No account token is stored in `settings.json`; issued access/refresh tokens
  and the device X25519 private key are written to
  `<userData>/remote-host/secrets.bin` through Electron `safeStorage`
  (DPAPI on Windows). If the OS keyring is unavailable, the host refuses to
  persist and reports `SECURE_STORAGE_UNAVAILABLE`.

Renderer/preload API (diagnostics only):

```ts
await window.electron.remoteHost.status();
await window.electron.remoteHost.configure({ enabled: true, baseUrl, deviceName, workspaceRoots });
await window.electron.remoteHost.revoke();
await window.electron.remoteHost.restart();
await window.electron.remoteHost.workspaceRoots();
const off = window.electron.remoteHost.onStatus((status) => {});
const offRoots = window.electron.remoteHost.onWorkspaceRoots((roots) => {});
```

`onWorkspaceRoots` fires when a phone adds a workspace, so the settings page
shows the same allowlist without a restart.

There is also a visible minimal entry: **Help → Remote Host Status** shows state,
device, peers and the last error code (no tokens, keys or paths).

## Account models on the desktop

Signing in also makes the account's cloud models available to the local engine:

- Main process reads `/v1/config/models`, then creates or updates a custom
  OpenAI-compatible provider named `Crane 账号` (engine-generated id, usually
  `custom_crane`).
- Base URL is `<service>/v1`; the Bearer token is the Better Auth account
  session, stored by the engine's secret store. The renderer never receives it.
- The provider's model list is exactly the public ids from the catalog
  (`beam-free`, `deepseek-v4.1-flash-free`, ...); the catalog's
  `defaultModelId` becomes the new default.
- Signing out deletes the provider and restores the previous default provider
  (normally Magpie). Same-account sign-in reuses the existing device identity;
  switching accounts rotates it.

The catalog is fetched on login and on each engine start, so a changed model
list is picked up without editing provider files by hand.

Status states: `disabled | starting | connecting | online | reconnecting |
auth-required | revoked | error`. `peers[]` exposes only a correlation hash and
`transport: "Relay"`.

## Protocol surface

Backend `crane`; workspace ids `crane:cwd:<host-owned-value>` where the value is
a salted SHA-256 of the canonical path (not the path itself); session ids
`crane:<native>`. This follows `crane-cloud/docs/P0_INTEGRATION.md`.

For migration, the Host still accepts the legacy
`crane:cwd:<encodeURIComponent(path)>` form, but only for an exact catalog root:
descendant directories and raw arbitrary paths are rejected. The catalog never
emits an absolute path, and the legacy `path` field in `dsh/workspaceList` items
carries the same opaque id.

Implemented: `initialize`, `session/new`, `session/load`, `session/list`,
`session/prompt`, `session/cancel`, `session/set_mode`,
`session/set_config_option`, `dsh/workspaceList`, `dsh/workspaceCreate`,
`dsh/directoryList`, `dsh/sessionList`, plus `agent.acp.respond` for
single-use approvals.

`dsh/directoryList` (`{ path }`, where `path` may be `""`, `"~"`, `"~/sub"` or
an absolute path) is the phone's workspace picker. It answers
`{ path, home, crumbs, entries, truncated, canCreateDirectory: false }`, lists
**directories only**, never recurses, caps the page at
`HOST_LIMITS.directoryEntries` (200), and never writes: this Host cannot create
folders for a Remote Client. Errors use `ACP_DIRECTORY_UNAVAILABLE`.

`dsh/workspaceCreate` (`{ backend, path, title? }`) requires an existing
canonical directory and returns
`{ workspaceId, path, title }` where `path` repeats the opaque `workspaceId`
(never an absolute host path) so a DSH catalog client stores an id. The title is
always `basename(path)`; the Host persists the root and does not store a custom
title. Errors: `ACP_WORKSPACE_UNAVAILABLE` (invalid/missing/unpersistable) and
`ACP_WORKSPACE_LIMIT` (quota).

`initialize` returns `defaultWorkspaceId`. `session/new` may omit `cwd`; the
Host then uses the first configured workspace root instead of failing with
`ACP_WORKSPACE_UNAVAILABLE`.

Streaming events: `session/update` carries at least `agent_message_chunk`,
`prompt_completed` and `prompt_failed`. **`turn_end` does not exist** — clients
must terminate a turn on `prompt_completed`/`prompt_failed`. `prompt_failed`
includes a `code` field.

Control frames: `connect.accepted` guarantees only `connectionId`; P0 reuses the
control socket for Relay and never returns `relayEndpoint`/`relayTicket`/
`relayNodeId`/`relayEpoch`, so clients must not depend on them.
`connect.rejected` carries `{ connectionId, code, message }`; `code` is one of
`authorization`, `capacity`, `auth`, `membership`, `identity`, `pinned-key`,
`acp`.

Deliberately absent: generic ACP passthrough, `harness.remote.*`, Codex,
plugin routes, file/terminal tools, archive APIs, transfer streams and
`dsh/sessionHistory` (history comes from `session/load` replay).

## Semantics worth knowing

- **Disconnect ≠ cancel.** A lost Remote connection releases the session
  subscription and answers that connection's pending approvals with
  `cancelled`; the engine run keeps going and frames are buffered (2 MiB per
  session) for replay on the next `agent.acp.stream.open`.
- **No prompt replay.** `clientRequestId` is idempotent per session; a duplicate
  returns the existing `turnId` with `accepted: false` and never re-sends.
  A genuinely new attempt must use a new id.
- **History after restart.** A `session/load` for a session created in a
  previous desktop process needs the session authority to be re-established:
  the Client normally reads `dsh/sessionList`/`session/list` first (the Host
  re-validates the engine-reported cwd against the allowlist), or passes the
  scoped `workspacePath` on `session/load`.
- **Replay batching.** A `session/load` caller may pass `batchUpdates: true`.
  The Host then packs up to `HOST_LIMITS.replayBatchUpdates` `session/update`s
  into one frame (`params.updates`, `params.update` stays empty) and closes the
  replay with `{ sessionUpdate: 'history_replay_completed' }`. Without it, a
  long history is paced at 90 frames/s and the client sees it drip in as if the
  turn were still running. Older clients ignore the extra parameter and keep
  receiving one update per frame.
- **One owner per session.** A second connection gets `ACP_SESSION_OWNED`.
  Ownership is released when its connection drops.
- **Approvals belong to the initiating connection.** No multi-device broadcast;
  `allow_once`/`reject_once` only, mapped to the upstream option ids.
- **Relay frame pacing.** The Noise layer fragments every message into 48 KiB
  Relay frames and the Relay counts messages, so one 500 KiB tool result is
  eleven of them. Pacing only ACP frames let a busy turn exceed the Relay's
  120-per-second budget, which closes the channel with `4001 RATE_LIMITED` and
  loops the client through reconnect. The Host now paces the frames it actually
  puts on the wire (90/s, 4 MiB/s), shared by every tunnel on the control socket.
- **Relay only.** Hello advertises `transport.relay`; P2P/TURN signaling is
  ignored. The coordinator must use the control-WebSocket Relay path
  (`relay` frames); independent `relay.attach` data sockets are not implemented.

## Verification (executed)

Run from `apps/desktop`:

```powershell
pnpm typecheck
pnpm vitest run src/remote-host
```

Covered by automated tests:

- Noise IK golden vector from upstream protocol v1 (`fixtures/noise-ik.json`),
  including transport ciphertext and counters.
- Workspace authority: prefix round-trip, allowlist containment, traversal and
  junction escape rejection.
- ACP bridge: allowlist, catalog, prompt streaming, terminal frames,
  `clientRequestId` echo, duplicate suppression, approval mapping/expiry,
  cross-connection ownership, disconnect/reconnect replay, cancel, history
  replay through `session/load`, and recovery of engine-only sessions after a
  desktop restart.
- In-process coordinator + Relay E2E: registration, hello, membership and
  identity checks, cross-account/forged-key/unknown-device rejection, two
  desktops registered under one account with distinct device ids, full prompt
  with permission, disconnect without cancel, duplicate prompt on reconnect,
  revoke, token rotation on `4002`, heartbeat ping/pong, ciphertext opacity.
- Logger redaction: tokens/keys/prompts/paths/tool output are dropped.

Manual real-engine smoke (not part of CI, needs a provider):

```powershell
# isolated engine so the user's data dir is untouched
$env:GOOSE_PATH_ROOT='<tmp>\opencode\crane-engine-smoke'
$env:GOOSE_SERVER__SECRET_KEY='<dev-smoke-key>'
$env:GOOSE_MODE='approve'
apps\desktop\src\bin\crane-engine.exe serve --platform desktop --host 127.0.0.1 --port 18777

$env:CRANE_ENGINE_SMOKE_ACP_URL='ws://127.0.0.1:18777/acp?token=smoke-secret-key-1234567890'
$env:CRANE_ENGINE_SMOKE_TOOL='1'    # approval test
$env:CRANE_ENGINE_SMOKE_CANCEL='1'  # cancel test
pnpm vitest run src/remote-host/__tests__/engine-smoke.manual.test.ts
```

Observed on 2026-12-02 against `crane-engine.exe` 1.61.1 with the free
`workbuddy/hy4flash-free` provider, coordinator being the protocol-conformant
test double:

- a real model turn over Relay streamed `agent_message_chunk` frames and ended
  with `prompt_completed / end_turn`; Relay bytes contained no plaintext;
- a real `shell` tool call produced `session/request_permission`, `allow-once`
  selected the engine's `allow_once` option and the turn completed;
- `session/cancel` produced a `cancelled` terminal frame.

Also executed against **production** `https://hermix.cssso.com` on 2026-12-03
(real Better Auth sign-in, real coordinator, real `crane-engine`, Relay only):

- two Host identities (`desktop-home`, `desktop-office`) registered on the same
  account with distinct device ids and engine sessions;
- production directory listed both Hosts; identity key stayed identical across a
  Host restart; revocation closed the Host connection and rejected its hello;
- real prompt streaming, tool approval (`allow-once`), cancel,
  `session/load` history replay, duplicate-prompt suppression, and
  disconnect-without-cancel/reconnect recovery all passed;
- the catalog returned an opaque workspace id and a sibling directory was
  rejected;
- production `/api/v1/auth/refresh` returned 200 with a valid refresh token and
  rotated the pair;
- Host log scan found no token, private key, absolute workspace path, prompt or
  tool output.

Limitations of that run (must not be read as full P0 closure): the two Hosts
were two independent processes on **one Windows machine under one OS user**
(not two computers or OS users), and the Remote Client was a protocol-faithful
script, **not an Android phone**. No screenshots/recording exist because no
phone UI was exercised.

Electron `safeStorage` was verified separately: encryption available, identity
round-trip succeeded, and the private key was not present as plaintext in the
encrypted blob. The production Host run above used an in-memory secret store,
not the OS-encrypted file, because it ran outside the packaged app.

Not verified: an Android real device, two real machines/OS users, a deployed
PostgreSQL + Better Auth session under the actual desktop UI, cross-account
collaboration, iOS, P2P/TURN, packaged-build safeStorage, and a real Workflow
Worker.

## Upstream reuse and licenses

| Source | Path | License | Notes |
|---|---|---|---|
| `ds-harness-remote` `packages/protocol/src` | `vendor/dsh-protocol` | MIT | commit `f5326bbc7d6eefeaf086ce8258f36a2fc4178afe`; verbatim |
| `ds-harness-remote` `packages/crypto/src` | `vendor/dsh-crypto` | MIT | same commit; one import-path adaptation (see `vendor/README.md`) |
| `@lukeburns/clatterjs` 1.0.0 | npm | MIT | Noise state machine used by upstream crypto |
| `@noble/ciphers` / `@noble/curves` / `@noble/hashes` | npm | MIT | primitives |
| `@agentclientprotocol/sdk` 2.8.0 | npm | Apache-2.0 | loopback ACP client |
| `ws` / `@types/ws` | npm (dev) | MIT | test transports |

No DSH runtime, Harness gateway, coordinator server or mobile code was copied.

## Contract gaps and open items (feedback to cloud/mobile)

1. **`workspace/catalog` name.** The DSH contract has no such RPC; Crane maps it
   to `harness.transport.describe.workspaceTypes` plus
   `agent.acp.call dsh/workspaceList`. Mobile must use the DSH adapter, not a
   new RPC name.
2. **Capability publication.** `agent.acp.crane.v1` exists only in this repo's
   note; if cloud/mobile require it upstream, it must be proposed to
   `ds-harness-remote`. We did not modify their contract.
3. **History.** `dsh/sessionHistory` is not implemented; mobile should load
   history with `session/load` replay (after a catalog read, or with a scoped
   `workspacePath`). If the DSH Android chat screen always calls
   `dsh/sessionHistory`, that is a blocking gap needing a projection spec.
4. **Relay mode.** Only control-WebSocket Relay is implemented. A coordinator
   that exclusively offers `transport.relay.attach` data sockets would need an
   additional Host implementation (capability negotiation currently declares
   only `transport.relay`).
5. **Workflow Worker scopes.** A Worker is accepted as a normal same-account
   Client. Dedicated orchestrator identities, per-workflow device/workspace/tool
   scopes and durable run/step/attempt ids are P4 work; P0 only guarantees
   per-`clientRequestId` prompt idempotency.
6. **Approval broadcast.** By design a single approval goes to the connection
   that started the turn. Cloud-side durable approvals must persist the Worker's
   request and forward a decision back over that same connection.
7. **Workspace id shape.** The canonical id is `crane:cwd:<sha256>`. The
   legacy `path` field is still returned for older DSH catalog consumers, but
   its value is the opaque id, not a filesystem path. Mobile must pass the
   catalog `workspaceId` (or that legacy `path` value) back unchanged; the Host
   also tolerates a double-prefixed/encoded id, but only exact catalog roots are
   accepted.
7b. **Picking a new workspace.** Browsing and creating a workspace are ACP
   calls (`dsh/directoryList`, `dsh/workspaceCreate`), not the harness
   `directoryPicker/list` proxy: that proxy belongs to the Harness gateway and
   is not served by a `crane` Host. `dsh/workspaceCreate` returns the opaque
   `workspaceId` in `path`; mobile must build the catalog entry from that value
   rather than reconstructing `crane:cwd:<encodeURIComponent(path)>`, otherwise
   the catalog shows the same folder twice (one opaque, one legacy id).
8. **Multi-engine desktops.** P0 attaches to the first live `crane-engine` lease;
   per-window/per-engine host instances are not exposed.
9. **Bootstrap auth.** The desktop can bootstrap with an account Bearer or
   Better Auth email/password envs and already sends the trusted `Origin` on
   `/api/auth/*`. A real desktop login UI / token refresh for the account
   session is still P1; the device credential rotation is implemented.
10. **Idempotency is in-memory.** Prompt dedupe survives phone reconnects but
    not a desktop process restart. A coordinator/Worker must treat a prompt
    whose Host restarted as outcome-unknown and ask the user before retrying;
    persisting turn ids is P4 work.
11. **Pinned keys do not rotate automatically.** If a phone reinstalls with the
    same `deviceId` but a new identity key, the Host rejects it until the
    desktop clears/re-provisions that device. A controlled rotation flow (and
    its membership proof) is still needed.
12. **IPC trust.** `remoteHost.configure` is available to the renderer through
    the preload bridge. P0 relies on the existing sandbox/contextIsolation
    model; a dedicated settings UI plus confirmation should gate coordinator URL
    changes before release.
