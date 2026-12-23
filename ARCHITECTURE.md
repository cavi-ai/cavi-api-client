# Architecture

`@cavi-ai/api-client` is one provider-agnostic TypeScript client package. Every
provider implements a universal `RuntimeClient` contract; gateway-style providers
extend it with `GatewayApiClient`. The public API stays unified even when a provider,
product extension, or UI framework needs custom behavior behind the boundary.

## Layers

```text
src/index.ts
  -> core/
  -> contracts/
  -> providers/hermes | providers/openclaw | providers/claude | providers/codex | providers/agy | providers/opencode | providers/pi
  -> extensions/cavi
  -> frameworks/react | frameworks/ui-message-stream
```

- `core/` owns shared HTTP, WebSocket, JSON-RPC, SSE, data-envelope, error, and
  gateway-client primitives, plus the universal `RuntimeClient` contract and the
  canonical run-stream contract in `core/runtime/`. It must not import provider,
  extension, or framework modules.
- `contracts/` owns provider-agnostic path tables, surface maps, path resolvers,
  and the team manifest *interface* — its types, normalization, a
  `TeamRouteResolver`, and a `TeamManifestSource` seam (host-supplied data).
- `providers/*` adapt a concrete backend to the shared client interfaces. Gateway
  providers (Hermes, OpenClaw) implement `GatewayApiClient`; runtime-only providers
  (Claude / Anthropic, Codex / OpenAI Responses, AGY / Antigravity,
  OpenCode, Pi) implement `RuntimeClient`. AGY connects to compatible HTTP
  orchestration services; the adapter does not launch the native CLI or SDK.
  Pi is the exception: it launches the local `pi --mode rpc` process over the
  Node-only stdio transport, so its entry is Node.js only. They
  may customize endpoint maps, headers, auth scheme, default surfaces, and
  transport method mapping, but they reuse the core transports and error handling.
- `extensions/cavi/` owns CAVI-specific product adapters, plugin contracts,
  fallback snapshots, and DTO shaping. It composes the generic core instead of
  changing the provider interface. The complete, compiler-checked ownership
  inventory and the four released provider forwarding exceptions are recorded
  in [CAVI Extension Ownership](https://github.com/cavi-ai/cavi-api-client/blob/main/docs/extension-ownership.md).
  Its runtime-control registry enhancer clones an application registry and
  wraps configured OpenClaw and Hermes factories with the typed `cavi.control`
  extension; it does not mutate the base
  registry, root capability matrix, provider-neutral factory, or other modules.
  Canonical normalized-kind cardinality and semantic kind/alias resolution are
  validated before composition, so missing, ambiguous, and alias-shadowed
  registries fail closed. Mutable extension configuration is snapshotted per
  registry while opaque runtime resources retain caller-owned identity.
- `frameworks/ui-message-stream/` maps canonical run events into UI message
  stream chunks. It is optional and framework-agnostic.
- `frameworks/react/` contains optional React bindings. React is an optional peer
  dependency and is never imported by the root entry.

## Provider Model

The independent Python package provides native async lifecycle clients for all
eight runtime providers. HTTP providers use HTTPX; OpenClaw uses an optional
WebSocket dependency; Pi owns an asyncio subprocess per run. Explicit configuration owns credentials and server
addresses. Routes live in `python/cavi_runtime/paths.py`; shared fixtures check
Claude, Codex, and AGY mappings against TypeScript adapters.

Python OpenClaw preserves native outcome status separately from canonical
completion status. Managed Agents retrieves completed text from bounded,
paginated session events. OpenCode owns active submission tasks and drains
their abort cleanup before closing HTTP; a shared shutdown task survives caller
cancellation.

Python native and bridge clients share a local `wait_for_run` implementation.
Poll count and a monotonic deadline bound observation, including pending reads.
Event-based abort and task cancellation leave the client and retrieval owned by
the application; retained observations consume late errors when they settle.
The helper performs no submission, backend cancellation, retry, or client close.

Native Python selects OpenCode v2 explicitly through `api_version=2`; the
default remains the v1 lifecycle. Managed Agents enables workflow-aware
completion with `observe_run_completion=True` in Python and
`observeRunCompletion: true` in TypeScript. Both rebuild the latest turn from
bounded, ordered history. TypeScript streams and the interactive driver apply
the same observed completion rules when enabled; the driver's option is
configured separately. OpenClaw's TypeScript `normalizeRunStatus` option
preserves native status alongside canonical outcomes and exact text.

The optional Node-only runtime bridge in `core/transport/node` serves serialized
lifecycle calls for an explicitly supplied `RuntimeClient`. The async Python
module owns a persistent subprocess and retains existing adapter semantics.
Versioned, bounded JSON Lines carry results and safe structured errors;
framing failure or an active-call timeout closes the Python-owned process.
Backend cancellation remains an explicit lifecycle operation. Provider
construction stays in trusted application factories in bridge mode.
See [Python runtime access](docs/guides/python-runtime.md).

The contract is tiered. **`RuntimeClient`** is the universal surface every
provider implements — `getRuntimeCapabilities`, `startRun`, optional
`getRun`/`cancelRun`, optional `streamRun`, and an optional batch surface
(`submitBatch`/`getBatch`/`cancelBatch`/`getBatchResults`/`iterateBatchResults`). **`GatewayApiClient`** extends it for
gateway backends, adding teams, kanban, workspace, and operator surfaces. Each
provider declares a capability profile; raw calls to unsupported surfaces can
throw typed errors. The application facade represents known failures as gaps.

Above those tiers sits a single front door. `createApiClient(provider, options)`
(`src/providers/create-api-client.ts`) resolves the provider, constructs its
runtime client, auto-wires the capability resolver and gateway backends from
`baseUrl`/`webSocketUrl`, and returns a `CreatedCapabilityClient` with every
capability accessor present. Custom `CapabilityClient` implementations may omit
`attachRun` and `iterateBatchResults`. Gating moves from method
presence into the return value: each call resolves a `CapabilityResult`, either
`{ ok: true, data, source: "live" }` or `{ ok: false, data: null, gap }` carrying
the same `ContractGap` vocabulary the degradation envelope uses. This is the
result-returning counterpart to the tiered contracts below, which still throw
`EndpointNotFound`; the facade's only remaining throws are the envelope's
carve-outs, authentication (401/403) and unknown-classified errors.

The facade disposes the runtime instance it constructs when the runtime
implements the optional disposal hook. Gateway wiring still owns shared
transport teardown. Only the latest capability resolution may update the
facade's support map and manifest.

The OpenClaw adapter keeps a bounded mapping from accepted run IDs to session
keys. Cancellation sends the owning key with the run ID. A caller recovering
a run through a new client can supply the persisted key.

Capability declarations have one static source, `PROVIDER_CAPABILITIES`, which a
runtime resolver may override per instance — the live gateway handshake is
authoritative, the static table is the conservative fallback.

Consumers build one client and choose a provider through a runtime-owned registry.
`createGatewayProviderRegistry` holds gateway providers; the generic
`createRuntimeProviderRegistry` also accepts runtime-only modules. Built-in
modules live under `src/providers/{hermes,openclaw,claude,codex,agy,opencode,pi}`;
host applications can supply their own `RuntimeProviderModule` /
`GatewayProviderModule`. OpenCode is explicitly registered from
`@cavi-ai/api-client/providers/opencode`; there is no default OpenCode module.
Pi is likewise registered explicitly from `@cavi-ai/api-client/providers/pi`
with a required absolute `cwd`.
A provider
authenticates through an `auth.resolveHeaders` credential scheme (bearer, cookie,
or api-key) instead of the core hardcoding a token.

The `createApiClient` facade accepts provider-neutral runtime HTTP policy
(`defaultTimeoutMs`, `cache`, `credentials`, and `onTrace`) for runtime HTTP
clients. Provider credentials and required protocol headers remain owned by
provider modules; retries and control-plane connections are configured
separately.

The provider-neutral module, registry, and `createRuntimeClient` factory live in
`core/runtime/providers`; gateway provider APIs extend and compatibility-export
that kernel. Narrow runtime provider entries exclude CAVI product adapters.
Hermes and OpenClaw team registries are owned by `extensions/cavi/providers`
and exported from `./extensions/cavi` only.
The public `testing` entry exposes runner-neutral conformance reports for
third-party provider authors, including one shared raw-gateway harness that
binds a channel to controllable driver events and lifecycle state without a
provider discriminator. Both OpenClaw and Hermes drivers must pass that same
request, raw-event, reconnect, abort, unsupported-operation, and exact-once
disposal contract.

OpenClaw/Hermes-specific behavior belongs in the matching provider module; Claude
(Anthropic) is runtime-only and maps `startRun` to the Messages API. Claude also
implements the batch surface (`supports.batch`) over Anthropic Message Batches
(`/v1/messages/batches`), with results mapped to `RuntimeRunStatus` by `customId`.
Codex also implements the batch surface (`supports.batch`) over the OpenAI Batch API
(JSONL upload → batch creation → poll → download), with results mapped to
`RuntimeRunStatus` by `customId`; downloaded result JSONL is parsed strictly so
malformed provider files fail with `invalid_json` instead of silently dropping rows.
Definitive create rejections trigger deletion of the uploaded input file.
An uncertain create outcome leaves the file available for reconciliation.
Claude Messages, Codex, and AGY streams require an observed terminal event.
Premature EOF reports a protocol error (`transport_protocol_error`); terminal
events release the response reader and prevent later frames from changing the
outcome. Caller cancellation settles the
facade independently of best-effort backend cancellation.
Synchronous run snapshots isolate nested usage and error metadata from callers;
retrieval and cancellation of an unremembered run report `unknown`. Gateway
snapshot caches retain at most 256 settled entries per cache, pruning expired
entries on access. Live requests remain registered until they settle. Cached
session reads own their transport request; a caller signal ends that caller's
local wait without cancelling another observer or the backend request.
Framed transports grow reusable buffers geometrically and scan only new bytes;
fragmentation does not repeatedly copy or rescan the accumulated frame. Gateway
and runtime registries share registration logic and deduplicate each module's
normalized aliases. Gateway-only `generic` normalization remains at its wrapper.
OpenClaw profile configuration projects the selected agent through the gateway's
JSON schema. Mutations send only agent-specific fields with the observed config
hash, preserving shared defaults, other agents, and server-side secret handling.
Stale revisions, changed sources, readonly fields, and redacted values fail
before mutation. The adapter supports keyed and legacy array agent rosters.
Claude also carries a `managed-agents/` subtree (beta `managed-agents-2026-04-01`):
`ClaudeManagedAgentClient` is a second, stateful `RuntimeClient` over Anthropic's
server-run agents (full agent/environment/session lifecycle) with SSE steering,
outcomes, threads, memory, vaults, session resources, scheduled deployments,
webhook verification, and a `TeamManifest`→teams mapper. It is additive and re-exported from the same `providers/claude` entry, so
the stateless Messages-API client is unchanged. Codex (`providers/codex`, OpenAI
Responses, default `gpt-5-codex`), and OpenCode (`providers/opencode`, server `1.18.27`,
`legacy-http-sse`) are additional runtime-only providers. AGY (`providers/agy`)
requires an application-provided HTTP orchestration service. Native CLI login
and JSON/NDJSON are separate from this adapter's HTTP contract. OpenCode v1 supports `runs` and
`streaming` only: its lifecycle is health → scoped session → synchronous
message, while `getRun` reconciles server session/status/history, `cancelRun`
uses session abort, and streaming subscribes to SSE before sending
`prompt_async`. It does not reconnect or replay, and caller abort performs
best-effort cleanup. The separate `OpenCodeV2ApiClient` and
`createOpenCodeV2ProviderModule` use location-scoped v2 sessions, prompt admission,
explicit session outcomes, bounded message pagination, and interrupts. They
advertise polling only. Both clients reuse the authenticated HTTP transport;
v2 does not invoke legacy health checks or lifecycle routes. Pi
(`providers/pi`, verified against Pi `1.7.0`) supports `runs` and `streaming`
over Pi's JSON Lines RPC mode. Each run owns one child process: `get_state`
supplies the session ID used as the run ID, one `prompt` starts the run, and
`agent_settled` ends it before the process is closed. `getRun`/`cancelRun` are
sync-store, with `abort` for in-flight runs; extension dialogs are declined.
Each ships a `RuntimeClient` + provider module and passes
the shared conformance kit. CAVI Control
and plugin/operator behavior belongs in `extensions/cavi`. Keeping these planes
separate lets each provider track its own API without turning the core package
into a single-provider client. The shared conformance kit
(`src/__tests__/support/runtime-conformance.ts`) is the executable contract every
provider must pass.

## Execution and Control-Plane Separation

The execution plane remains `RuntimeClient`: runs, run status, cancellation,
streaming, and optional batch processing. `RuntimeControlPlane` is an additive,
optional plane for provider discovery and administration. It groups six focused
clients—sessions, models, usage, tasks, workspace, and read-only authentication
status—alongside normalized control-plane events and independently declared
transport capabilities.

`RuntimeControlClient` is an additive, required-shape facade over those
seven modules: authentication status, sessions, models, usage, tasks, workspace,
and events. It also owns an immutable typed extension registry and an idempotent
`dispose()` lifecycle method. Extension descriptors give later capabilities a
provider-neutral discovery seam without adding provider-name branches to core.
The optional singleton `gateway.raw` descriptor uses that seam for arbitrary
gateway operations, unchanged raw event snapshots, connection state, and an
exact-once asynchronous lifecycle. It does not widen normalized
`RuntimeControlClient.events`, claim that a provider implements the extension,
or overlap the product-specific `cavi.control` adapter.
OpenClaw owns the extension through its gateway WebSocket. Hermes installs it
only with a configured JSON-RPC message channel; its normalized SSE run-event
surface is separate and REST-only Hermes configurations do not claim raw
support. Provider-neutral core and testing modules cannot import concrete RPC,
WebSocket, SSE, JSON-RPC, or provider drivers.
`RuntimeControlClientOptions.gatewayConnection` composes the existing
provider-neutral `GatewayRpcClientOptions` for owned gateway handshakes and
request controls. OpenClaw forwards those settings into its owned WebSocket;
injected transports remain authoritative and caller-owned. Hermes rejects
semantically supplied settings field by field with `CapabilityUnavailable`, because its
dashboard JSON-RPC channel has no equivalent connect handshake. This prevents
security configuration from being silently discarded.
`RuntimeControlClientOptions.gatewayReconnect` is the provider-neutral opt-in
policy for the canonical gateway lifecycle and reuses `TransportRetryPolicy`.
The shared lifecycle owns bounded backoff, retryability gating, in-flight-only
connect deduplication, state publication, and timer cancellation. OpenClaw
supplies truthful RPC close/auth/protocol metadata. Hermes rejects the policy
and post-close reconnect explicitly because a fixed dashboard message channel
cannot be safely rebuilt in place.
Explicitly undefined fields and scope arrays that core normalizes to omission
are accepted. So are zero request timeout, concurrency, and pre-auth timeout,
whose shared resolvers select defaults. Protocol zero, false, blank identity
strings, and empty pre-auth maps are still supplied because they can change the
shared RPC behavior.
When an
adapter is unavailable, `createUnavailableRuntimeControlClient` preserves the
shape while rejecting every module operation with a fresh
`CapabilityUnavailable` that identifies the provider and capability; disposal
remains side-effect free. The existing optional `RuntimeControlPlane` is
preserved for declaration-driven providers.

This vocabulary is a pre-release direct rename of the unreleased facade and
factory architecture, not a compatibility removal. The unreleased names have no
aliases; the older released `RuntimeControlPlane` declaration architecture stays
intact.

The provider registry is also the boundary for canonical construction. Core
remains registry-driven and never imports provider implementations. The
package-root `createRuntimeControlClient(provider, options)` supplies a fresh
registry composed at the provider layer from the shipped Hermes and OpenClaw
modules unless the caller supplies `options.registry`. It uses the registry's
existing kind/alias normalization and delegates to an optional provider
`createRuntimeControlClient` hook, and falls back to the required unavailable
facade. Its configuration remains provider-neutral (`baseUrl`, `webSocketUrl`,
`token`, `resolveAuth`, `signal`, `trace`, `transport`, and `registry`), so adding
the facade does not couple core to a provider. OpenClaw registers that hook at
the provider layer; providers without one fall back truthfully to the typed
unavailable facade.

The OpenClaw boundary resolves fresh auth before a factory-owned WebSocket is
opened and validates all native payloads before mapping. Wire parser failures
are converted at each operation boundary into sanitized, non-retryable protocol
errors. Workspace identity is derived only from explicit upstream workspace
strings, and upstream cost without a validated currency is not promoted to
canonical available cost.

The provider-neutral `transport` option is also the deterministic test seam.
The OpenClaw provider recognizes a structurally compatible request/subscription
transport internally, so tests exercise the real package registry and factory
path without placing an OpenClaw-specific contract in the root API. The public
canonical conformance runner checks every required method, exercises supported
and unavailable behavior, and owns facade disposal with `try`/`finally`. Its
harness declares the expected provider ID, and unavailable results conform only
when both that ID and the operation-specific canonical capability match exactly.

Provider declarations are stable-first and truthful: an absent or experimental
module is unsupported, and a factory may return only modules it declares. The
OpenClaw declaration lists all seven modules and its stable authenticated
WebSocket transport; other declarations remain empty. The frozen root capability
matrix preserves every existing key and adds this detail additively.

OpenClaw event continuity follows the native gateway stream. Cursor resume is
unsupported: supplying any cursor rejects with
`CapabilityUnavailable("openclaw", "controlPlane.events.cursor")`. On reconnect,
the adapter emits `stream.reconnected` followed by `stream.gap` when continuity
cannot be proven; it does not claim replay.

The CAVI extension composes Hermes without changing that provider boundary.
The provider-neutral `baseUrl` targets Hermes's aiohttp API Server, whose
control plane is capability-discovered REST plus opt-in existing-run SSE. It
does not mount WebSocket and does not map cron jobs to runtime tasks. Hermes
dashboard calls use standard JSON-RPC 2.0 over a separately configured shared message-channel
contract, whereas OpenClaw uses its authenticated gateway handshake and custom
WebSocket RPC framing. The session module requires both dashboard REST and a
channel; only then can list and usage fall back from JSON-RPC to dashboard REST
for channel unavailability, while detail remains REST. Dashboard events require
only the channel and are JSON-RPC notifications. API Server SSE is installed
only when the caller supplies an existing run id, session key, and client
identity; no run mutation is invented.
Dashboard profiles are explicit (`dashboardProfile`): REST uses a profile query
and structured session RPC uses a profile parameter. An explicit dashboard token
authenticates owned WebSockets through the native token query; existing URL
credentials remain authoritative. Native API session listing is selected only
when the capability document advertises its endpoint. Its offset cursor is
bounded; native session usage remains unavailable.
The facade owns every active SSE subscription, suppresses delivery after
disposal, and aborts streams exactly once. API Server resolved authentication
and explicit dashboard-token authentication remain origin-scoped and cannot
override or leak into each other.
Natural stream completion and transport failure unregister the subscription
before later runtime disposal, including completion-before-registration races.

An explicit Hermes dashboard token suppresses authentication resolution and
wins over the generic token. Without a dashboard token, a resolved
nonblank authorization header wins; when resolved headers contain no authorization
or only a blank value, the
generic token supplies bearer authorization and unrelated headers remain. Owned
channels are closed on disposal and reverse-order construction unwind; borrowed
channels retain caller ownership unless explicitly transferred. CAVI plugin
task and workspace modules are independently installable from the dashboard
modules. Tasks model operator task lifecycle rather than cron schedules, and
workspace output requires explicit upstream workspace identity. Operator-backed
results report the actual wire transport; local fallback records remain non-wire
and are not normalized as runtime-control task or workspace results. Provenance
is section-specific so partial task or registry outages cannot inherit another
section's successful wire transport. Uncertain cost
or cost without validated currency stays provider data instead of becoming a
canonical monetary amount.

The package contract is canonical for its consumers while upstream wire APIs
remain provider-owned and mirrored. The seven facade modules are `authStatus`,
`sessions`, `models`, `usage`, `tasks`, `workspace`, and `events`. Resources
created by the OpenClaw factory are client-owned and closed by `dispose()`;
injected transports are caller-owned and are never closed by the facade.

Authentication status is metadata, never credential transport; secret-bearing
fields such as tokens, API keys, passwords, cookies, and authorization headers
are prohibited. Hosted Codex using OpenAI Responses is a distinct provider
identity. Prospective adapters and unimplemented transports belong in design
proposals rather than this description of the current package architecture.

Node-owned stdio and Unix-domain socket byte channels live behind the dedicated
`@cavi-ai/api-client/core/transport/node` subpath. The root and universal
transport graphs do not import this entry, and its public declarations use
structural process and socket shapes rather than Node library types.

The universal `@cavi-ai/api-client/core/transport` entry owns HTTP, SSE,
WebSocket, JSON-RPC, framing, lifecycle, and secret-safe error infrastructure.
Retries are finite and opt-in; mutation replay requires explicit idempotency.
Credentialed HTTP and SSE requests are pinned to the configured origin and do
not follow redirects. SSE resumes from a cursor with bounded event-ID dedupe and
a bounded incomplete-event buffer. WebSocket and gateway RPC reject oversized
inbound frames before JSON decoding; their default ceiling, and the SSE buffer
default, is 16 MiB.
WebSocket and Unix reconnects are bounded and do not replay pending writes.
JSON-RPC composes over WebSocket or framed stdio/Unix channels, and RPC trace
observers receive recursively redacted parameters, results, and errors. These
primitives are not a provider adapter and do not imply that any provider
implements a corresponding surface.

## Route Ownership

API route literals are centralized:

| Scope | Owner File(s) |
| --- | --- |
| Global gateway contracts | `src/contracts/paths.ts`, `src/contracts/surfaces.ts` |
| CAVI extension contracts | `src/extensions/cavi/contracts/paths.ts`, `src/extensions/cavi/contracts/surfaces.ts` |
| AGY provider routes | `src/providers/agy/paths.ts` |
| Claude provider routes | `src/providers/claude/paths.ts` |
| Codex provider routes | `src/providers/codex/paths.ts` |
| OpenCode provider routes | `src/providers/opencode/paths.ts` |
| Pi RPC protocol (no HTTP routes) | `src/providers/pi/protocol.ts` |
| OpenClaw provider manifest | `src/providers/openclaw/manifest.ts` |

Clients, adapters, React hooks, and provider modules should import path constants
or use resolver helpers instead of assembling paths inline. The hardening tests
enforce this for both bare paths and full URLs with embedded paths.
Generic CAVI plugin routes use `resolvePluginApiPath`; portal-dispatch routes use
the separate `resolvePortalApiPath` contract. The legacy library base remains an
input-normalization alias and does not redefine the plugin library surface.

## Data And Failure Semantics

Gateway data loaders return typed `DataEnvelope<T>` values when graceful
degradation is expected. Known backend gaps can fall back through `withFallback`
or `withMutationResult`; auth failures and unknown errors still throw typed
errors.

Transport and parsing failures should preserve the package's error classes:
`HttpApiError`, `GatewayHttpError`, `GatewayRpcError`, or `ApiClientError`.
Callers branch with guards such as `isAuthError`, `isAbortError`, and
`getErrorStatus`.

Run outcome codes (`RunFailed`, `RunCancelled`, `RunIncomplete`, and
`RunOutputMissing`) and the `Run` error type are an additive vocabulary for
application policies that require completed output. They do not change
provider return values or facade gaps. Incomplete observations do not prove
backend failure; cancellation is separate from local request abort. Retain
run identity in `cause` for reconciliation and keep it out of public responses.

`core/runtime/run-results.ts` supplies opt-in completion and text requirements
for run statuses and caller-collected stream outcomes. It uses core error
classes and structural stream inputs, without importing application contracts.
Completion checks preserve the original object and narrow its type; output
checks preserve explicit empty strings. These pure helpers perform no transport
or lifecycle operations and never alter raw provider or facade results.
Development examples borrow caller-owned clients and use these helpers at the
application boundary; release-pinned examples keep their compatible checks.

`contracts/run-wait.ts` provides bounded waiting over the facade's retrieval
contract. It owns sequential polling, local timers, and signal listeners; it
returns the last observed state with an explicit stop reason and preserves
retrieval gaps. It never submits, cancels, retries failed calls, or disposes.
Local abort/deadline races safely observe a pending retrieval's eventual
settlement without aborting the transport. The helper checks the returned run ID
before accepting an observation. Rejected client calls propagate unchanged.
Keeping this helper in `contracts` avoids a core dependency on the
application facade or its gap envelopes.

## Runtime Boundaries

`RuntimeRunErrorDetails` carries observed provider error code/type/reason
strings on run statuses and failed stream events. An internal projection
copies only non-empty own data properties; it omits arbitrary native payloads
and infers no retry policy. Codex responses/streams, Claude error streams, OpenClaw error streams, and AGY
responses/streams populate details when available. The facade forwards events and retains
failed-event details in `RunStreamOutcome`; completion helpers preserve them
through the original error cause. This execution data is separate from the
client/transport `RuntimeErrorMetadata` contract.

Filesystem integrations must receive an explicit `repoRoot` or resolve
`REPO_ROOT` through `src/core/env/repo-root.ts`. This package must not assume a
host checkout layout, mobile repo structure, or product gateway installation.

The package ships as ESM with generated TypeScript declarations, zero runtime
dependencies, and optional framework peers.
