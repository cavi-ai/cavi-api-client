# Changelog

All notable changes to `@cavi-ai/api-client` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> `0.1.x` were unpublished pre-release iterations. `0.2.0` is the first tracked
> public release; the history below starts here.

## [Unreleased]

### Added

- `waitForBatch` waits until an existing batch reports `resultsAvailable` or
  fails without results. It leaves submission, cancellation, and disposal to
  the caller.
- `attachRun` subscribes to an existing Hermes or OpenClaw run without
  submitting it again. Attachment observes future events only. Abort stops
  local observation and does not cancel the backend run.
- `iterateBatchResults` yields Codex and Claude batch results as JSONL lines
  arrive. Aborting or leaving iteration early closes the download. A malformed
  line fails the iterator with its physical line number.
- Client factories expose `attachRun` and `iterateBatchResults` through `CreatedCapabilityClient`.
  Custom `CapabilityClient` implementations can omit these methods.
- `createStreamTextCollector` collects `message.delta` text, prefers an explicit
  terminal `run.completed` output snapshot, and preserves the last accepted text
  if a delta or snapshot exceeds the caller-supplied `maxChars` bound.
- `@cavi-ai/api-client/frameworks/ui-message-stream` maps canonical run events
  into UI message stream chunks without changing `CapabilityClient.streamRun`.
- `createMemoryConversationSession` stores conversation items in memory and
  replays them into the next `startRun` body. Persistence stays caller-owned.

### Changed

- Capability maps, manifests, refresh, and operation gates read one internal
  snapshot. Buffered and streamed SSE parsing share one framing cursor.
- Stream settlement, abort handling, and outcome mapping live in one internal
  module used by the capability facade.

### Fixed

- Gateway poll fallback and SSE run events compare supplied run IDs exactly.
- OpenClaw and Hermes streaming calls close their subscriptions when a consumer's
  event callback throws.
- Native Python `managed_lifecycle` and `native` no longer import each other;
  shared `failure` and `record` helpers live in `cavi_runtime.payload`.

## [0.23.1] - 2026-12-22

### Fixed

- Add the package repository URL required by npm trusted publishing.

## [0.23.0] - 2026-12-21

### Added

- Pi coding agent provider on the Node.js-only
  `@cavi-ai/api-client/providers/pi` entry. `PiRpcClient` and
  `createPiProviderModule` drive Pi's JSON Lines RPC mode (`pi --mode rpc`)
  with one owned child process per run in an explicit absolute `cwd`. Runs and
  streaming map text deltas, tool executions, and `agent_settled` to the
  canonical contracts; `getRun`/`cancelRun` are sync-store with Pi `abort` for
  in-flight runs; `runTimeoutMs` bounds `startRun`; `dispose()` aborts
  in-flight runs. Extension dialogs are declined so headless runs never block.
  Verified against Pi 1.7.0.
- Native Python Pi client through `create_runtime_client("pi", cwd=...)`, with
  the same process model and status mapping, checked against shared
  TypeScript/Python transcripts.
- `pi` entries in `PROVIDER_CAPABILITIES` and
  `RUNTIME_PROVIDER_CAPABILITY_MATRIX` (runs and streaming over a stable
  `stdio` transport).
- Forward `normalizeRunStatus` from `createApiClient("openclaw", ...)` to the
  OpenClaw runtime client for opt-in canonical run outcomes and exact text.
- Document agent quickstart recipes for OpenClaw CLI mode and AGY orchestration
  in `AGENTS.md`.

### Fixed

- Extend `readNativeRunErrorDetails` to project both native wire keys
  (`code`/`type`/`kind`/`reason`) and canonical `RuntimeRunErrorDetails` keys
  with prototype-safe own-property reads.
- Align OpenClaw canonical run normalization in TypeScript and Python across
  cancellation `stopReason` values, terminal vs. poll `timeout` outcomes, and
  visible `terminalReply.text` fallback with empty-string preservation.
- Gate all 14 RPC-method-backed OpenClaw capability keys to `false` when
  `features.methods` is advertised as an array (including `[]`), and harden
  OpenClaw run-event stream error extraction, empty text preservation, and array
  payload rejection.
- Normalize Antigravity (AGY) run statuses (`in_progress` → `running`,
  `queued` → `started`, `canceled` → `cancelled`), trim `model`/`defaultModel`,
  preserve empty output strings, project `error`/`errorDetails`, report
  `TransportProtocolError` on premature AGY stream EOF in TypeScript, and
  normalize non-string AGY status with `transport_protocol_error` in Python.
- Normalize trailing path and identifier separators in linear time and write
  dotted agent-config edits to own data properties.
- Dispose Pi through the application facade and wait for owned child processes
  to exit.
- Apply the gateway polling deadline to in-flight requests and body reads.
  Process fragmented SSE events without rescanning buffered event text.
- Keep refreshed capabilities when an older resolver finishes, and reject
  run-status observations carrying a different run ID.
- Remove the uploaded Codex input file after a definitive batch creation
  rejection. Keep the file when the submission outcome is uncertain.
- Send the owning session key when cancelling OpenClaw runs on multi-agent
  gateways. TypeScript and Python callers can supply the key for a recovered
  run.

## [0.22.1] - 2026-11-17

### Security

- Update Undici and Vitest development dependencies to patched releases.

## [0.22.0] - 2026-10-21

### Added

- Bounded Python `wait_for_run` for native and bridge clients, with typed results,
  local cancellation, and preserved in-flight retrieval ownership.
- OpenClaw profile configuration reads and revision-guarded RPC patches for
  keyed and legacy agent rosters, preserving shared defaults and other agents.

### Fixed

- Reject truncated Claude and Codex streams, release terminal stream readers,
  and settle caller cancellation independently of backend cleanup.
- Isolate remembered run snapshots and report unknown synchronous runs honestly
  when cancellation cannot observe them. Bound gateway snapshot caches and keep
  shared reads independent of each caller's cancellation.
- Decode fragmented JSON Lines and Content-Length frames with linear copying,
  retaining UTF-8 validation and frame limits. Deduplicate normalized provider
  self-aliases consistently across gateway and runtime registries.
- Update Vite and markdown-it development dependencies to patched releases for
  editor command injection and Markdown parsing denial-of-service vulnerabilities.
- Include only the selected offline documentation snapshot in npm packages,
  excluding archived documentation versions.

## [0.21.0] - 2026-10-14

### Added

- Native Python lifecycle clients for all seven providers as `cavi-api-client`
  and an optional TypeScript adapter bridge. Native installation requires no
  Node/npm.
- Independent PyPI release workflow that publishes validated Python
  distributions through Trusted Publishing.
- Export the Hermes runtime control factory and options from the provider
  subpath for typed dashboard and profile configuration.
- OpenCode v2 polling clients: `OpenCodeV2ApiClient`,
  `createOpenCodeV2ProviderModule`, and Python `api_version=2`. Existing v1
  clients retain their routes and behavior. V2 streaming is unsupported.
- Opt-in observed completion for Managed Agents polling, streaming, and the
  interactive driver, with bounded full event history and workflow tracking.
- Opt-in canonical OpenClaw TypeScript outcomes and exact response text through
  `normalizeRunStatus`, retaining the native `provider_status`.

### Fixed

- Provision Git documentation snapshots independently of same-version npm
  artifacts while retaining commit and digest verification.
- Advertise the installed Python package version in OpenClaw connections.
- Release AGY SSE responses after upstream completion or failure without waiting
  for the server to close the connection.
- Clarify AGY HTTP versus native CLI/SDK interfaces and distinguish OpenCode v1
  streaming from the opt-in v2 polling adapter in provider documentation.
- Include the required agent selector type when Python creates Managed Agents
  sessions, including sessions pinned with `metadata.agent_version`.
- Link provider and Python references to versioned compatibility options and
  document their opt-in defaults consistently across language guides.
- Route Hermes dashboard REST and RPC calls to an explicit `dashboardProfile`,
  authenticate owned dashboard WebSockets with `dashboardToken`, and use
  advertised native API Server session pagination. Native API Servers report
  session usage as unavailable rather than calling an absent route.
- Normalize native Python OpenClaw completion and failure outcomes while retaining
  provider status and exact response text.
- Retrieve completed Managed Agents text from paginated session events in Python.
- Abort active OpenCode prompts before closing Python-owned HTTP transport.
- Rebuild unavailable documentation baselines from their pinned source commit.
- Exclude Python bytecode from npm tarballs and documentation artifact pins.

## [0.20.0] - 2026-10-13

Unpublished source snapshot; these changes are included in 0.21.0.

### Added

- Native Python lifecycle clients for Claude, Claude Managed Agents, Codex,
  AGY, Hermes, OpenClaw, and OpenCode. Install independently of Node/npm;
  HTTPX is required and WebSocket support is an optional OpenClaw extra.
- Python 3.11 and 3.14 CI jobs build and test the installed wheel without Node.
- Generated 0.20.0 API reference and native Python setup guide.
- Async Python runtime lifecycle client and `cavi-runtime-bridge` executable,
  reusing application-owned TypeScript adapters over bounded JSON Lines.
  Includes operation discovery, completion helpers, structured errors,
  request deadlines, and subprocess cleanup. Requires Python 3.11+ and Node 20+.
- `serveRuntimeBridge` and protocol constants from `core/transport/node` for
  embedding lifecycle access with explicit adapter and stream ownership.

## [0.19.0] - 2026-10-09

### Added

- Canonical HTTP integration guide with explicit published/development boundaries
  and native HTTP consumer examples checked against the packed candidate.

- `RawHttpApiClient.consumeResponse` for consuming a response while retaining
  caller cancellation and the HTTP request deadline.

- Optional `RuntimeRunErrorDetails` on run statuses, failed stream events, and
  facade stream outcomes, carrying observed provider code/type/reason strings.
  Codex response/stream and Claude Messages stream mappings preserve available
  details alongside existing diagnostic messages and lifecycle behavior.

- `waitForRun`, `RunWaitOptions`, and `RunWaitResult` from the root and
  `contracts`: bounded sequential retrieval of an existing run with a local
  deadline, poll budget, and caller cancellation. Stopped waits retain the last
  observed run; backend work and in-flight HTTP requests are not cancelled.

- Opt-in `requireCompletedRun`, `requireRunText`, `requireCompletedStream`, and
  `requireStreamText` helpers from the root and `core/runtime`. They enforce
  observed completion and required text with typed run errors, retain original
  error causes, preserve explicit empty output, and leave provider behavior
  unchanged. Development examples demonstrate answer services and streaming.

- Run outcome error vocabulary: `ApiClientErrorType.Run` and
  `ApiClientErrorCode.RunFailed`, `RunCancelled`, `RunIncomplete`, and
  `RunOutputMissing`. These additive codes distinguish execution failures,
  cancellation, unobserved completion, and absent required output without
  changing provider return values.

### Removed

- **Breaking in 0.19.0:** remove the discontinued Gemini provider,
  its runtime/files subpath exports, and its capability declarations. Gemini
  configuration is not redirected to AGY; migrate explicitly with AGY service
  configuration or another supported provider. Historical published declarations
  remain in versioned references.

### Fixed

- Generate new-release contract evidence from the inspected npm declarations
  without requiring a pre-existing source manifest. Preserve strict validation
  for unrelated missing evidence files and release identity mismatches.

- Release dry-run reports reject detached manifests that differ from archive
  provenance. Archive inspection and hashing use the same captured bytes.

- Host ingestion checks accept the canonical `docs/api-client/v{VERSION}`
  release archive layout, preserve root and single-folder layouts, reject
  ambiguous documentation roots, and clean up failed extraction attempts.
  Documentation releases require this check before asset upload and dispatch.

- Preserve caller-supplied `HttpApiError` cancellation reasons through JSON and
  gateway Fetch helpers instead of converting them into `GatewayHttpError`.

- Classify JSON HTTP failures by parse-error identity instead of diagnostic
  message text. Paths containing `returned invalid JSON` no longer bypass
  `GatewayHttpError` status and backend-code handling.

- Accept mixed-case JSON content types in gateway JSON and form-data response
  parsing instead of rejecting valid JSON responses as protocol mismatches.

- Configure half-duplex for `ReadableStream` HTTP request bodies so native Node
  Fetch can send streamed uploads through core and gateway clients.
- Forward Fetch integrity, keepalive, mode, priority, referrer, and referrer-policy
  controls through core and gateway HTTP requests instead of silently discarding
  them. Add optional matching fields to `HttpApiRequestInit`.

- Preserve existing query strings and URL fragments in `withQuery` instead of
  adding a second `?` or placing request parameters after the fragment.
- Preserve Fetch's `redirect` policy through core and gateway HTTP requests,
  so explicit `manual` and `error` policies prevent following redirects.

- Preserve `HEAD` and `OPTIONS` when converting Fetch requests instead of
  silently sending `GET`. Extend `HttpApiHttpMethod` with both methods.
- Release unread successful response bodies in Claude Managed Agents environment,
  session, resource, memory-store, memory, vault, and credential deletion helpers.
  Preserve bodyless acknowledgements and successful results if disposal rejects.

- Release unread successful response bodies in gateway status acknowledgements
  and Hermes approval resolution, including its gateway alias. Body cleanup
  preserves successful acknowledgements and caller-owned raw streams.

- Keep library JSON response body reads inside the HTTP request lifetime so
  caller cancellation and deadlines remain active during consumption.

- Keep gateway JSON, blob, and form-data response body reads inside the HTTP
  request lifetime so caller cancellation and deadlines remain active. Raw
  gateway responses retain caller-owned stream lifetimes.

- Preserve Fetch `RequestInit.headers` when converting with `toHttpRequestInit`,
  including records, tuple lists, and `Headers` instances. An explicit second
  argument retains its existing replacement behavior.

- Omit engine-generated response excerpts from HTTP invalid-JSON error messages
  so truncated credentials cannot bypass the redacted body preview. Preserve
  response status and the original body on `HttpApiError`.

- Reuse dependency parsing and resolution within ownership guardrail scans to
  reduce scan timeouts. Each scan uses fresh caches; boundary assertions and
  timeout limits are unchanged.

- Merge HTTP header names case-insensitively. Request overrides replace client
  defaults, configured credentials retain precedence, and explicit idempotency
  keys and content types no longer become comma-joined duplicates.

- Forward caller headers to the run-start request in `streamHermesChatRun`
  and its `streamGatewayChatRun` alias, keeping routing and tenant headers
  consistent with the subsequent event stream.

- Keep Hermes chat run-start deadlines and caller cancellation active during
  response parsing. Remove chat stream abort listeners and dispose subscriptions
  when the stream completes, fails, or its consumer throws.

- Publish a fresh tarball from the verified release checkout rather than the
  pinned documentation reference artifact. Keep stable docs verification and
  npm publication inputs separate.

- Keep HTTP timeouts and caller cancellation active through JSON, blob, file,
  and batch-result body reads. Raw responses retain caller-owned stream lifetimes.
- Detach Claude, Codex, and AGY stream abort listeners on completion and failure.
- Preserve explicitly empty Codex text in run statuses, batch results, and
  completed stream snapshots; missing text remains distinct from an empty answer.

- Pin patched development dependencies for Dependabot alerts #40–#42:
  `source-map-js` 1.2.2, `katex` 0.18.2, and `smol-toml` 1.9.0.

- Include the versioned offline documentation tree in the npm package.

- Codex run statuses, successful batch responses, and completed stream events
  now normalize native message `output_text` content when the response has no
  string `output_text` field. Text is concatenated in wire order without added
  separators; explicit text (including an empty string), failure states, and
  non-text items retain their existing handling.

### Changed

- Qualify consumer guidance by available exports rather than assuming development
  APIs remain unreleased in future documentation assets.

- Pin the published documentation baseline independently of the working package
  version. Release preparation retains verified historical docs; release assets
  are generated from the exact published npm artifact.

- Add a complete React consumer request workflow with validated handler
  responses, pending and failed run IDs, local cancellation, and stale-response
  protection. Seven mounted UI tests exercise the installed package and
  documented server handler against stable and development artifacts.

- Make the provider-file guide demonstrate reusable clients, persisted upload
  IDs, and explicit cleanup with validated deletion receipts. Add seven
  runnable file lifecycle tests against the pinned stable package and
  development pack, with typed input and protocol errors in the helpers.

- Make the documented text-stream helper reject completed streams without
  observed text using `run_output_missing`, while preserving supplied empty
  snapshots. Add runnable streaming tests against the pinned stable package
  and development pack for snapshots, deltas, partial failures, and gaps.

- Make the documented batch collector distinguish pending work from terminal
  batches without results, retain batch context, and reject ambiguous result
  IDs with a typed error. Add runnable Claude/Codex collection fixtures checked
  against the pinned stable package and development pack.

- Add runnable consumer contract tests for the server handler, checked against
  the exact published package and the development pack. The testing guide
  covers answer/progress states, input validation, safe failures, and client
  cleanup through the public provider and facade entry points.

- Add an executable authorized background-run workflow with separate read and
  cancellation permissions, per-poll authorization, retained wait outcomes,
  and packed-consumer checks for denied access and explicit cancellation.

- Answer and streaming examples use typed errors with retained run identity;
  error guidance shows guards, safe caller messages, and protected diagnostics.

- Replace CLI-style documentation demos with reusable answer services, server
  handlers, streaming callbacks, background-run retrieval, and batch collection.
  Provider setup now returns usable clients with explicit application ownership.

- Documentation checks now validate runtime-provider HTTP verbs and full route
  shapes, including wrapped HTTP lines. Gemini route labels show collection
  segments explicitly, and Codex batch routes include the input-file upload.

- Reorganized consumer documentation around provider setup, execution workflows,
  failure handling, and upgrades; retained exhaustive declarations behind a
  reference index.
- Replaced stale provider links and conflicting release guidance, and added
  executable quickstart and workflow examples with documentation link checks.

## [0.18.0] - 2026-10-02

### Removed

- Removed the deprecated team-registry forwarding exports from
  `./providers/hermes` (`createHermesTeamRegistry`, `TEAM_REGISTRY_CONFIG`,
  `TeamRegistryConfig`) and `./providers/openclaw`
  (`createOpenClawTeamRegistry`, `TEAM_REGISTRY_CONFIG`, `TeamRegistryConfig`).
  Import them from `./extensions/cavi`; see MIGRATION.md.

### Added

- Added `isApiClientError`, one guard for every error class the package
  throws. It is exported from the root and `./core/errors`.

### Changed

- The npm package ships only the brand image the README uses; the other
  logo and social-preview files are no longer packed.
- Every exported error class now extends `ApiClientError` and carries `type`
  and `code`: `HttpApiError`, `GatewayHttpError`, `GatewayRpcError`,
  `GatewayJobTimeoutError`, `GatewayJobAbortError`, `PortalConfigPatchError`,
  `GatewayAgentConfigApiError`, `CapabilityUnavailable`,
  `CapabilityCallRejected`, `OpenClawWireError`, and
  `WebhookVerificationError`. Existing guards (`isHttpApiError`,
  `isGatewayHttpError`) and classification behavior are unchanged.
- `GatewayHttpError.code` is now always a string. When the gateway sends no
  code, it is `gateway_error` (previously `null`).
- `GatewayJobAbortError` now satisfies `isAbortError`.
- Team manifest validation and resolution failures throw `ApiClientError` with
  type `configuration` and code `invalid_config` instead of a plain `Error`.
  Messages are unchanged.
- No source module throws or rejects with a plain `Error` any more. Messages
  are unchanged; each now carries a type and code:
  - caller input: `validation` / `validation_failed`
  - client, provider, or registry configuration: `configuration` /
    `invalid_config`
  - responses or frames that break the wire contract: `protocol_mismatch`,
    or `invalid_json` for unparseable bodies
  - no live gateway connection: `transport` / `socket_unavailable` or
    `socket_closed`
  - aborted waits and polls: `abort` / `aborted`, with name `AbortError`,
    so they now satisfy `isAbortError`
- `CapabilityClient` calls that fail caller-input validation inside the
  package (for example an unsupported media kind) now resolve to a
  `request-invalid` gap instead of rejecting.

## [0.17.0] - 2026-09-10

### Added

- Added the opt-in `@cavi-ai/api-client/providers/opencode` provider subpath.
  OpenCode targets server `1.18.27` through the verified `legacy-http-sse`
  contract and supports runs plus streaming; it is not added to the default
  provider registry. AGY remains the active successor direction and Gemini
  remains legacy compatibility.

### Changed

- Runtime HTTP clients now accept provider-neutral `defaultTimeoutMs`, `cache`,
  `credentials`, and `onTrace` settings through `createApiClient`; provider
  credentials, required headers, retries, and control-plane connections remain
  separately owned.

- Provider documentation identifies AGY as the active successor direction for
  new compatible orchestration integrations and Gemini as a retained legacy
  compatibility surface.

- Documentation source pages, contracts, and navigation now resolve
  `{{documentedVersion}}` from `package.json` during generation and reject
  hard-coded semantic versions, preventing release-documentation drift.

- `release:resolve-npm` verifies the npm SLSA provenance attestation instead of `gitHead`
- Provenance check binds the published tarball digest to the release repository, tag, commit, and publish workflow
- `release:resolve-npm` requires `--repository <owner/name>`

### Fixed

- Release-candidate tarball checks now create their inspection artifacts when
  invoked from the `pnpm publish --dry-run` lifecycle.
- OpenCode now issues one best-effort session abort when synchronous or
  streaming startup fails after session creation, preventing orphaned runs
  while preserving the original failure. Premature stream EOF reports a
  terminal transport error instead of lifecycle completion.
- SSE abort-signal composition now releases listeners from both source signals
  after abort or subscription settlement.
- AGY stream failures now emit `run.failed`, malformed frames are reported as
  non-terminal errors while later frames continue, premature EOF reports a
  terminal error, and caller abort no longer synthesizes completion.
- Pinned credentialed HTTP, SSE, and Gemini resumable-upload requests to their
  configured origin and rejected redirects; Gemini uploads now honor
  cancellation and per-stage timeouts, and failed uploads no longer retain raw
  response bodies in thrown errors.
- Bounded incomplete SSE events, generic WebSocket frames, gateway RPC frames,
  and CAVI discourse normalization work; overflow streams terminate without
  retry, and gateway RPC traces recursively redact secret-bearing parameters,
  results, and errors.
- Encoded Gemini batch and file identifiers, rejected prototype-polluting
  dotted config paths, and redacted bounded previews of non-JSON library errors.

## [0.16.0] - 2026-08-02

### Added

- **First-Class Google Antigravity (AGY) Integration**: Introduced the `agy` provider to support orchestration against Antigravity (`agy`) APIs. Supports `runs` and `streaming` capabilities. Exposed via `./providers/agy`.
- Antigravity (AGY) operations page and navigation entry; capability matrix includes AGY.
- Host ingest checker (`docs:host-ingest-check`) and first-class docs host consumer contract.

### Changed

- Rewrote `API.md` as an enterprise API index (audience paths, entry points, surface map including AGY, contract ownership, ingest channels).
- Fixed stale exports guide link to the `v0.16.0` type reference (was `v0.11.0`).
- Corrected synchronous-provider docs: Claude Messages, Gemini, and AGY `getRun`/`cancelRun` use `SynchronousRunStore` (not `EndpointNotFound` / “unimplemented”).
- Registered `src/providers/agy/paths.ts` in the operation-endpoint ownership check.
- README: `GatewayApiClient` / `CapabilityClient` naming (was `GatewayClient`).
- First-class docs host contract: GitHub release docs artifact is canonical ingest; npm tree is a convenience mirror (`CONSUMER.md`, `API.md`, README).
- Navigation IA: Operations vs Type reference (no empty API reference section); Postman guide in product docs.
- Regenerated Postman collection/environment: agnostic placeholders, variable descriptions, example bodies, setup docs; removed private fleet sample (`martina`).
- Split release orchestration into `scripts/release/`; `scripts/docs/` is docs build/check only.
- npm scripts `release:artifact`, `release:resolve-npm`, `release:envelope`, and `release:dry-run-report` replace `docs:release-*` (hard cut).
- Documentation identity derives from `package.json` `version`; commit/digest/`sourceDateEpoch` come from the versioned source manifest.
- Runtime-control release evidence stays local under `.artifacts/runtime-control/` (gitignored); removed from the docs tree and the repo.
- npm `files` allowlist for docs (no broad `docs` entry); pack ships `docs/api-client/v*` plus brand/assets/team-manifest templates.
- Committed docs artifact is `docs/api-client/v0.16.0`.
- `docs:stable` packs the workspace when the registry does not yet have `package.json` version (versioned `docs/api-client/v*` trees are stashed for that pack so regenerating docs does not churn the digest); gzip OS byte is canonicalized to Unix so macOS/Linux digests match; publish uploads that exact verified tarball.

## [0.15.0] - 2026-07-24

### Added

- `teams` resolves from the provider manifest: `manifestTeamToTeam` and `teamDirectoryFromManifest` (`./core/teams`, also root-exported); the facade builds a `TeamDirectory` from the resolved manifest when no explicit teams backend is wired.
- `classifyCapabilityFailure` maps statusless `BackendUnavailable` errors to a `backend-unavailable` gap by code.

### Fixed

- A manifest the team directory cannot index (ambiguous lookup keys) degrades `teams.*` to a `backend-unavailable` gap instead of throwing.

## [0.14.0] - 2026-07-24

### Added

- OpenClaw `agentConfig.listProfiles` over the `agents.list` RPC (was a gated stub). `normalizeOpenClawAgentProfiles` maps `{ defaultId, agents:[{ id, name, workspace, agentRuntime }] }` to `AgentProfileSummary[]`.
- `createApiClient` handshake options for non-browser clients: `clientOrigin` (WS `Origin`; auto-derived from base origin for non-cli modes), `clientMode` (`"cli"` preserves operator scopes over shared-secret auth), `requestedScopes`. Backed by `GatewayRpcClientOptions.origin`.
- `streamRun` returns `CapabilityResult<RunStreamOutcome>` (`{ runId, outcome }`); a caller abort resolves `ok:false` with a `request-aborted` gap and a best-effort `cancelRun`.

### Fixed

- OpenClaw `streamRun` delivered no events (stream hung): the bridge decoded control-plane `operation.*` frames, but runs emit native `chat`/`agent` frames keyed by `runId`. Added `createOpenClawRunNativeEventStream` (one shared listener fans out by `runId`).
- Abort landing before the first event orphaned the run: gateway bridges report the run id via `onRunId` on `startRun` (forwarded through the dispose tracker), so the best-effort `cancelRun` fires.
- `GatewayRpcError` now classifies by gRPC code (`UNAVAILABLE`→backend-unavailable, `INVALID_REQUEST`→request-invalid, `NOT_FOUND`→endpoint-not-found; `UNAUTHENTICATED`/`PERMISSION_DENIED` rethrow), so a control-plane RPC failure degrades to a gap instead of throwing out of a read.
- OpenClaw wire parsers are forward-compatible: unknown benign fields are tolerated; unsafe content (non-plain objects, non-finite numbers, cycles) and leaked secrets (a sensitive-named key with a STRING value) are still rejected. A sensitive-named field holding structured metadata (`apiKey: { source, envVar }`) is tolerated. Fixes `authStatus.listAuthStatus` and `sessions.list` failures.

## [0.13.0] - 2026-07-23

### Added

- Unified capability contract (foundation of the single-client redesign):
  - `CAPABILITY_TAXONOMY` in `./core/runtime` — one provider-agnostic
    capability list (the union of the legacy runtime surfaces and
    control-plane modules, de-duplicated), with `CapabilityKey`,
    `CapabilityMap`, and `CapabilitySupport` types.
  - `PROVIDER_CAPABILITIES` — the single static declaration site per provider
    (conservative fallback), with an equivalence test against the legacy
    capability matrix.
  - Runtime capability sourcing in `./contracts`:
    `ResolvedProviderCapabilities`, `ProviderCapabilityResolver`, and
    `mergeCapabilitySupport` (runtime authoritative, static fallback).
  - Provider transforms + resolvers: `transformHermesCapabilities` /
    `createHermesCapabilityResolver` (live API-server capabilities envelope →
    unified supports + `TeamManifest` with members/actions built from
    provider-published paths) and `transformOpenClawHello` /
    `createOpenClawCapabilityResolver` (hello-ok handshake → unified supports;
    manifest actions from the provider REST manifest + canonical media/wiki
    tables). `GatewayRpcClient` now retains the raw handshake payload and
    exposes `getHelloFrame()`.
  - The single client surface: `createCapabilityClient` in `./contracts` and
    the `createApiClient(provider, options)` front door — every capability
    accessor exists on every provider (sessions, tasks, events, models, usage,
    authStatus, workspace, kanban, teams, media, wiki, agentConfig plus the
    universal execution surface); unsupported calls resolve a
    `CapabilityResult` with a notated gap (`ok: false`) rather than throwing;
    gateway providers auto-wire their resolver and backends from
    `baseUrl`/`webSocketUrl`. Additive — no existing export changed.

- Extended `./testing` `inspectRuntimeProviderConformance` with streaming-path
  duality (`streamRun` or gateway `createSseRunEventProvider`), required
  `runLifecycleSemantics` (`omit` | `server` | `sync-store` | `unsupported-throw`)
  when getRun/cancelRun are present, and a sync-store foreign-`getRun` probe.

- Added a canonical, provider-agnostic `./core/teams` capability: `Team` /
  `TeamMember` value types and a pure `TeamDirectory` resolver (resolve teams and
  members by id/slug/code/alias), plus `createTeamDirectoryFromManifest` in
  `./contracts` and a `./testing` conformance kit (`validateTeam`,
  `inspectTeamDirectoryConformance`). The CAVI team registry now sources its
  identifier normalizer from this canonical core. Additive; no runtime behavior
  change to existing consumers.

- Added `CapabilityResult`, `classifyCapabilityFailure`, `CapabilityCallRejected`,
  `CapabilityGated`/`CapabilityGatedMethod`, `StreamRunBody`, and
  `RunStreamOutcome` as root exports — the typed vocabulary of the
  `CapabilityClient` facade's non-throwing contract. `StreamRunBody` is
  `RuntimeRunStartBody` plus the optional gateway session-selection fields
  (`sessionKey`/`session_key`/`session_id`), so
  `client.streamRun({ input, sessionKey })` typechecks at the call site.
- Added gateway `streamRun` bridging so the facade's execution surface streams
  on every provider: Hermes streams over SSE run events (the run body's
  `sessionKey` — a `StreamRunBody` field — selects the session; without one the
  call resolves `ok: false` with a `request-invalid` gap and starts no run), and
  OpenClaw streams over control-plane WebSocket event frames. The gateway bridge
  is wired internally by `createApiClient`; consumers assembling their own facade
  supply it through the `streamRunBridge` option on
  `CreateCapabilityClientOptions`. The reusable control-plane → run-stream
  adapter `createRunEventStreamFromControlPlane` (and the underlying
  `createControlPlaneRunStreamTranslator`) is exported from the `./core/runtime`
  subpath. `streamRun` resolves a `CapabilityResult<RunStreamOutcome>` with
  unified per-provider semantics: `ok` reflects the streaming CALL and the
  payload carries the run's own terminal state as data (`runId` plus
  `outcome: "completed" | "failed" | "cancelled" | null`), so a run that fails
  as a `run.failed` EVENT still resolves `ok: true`. A stream torn down by a
  transport error (even one swallowed into `onError` with no terminal) resolves
  `ok: false` with a classified gap; a caller-initiated abort (via
  `options.signal`) or a provider-internal AbortError resolves `ok: false` with
  a `request-aborted` gap and, when a `runId` is known and the runtime exposes
  `cancelRun`, issues a best-effort `cancelRun(runId)` so no gateway run is
  orphaned (the gap note records whether a cancel was requested).
- `ContractGapReason` gains `capability-unsupported` (an undeclared or unwired
  capability), `request-invalid` (a caller mistake the transport can name before
  any request is made), and `request-aborted` (a caller-initiated or
  provider-internal abort of a streaming call).
- Added `inspectCapabilityClientConformance` under the `./testing` subpath —
  probes every `CapabilityClient` surface (execution, control-plane, kanban,
  teams, media, wiki, agentConfig, events) and reports which calls fail to
  resolve.

### Removed

- **Breaking** (`./providers/hermes`): the four pure-config mirror classes —
  `HermesApiClient`, `HermesMediaApiClient`, `HermesWikiApiClient`,
  `HermesWebSocketClient` (and the `HermesCapabilities`/`HermesRunStatus`
  type aliases). They injected only a surface tag and/or endpoint table into
  the shared gateway bases; the provider module and `createApiClient` now pass
  that config to `GatewayApiClient` / `GatewayMediaApiClient` /
  `GatewayWikiApiClient` / `GatewayWebSocketClient` directly. Runtime behavior
  (including the `hermes-*` surface tags) is unchanged.

### Changed

- `RUNTIME_PROVIDER_CAPABILITY_MATRIX` (and the per-provider
  `*_RUNTIME_SUPPORT` consts) now derive from `PROVIDER_CAPABILITIES` — the
  single declaration site — via runtime-surface / control-plane-module
  projections. Two declared values were corrected: OpenClaw `media`/`wiki` are
  now `true` — RPC-backed platform capabilities (media via the core tts/talk
  gateway methods; wiki via the first-party memory-wiki plugin's `wiki.*`
  methods), with instance-level presence runtime-resolved from the hello-ok
  method advertisement — and Hermes gains `controlPlane.modules.workspace`
  (member workspace routes served via the CAVI control plugin, verified live).
  The live-diagnose prober now classifies 2xx `text/html` responses as
  `spa-fallback` instead of `live` (the control-UI catch-all had made any GET
  look served).

- Documented `RuntimeClient` getRun/cancelRun as three real semantics (omit,
  server, sync-store) and named `GatewayApiClient` as the gateway implementer
  (React `GatewayClient*` remains WS-RPC context only). Aligned `CLAUDE.md` /
  `AGENTS.md` with SynchronousRunStore behavior for Claude Messages and Gemini.

- Hermes and OpenClaw provider modules now expose `createClient` alongside the
  legacy `createApiClient` alias. Provider `team-registry-config` re-exports are
  marked `@deprecated` toward `@cavi-ai/api-client/extensions/cavi`.

- Replaced the provider-heavy README with a concise, wiki-first,
  provider-neutral entry point and moved exports, provider selection, Claude
  integrations, development checks, and consumer verification into focused
  linked documents.
- `CapabilityClient` (the unreleased single-client facade) is now fully
  non-throwing: every accessor across every gated surface (`sessions`,
  `tasks`, `events`, `models`, `usage`, `authStatus`, `workspace`, `kanban`,
  `teams`, `media`, `wiki`, `agentConfig`) and the universal execution surface
  (`startRun`/`getRun`/`cancelRun`/`streamRun`/batch) resolves a
  `CapabilityResult<T>` — `ok: false` carries a structured `ContractGap` for
  unsupported capabilities and degraded backends, instead of throwing
  `CapabilityUnavailable`. Auth (401/403) and unknown-classified errors still
  throw. `CapabilityClient` no longer extends `RuntimeClient`. The execution
  surface is always present on every provider, gateways included.
- `createApiClient("openclaw")` now runs on a single shared WebSocket. The
  wiring's socket is injected into the OpenClaw runtime client via its
  `rpcClient` option, so `startRun`/`getRun`/`cancelRun` and the resolver,
  control plane, kanban, media, and `streamRun` event stream all ride one
  connection instead of two. The `streamRun` event client and provider are
  memoized per client, so N concurrent streams share one native socket listener
  rather than constructing one event client per call. The wiring's `onDispose`
  is the SOLE owner of the shared socket's lifecycle (`dispose()` closes it
  exactly once): the injected runtime client never closes it (`GatewayApiClient`
  has no `dispose`), and the control-plane backend is now wired with
  `takeRpcOwnership: false` so it tears down only its own raw-gateway resources.
  This keeps facade `dispose()` ordering correct — the control plane is disposed
  first without touching the socket, then `onDispose` aborts in-flight
  `streamRun`s cleanly (a clean abort, not an F1 connection-error gap) and closes
  the one socket.

### Fixed

- OpenClaw reconnect-gap detection is seeded from the socket's live connection
  state at (re)attach. An event client subscribing to an already-open socket
  missed the initial `connection.open`, so its first reconnect was mistaken for
  the initial connect and skipped the `stream.gap` marker; it now correctly
  emits `stream.reconnected` (+ a conditional `stream.gap`) on the first
  post-attach reconnect.

### Fixed

- OpenClaw `getTask`/`cancelTask` now send the `taskId` RPC parameter (not
  `id`) that `tasks.get` / `tasks.cancel` require — consistent with the
  method-specific param naming already used elsewhere (`sessions.*` → `key`).
- OpenClaw model wire validation now allowlists the optional `api`,
  `available`, and `input` catalog fields the gateway forwards, keeping live
  model payloads forward-compatible instead of rejecting the whole list.

## [0.12.0] - 2026-07-15

### Added

- Added deterministic consumer snapshot tooling for release-candidate evidence.
  It captures dirty tracked and intended untracked sources without private or
  generated artifacts, emits a verified Git bundle plus path/mode/content
  metadata, encodes untracked provenance in the immutable commit, preserves
  original worktree status bytes, rejects capture races, and lets the consumer
  verifier consume and independently re-derive that durable evidence directly.
  Final evidence can pin the expected consumer origin/base, rejects private
  workstation paths and agent/debug artifacts, and verifies the captured RC
  dependency and lock without rewriting either file.

- Aligned Hermes runtime control with the live aiohttp API Server: `baseUrl`
  capability-probes `/v1/capabilities` and maps `/v1/models`,
  `/api/sessions/list`, and `/api/sessions/usage`. The separate TUI dashboard
  remains explicit, API-server-only clients do not claim `gateway.raw`, and an
  existing run may opt into `/v1/runs/{run_id}/events` SSE without creating a
  run. Unsupported auth, session mutations, cron-as-task, and workspace remain
  typed unavailable. OpenClaw's owned default identity now matches the accepted
  `openclaw-control-ui`; explicit consumer identity still wins.
  API Server authentication resolves independently from explicit dashboard
  credentials, and runtime disposal aborts all active API Server SSE streams
  while suppressing post-dispose delivery. Naturally completed and failed
  streams release their captured handlers immediately; later caller or runtime
  disposal is harmless.

- Added opt-in, provider-neutral `RuntimeControlClientOptions.gatewayReconnect`
  with retryable-only bounded backoff for owned OpenClaw gateway lifecycles.
  Concurrent connects share only their in-flight promise, later manual connects
  invoke the transport again, and disposal cancels pending retries. Hermes
  rejects the policy and post-close manual reconnect explicitly because its
  fixed dashboard channel cannot be reconstructed safely.
- Added provider-neutral `RuntimeControlClientOptions.gatewayConnection`,
  composed from the existing `GatewayRpcClientOptions`, so owned OpenClaw
  connections can receive mobile-safe identity, device signing, scopes,
  protocol, timeout, request-limit, and redacted RPC-trace settings. Injected
  transports retain precedence; Hermes rejects unsupported fields explicitly
  instead of silently downgrading security configuration.
- Added the optional provider-neutral `GATEWAY_RAW_EXTENSION` (`gateway.raw`)
  contract for arbitrary operation requests, unchanged raw event snapshots,
  normalized connection state, cancellation, and exact-once asynchronous
  disposal. The descriptor does not claim provider support and remains distinct
  from normalized runtime-control events and the CAVI-only `cavi.control`
  extension.
- Added shared `gateway.raw` conformance for OpenClaw and Hermes covering
  request and raw-event identity, listener isolation, ordered reconnect state,
  abort propagation, typed unsupported operations, and exact-once disposal.
  Published testing imports, compatibility evidence, and dependency guardrails
  keep the suite provider-neutral; REST-only Hermes remains unsupported.
- Added the CAVI extension's provider-neutral `resolvePluginApiPath` dispatcher
  for generic `/api/plugins/{plugin}/...` routes and the
  `LIBRARY_LEGACY_API_BASE_PATH` compatibility constant for consumers that
  normalize released `/library/api` inputs. Portal dispatch and existing
  library route behavior are unchanged.
- Added a provider-neutral runtime-control scenario catalog through the testing
  subpath. It records typed capability unavailability, keeps live mutation
  probes behind an explicit disposable mode and typed extension, cleans created
  resources in reverse order, redacts failure details, and always reports client
  disposal independently.
- Added a provider-neutral typed extension registry to `RuntimeControlClient`.
  Descriptors normalize IDs, registries reject blank or duplicate IDs and expose
  immutable sorted discovery with descriptor-identity lookup, and repeated
  `withRuntimeControlExtensions` calls compose without shadowing existing or core
  client properties while preserving module identity and delegating disposal
  exactly once.
- Added the typed `CAVI_CONTROL_EXTENSION` (`cavi.control`) descriptor. The CAVI
  registry enhancer now installs independently constructed complete CAVI control
  adapters for configured OpenClaw and Hermes providers while preserving their
  released core modules, immutable base registries, and canonical alias checks.
- Added the CAVI-only `withCaviRuntimeControlProviders` registry enhancer. It
  immutably installs the resolved Hermes runtime-control factory while
  preserving base modules, aliases, capabilities, resolution order, the root
  capability matrix, and provider-neutral package-factory options. Canonical
  Hermes identity now fails closed for missing, ambiguous, or alias-shadowed
  registries; generic module types and defensive-copy registries are preserved,
  and mutable extension setup is snapshotted without cloning opaque runtime
  resources.
- Documented branch-free `RuntimeControlClient` consumption and the exact
  Hermes/OpenClaw transport, REST fallback, event, authentication, lifecycle,
  task, workspace, cost, and upstream protocol-ownership boundaries. The
  Hermes session module requires both dashboard REST and a channel. An explicit
  dashboard token suppresses authentication resolution and wins over the generic
  token; otherwise a resolved authorization header wins, with the generic token
  supplying bearer authorization when resolved headers contain no authentication.
  Hermes session pagination preserves validated upstream totals, CAVI task
  snapshots fail closed on malformed nested schemas, and task/workspace metadata
  reports the adapter's actual WebSocket or HTTP transport without labeling
  local fallback data as wire traffic. Blank resolved authorization values use
  the generic bearer token, session cursors stop at the 200-row bound and do not
  repeat when REST fallback cannot advance, and partial operator-section
  fallbacks retain non-wire provenance. The
  immutable generated `v0.11.0` documentation remains historically accurate
  and intentionally excludes these unreleased APIs.
- Added an OpenAI-style operation reference to the documentation pipeline
  (rendered on cavi-ai.xyz): per-operation method signatures, request bodies,
  responses, runnable examples, and the HTTP endpoint each operation maps to,
  covering the universal runtime contract, every provider (Claude, Codex,
  Gemini, Hermes, OpenClaw), Claude Managed Agents, the gateway control-plane and
  WebSocket RPC surfaces, and the CAVI extension, plus a companion redundancy
  audit that records removal candidates. A new `docs:check` step
  (`scripts/docs/check-operation-endpoints.mjs`) fails the build when a
  documented HTTP path is not owned by a `paths.ts` file.

### Changed

- Extracted the core gateway session loaders behind an injectable,
  provider-neutral `GatewaySessionOperations` port. The default OpenClaw adapter
  preserves the released plural `sessions.*` RPC and REST fallback mappings,
  payloads, caches, and one-argument loader calls without adding a CAVI copy.
  Optional request options now propagate through every session operation;
  already-aborted signals prevent legacy transport dispatch, while in-flight
  cancellation remains unsupported by those released transports.
- Extended the additive gateway session operation seam with optional typed
  cancellation and provider-neutral raw creation/update/state fields. Canonical
  session methods now share abortable request option types; providers without
  proven cancellation semantics keep the optional operation absent.
- Directly renamed the unreleased canonical facade, factories, provider hook,
  and conformance kit to the `RuntimeControlClient` vocabulary. This is a
  pre-release rename, not a compatibility removal; the older released
  `RuntimeControlPlane` declaration API remains intact.
- Reduced `API.md` to an index that points at the pipeline operation reference;
  its former control-plane facade and OpenClaw adapter prose moved into the
  operation pages, and the `docs-integrity` contract now verifies them there.
  Renamed the Claude provider reference page to `claude-anthropic.md` to avoid a
  `CLAUDE.md` case collision on case-insensitive filesystems.

### Fixed

- OpenClaw canonical session summaries now preserve the upstream preferred
  title, using an explicit session label before the derived display name for
  both list and get operations.
- Aligned OpenClaw control-plane validation with current upstream
  `sessions.list` pagination/default metadata, `usage.cost` cost-detail and
  cache-status fields, and `agents.list` runtime/thinking metadata while
  retaining fail-closed nested validation, including current session label and
  display-name fields. Current OpenClaw session pagination now follows validated
  continuation metadata without truncating later pages.
  Already-aborted OpenClaw requests no longer dispatch a hidden RPC that rejects
  during disposal, Hermes API Server requests preserve caller abort identity
  without dispatching fetch, and late caller cancellation no longer masks an
  unrelated HTTP transport failure or a timeout that already won the combined
  abort race.
- Made Hermes runtime-control composition independent per configured surface:
  CAVI task/workspace adapters now install without dashboard REST, while absent
  dashboard modules remain exact unavailable facades. Construction now unwinds
  owned channels and RPC resources in reverse order, including readiness,
  synchronous subscription, and post-construction abort failures, without
  closing borrowed channels or replacing the primary error.
- Added the current `/cavi-control/api/cost/history` route as a fail-closed
  fallback for 404/405 responses from the released plugin cost-history route.
  The existing adapter, response handling, fallback behavior, and in-flight
  cache remain shared; authentication, server, schema, and abort failures do
  not try the alias.
- Strengthened the CAVI ownership guard to validate complete classification
  metadata and resolve static, dynamic, TypeScript import-equals, CommonJS, and
  relative barrel dependencies across core, contracts, providers, and extension
  implementations. Inventory owners and classification families now also match
  each compiler-resolved export declaration rather than trusting table text.
- Hardened the OpenClaw canonical adapter so factory-owned WebSockets resolve
  fresh bearer authentication case-insensitively before connecting, without
  duplicate semantic headers. Native event names and payloads are bounded and
  secret-safe before delivery; malformed wire responses become sanitized
  `TransportProtocolError` failures, workspace identity comes only from explicit
  workspace descriptors, and currency-less upstream cost totals stay canonically
  unavailable while their validated amount remains provider data.

- Expanded canonical control-plane conformance from object-presence checks to
  exact method and behavioral validation, guaranteed facade disposal, and real
  package-factory coverage through the provider-neutral injected transport
  seam. Empty module objects and unavailable errors with a mismatched provider
  or operation capability no longer pass conformance.
- Corrected API documentation that simultaneously advertised OpenClaw's adapter
  and described the package as shipping no built-in adapter.
- OpenClaw's internal control-plane factory now supplies a stable provider
  client identity when it creates the authenticated WebSocket connection.
- Made the package-root canonical control-plane factory resolve shipped
  provider modules through a provider-layer registry while preserving explicit
  registry overrides and the provider-neutral core dependency boundary.

### Added

- Added the CAVI-extension Hermes `RuntimeControlClient` composer. It exposes
  the complete seven-module facade, installs only configured dashboard/CAVI
  modules, preserves typed unavailable fallbacks, applies explicit dashboard
  auth precedence, and disposes owned transports idempotently without closing
  borrowed injected channels.
- Added the CAVI-owned Hermes dashboard standard JSON-RPC driver with bounded,
  abortable requests, validated event notifications, secret-safe remote errors,
  explicit injected-channel ownership, remote-close synchronization, and a safe
  protocol-error observer. Matching malformed responses now reject their shared
  JSON-RPC request instead of occupying capacity indefinitely. The driver
  intentionally does not implement OpenClaw gateway framing, handshake, or
  unobservable reconnect replay claims.
- Documented every public CAVI extension export in a compiler-checked ownership
  inventory and enforced the core-to-extension dependency direction, the exact
  four released provider forwarding exceptions, and generic transport/snapshot
  implementation ownership without changing any public export.
- Published the provider-neutral `createRuntimeControlClient` facade and root
  `CapabilityUnavailable` error for the exact `authStatus`, `sessions`,
  `models`, `usage`, `tasks`, `workspace`, and `events` contract. Documented the
  verified OpenClaw method subset, typed unavailable native cursor resume,
  `stream.reconnected` plus `stream.gap` behavior without replay, and
  client-owned versus caller-owned disposal without changing existing root
  exports, provider subpaths, or execution-plane behavior.

- Registered OpenClaw's canonical seven-module control-plane factory and marked
  only fixture-verified agent, model/auth, usage, session, and task RPC shapes.
  Other providers keep the same facade shape with typed unavailable errors.
- Added OpenClaw capability-matrix detail and documented native reconnect,
  typed unavailable cursor resume, and explicit stream-gap semantics without
  changing existing rows, aliases, routes, or subpath exports.

- Added provider-specific lifecycle helpers to `OpenClawWebSocketClient` for a
  narrow control-plane RPC seam: event subscription, abortable caller waits,
  and idempotent disposal without changing the authenticated gateway wire
  handshake. The internal OpenClaw control-plane factory owns clients it
  creates and leaves injected RPC seams caller-owned by default.
- Provider-neutral `createRuntimeControlClient(provider, options)` construction,
  with alias-aware registry lookup, optional provider canonical factories, and
  a complete typed unavailable facade when a registered adapter is absent.
  Factory options cover URLs, token/auth resolution, cancellation, tracing, and
  injected transport without adding a built-in provider adapter.
- Required `RuntimeControlClient` facade with authentication status,
  sessions, models, usage, tasks, workspace, and events modules, plus idempotent
  disposal and `CapabilityUnavailable`-based unavailable-provider scaffolding.
  The existing optional `RuntimeControlPlane` contract remains supported.
- A versioned documentation consumer contract for the immutable `0.11.0`
  artifact, including its copy path, public base path, stable alias, navigation
  entry point, source-package and generated-content integrity checks, complete
  contract and release navigation, and the explicit repository/CI handoff for
  documentation generated after the already-published npm release.
- Universal shared transport infrastructure at
  `@cavi-ai/api-client/core/transport`, with `createHttpTransport`,
  `createSseTransport`, `createWebSocketTransport`, and
  `createJsonRpcTransport`; curated root transport contracts and guards; and
  compile-checked browser and Node examples. Retries and reconnects are bounded
  and opt-in, mutations require explicit idempotency for replay, SSE resumes by
  cursor with bounded dedupe, and errors/lifecycle events remain secret-safe.
- Node-only stdio and Unix-domain socket byte-channel drivers under
  `@cavi-ai/api-client/core/transport/node`, with bounded opt-in reconnects,
  backpressure handling, no write replay, and exact-once owned-resource cleanup.
- Provider-neutral runtime error codes and optional typed runtime metadata on
  `ApiClientError`, with a root-exported metadata getter and unchanged error
  serialization.
- Provider-neutral runtime control-plane metadata and pagination contracts,
  plus typed HTTP, SSE, WebSocket, JSON-RPC, stdio, and Unix-socket transport
  capabilities with stable-transport detection.
- Focused provider-neutral control-plane contracts for sessions, model catalogs,
  authentication status, usage and cost, tasks, and workspaces.
- Normalized runtime control-plane event contracts, continuity inspection, event
  subscriptions, and the aggregate `RuntimeControlPlane` provider surface.
- Optional provider control-plane declarations and factories, plus a frozen
  capability matrix for all six shipped provider entries. The matrix records
  existing runtime and transport facts without advertising control-plane
  modules before adapters exist.
- Runner-neutral control-plane conformance inspection through the testing
  subpath, with curated root and core runtime contract exports that preserve the
  supported root capability-matrix surface without leaking provider adapters.
- Compile-checked control-plane provider guidance documenting the additive
  execution/control-plane split, stable-first declarations, secret-safe auth
  status, and the truthful adapter-free initial capability matrix.
- `@cavi-ai/api-client/core/kanban` — the first unified capability interface: a
  provider-agnostic `KanbanClient` with canonical card types that preserve the
  backend's native status alongside a canonical status category. Ships an
  OpenClaw Workboard adapter and a `@cavi-ai/api-client/testing` kanban
  conformance kit (`inspectKanbanConformance`) that any `supports.kanban`
  provider must pass.

### Fixed

- Transport authentication failures no longer retain resolver errors that may
  contain credentials; WebSocket disconnect handling is exact-once per socket
  generation; and Unix-socket reconnect timing uses injectable dependencies.
- Runtime error metadata now validates its required and optional fields before
  narrowing unknown values, while preserving the stable serialized error shape.
- Control-plane conformance now rejects both missing declared transports and
  undeclared exposed transports, and the provider matrix no longer represents
  OpenClaw's WebSocket RPC encoding as a separate transport or marks Hermes
  WebSocket support stable without sufficient implementation evidence.

## [0.11.0] - 2026-07-11

### Added

- Added the runtime-owned provider kernel with `createRuntimeClient`,
  `createRuntimeProviderRegistry`, provider-neutral transport options, and the
  `@cavi-ai/api-client/core/runtime/providers` entry.
- Added narrow provider entries for Claude Messages/Managed Agents, Codex
  runtime/files, Gemini runtime/files, Hermes runtime, and OpenClaw runtime.
- Added `@cavi-ai/api-client/testing` with runner-neutral provider conformance
  reports, plus compile-checked Node, browser, React, registry, custom-provider,
  capability, and narrow-import examples.
- Added `dryRun: true` to `startRun`/`streamRun`: the call short-circuits with
  zero network/RPC calls and returns a `dry_run` status/stream event across
  every provider, backed by `buildDryRunStatus`/`buildDryRunStreamEvent` and the
  new `dry_run` run state.
- Added the `isEndpointNotFoundError` type guard (exported and documented).

### Changed

- Moved CAVI team-registry compatibility ownership under
  `extensions/cavi/providers`; legacy Hermes/OpenClaw exports remain deprecated
  forwarding aliases.
- Verification now starts from a clean `dist` before testing and packing.

### Fixed

- Claude and Codex provider modules now advertise the batch capability already
  implemented by their clients. Built-in runtime modules and clients share one
  frozen capability map to prevent metadata drift.
- Usage is normalized into `tokens` on `RUN_COMPLETED` for both the live stream
  and the poll fallback.
- OpenClaw now throws typed errors — `EndpointNotFound` from the SSE subscribe
  stub, and `ApiClientError` for a missing runId or unsupported
  `resolveRunApproval` — and reports `wiki: false`/`media: false` (core RPC gates
  both pre-plugin).
- The 401/403-never-degrades invariant now routes through `isAuthError()` in the
  degradation envelope and operator-control.
- Corrected migration and root-entry documentation that described the current
  `0.10.x` package as `2.x`.

## [0.10.1] - 2026-07-09

### Added

- **Gemini batch backend** — `GeminiApiClient` now implements the batch surface
  over Google's `batchGenerateContent` API (inline requests under ~18MB,
  otherwise JSONL upload via the Gemini Files API). Results map to
  `RuntimeRunStatus` (incl. normalized `tokens`) by `customId`; all requests in
  a batch must share the same model.
- **`GeminiFilesClient`** (`@cavi-ai/api-client/providers/gemini`) — resumable
  file upload, download, retrieve, and delete for the Gemini Files API.

### Changed

- Documentation: README, CONTRIBUTING, and the architecture hero diagram now
  list Gemini alongside the other built-in runtime providers (Codex, Claude) in
  taglines, provider overviews, and contributor layer maps. README Gemini
  section now documents `streamRun`, optional `defaultModel`, synchronous
  `getRun`/`cancelRun` behavior, and batch support.

## [0.10.0] - 2026-07-09

### Added

- **Managed Agents — full `managed-agents-2026-04-01` coverage.**
  `ClaudeManagedAgentClient` gains:
  - **Scheduled deployments** — `createDeployment`, `pauseDeployment`,
    `unpauseDeployment`, `archiveDeployment`, `runDeployment`,
    `listDeploymentRuns`, `getDeploymentRun` over `/v1/deployments` and
    `/v1/deployment_runs`.
  - **Session resources** — `addResource`, `getResource`, `listResources`,
    `updateResource` (rotate a GitHub token on a live session), `deleteResource`.
  - **Lifecycle completeness** — `listAgents`, `listAgentVersions`,
    `archiveAgent`; `listEnvironments`, `updateEnvironment`, `deleteEnvironment`,
    `archiveEnvironment`; `listSessions`, `updateSession` (session-local
    tools/mcp/vault override), `deleteSession`.
  - **Agent version-pinning + overrides** on `createSession` (and
    `startRun`/`streamRun` via `metadata.agent_version` / `resources` /
    `vault_ids`): `agentVersion` emits `{type:"agent",id,version}`,
    `agentOverrides` emits `agent_with_overrides`.
  - Webhook `MANAGED_AGENT_WEBHOOK_EVENT_TYPES` now includes the `agent.*`,
    `deployment.*`, and `deployment_run.*` event types.
- **OpenAI/Codex batch backend** — `CodexApiClient` now implements the batch
  surface over the OpenAI Batch API (upload JSONL → create batch targeting
  `/v1/responses`, `completion_window "24h"` → download output/error files);
  results map to `RuntimeRunStatus` (incl. normalized `tokens`) by `customId`.
- **`CodexFilesClient`** (`@cavi-ai/api-client/providers/codex`) — a minimal OpenAI
  Files client (multipart upload, content download, retrieve, delete).

### Fixed

- Codex batch result downloads now fail with a typed `invalid_json` error when
  OpenAI output/error JSONL is malformed instead of silently skipping bad lines.
  The low-level `parseOpenAIBatchOutput` helper preserves its default skip
  behavior and exposes opt-in strict parsing.

### Security

- HTTP error previews, trace `path`/`url` output, invalid-JSON errors, and
  gateway error messages now redact secret-looking query params and body fields
  (`token=`, `api_key=`, `Bearer …`, etc.) via `REDACTION_PLACEHOLDER`, so
  credentials no longer leak into error strings, logs, or `onTrace` hooks.

## [0.9.0] - 2026-07-02

### Added

- **Batch surface** — an optional `RuntimeClient` batch API gated by a new
  `"batch"` capability: `submitBatch`, `getBatch`, `cancelBatch`, `getBatchResults`
  with `RuntimeBatchRequest`/`RuntimeBatchStatus`/`RuntimeBatchResult` types.
  Implemented for Claude over Anthropic Message Batches (`/v1/messages/batches`);
  results map to `RuntimeRunStatus` (incl. normalized `tokens`) by `customId`.
  OpenAI and Gemini batch backends are planned follow-ups.

## [0.8.0] - 2026-06-30

### Added

- Google **Gemini** provider (runtime-only) at the `./providers/gemini` subpath:
  `GeminiApiClient` + `createGeminiProviderModule` over the Gemini Developer API
  (`:generateContent` / `:streamGenerateContent`), with normalized `tokens`
  usage and canonical run-stream events. Requires an explicit model (no default
  ships) and authenticates with `x-goog-api-key`.

## [0.7.0] - 2026-06-26

### Added

- Normalized token usage. `RuntimeUsage` plus `RuntimeRunStatus.tokens` give a
  provider-agnostic view of token counts (`inputTokens`, `outputTokens`,
  `totalTokens`, `cacheReadTokens`, `cacheWriteTokens`, lossless `raw`), populated
  by Claude, Codex, and gateway run statuses. The streamed `run.completed` event
  carries the same usage via a new optional `usage: RuntimeUsage`.
- `estimateUsageCost(usage, prices)` + `TokenPrices` — a pluggable cost estimate.
  The package ships no price table; callers supply per-million-token prices.
- `normalizeRuntimeUsage(raw, providerKind)` — normalizes a flat provider-native
  usage record into `RuntimeUsage`.
- Conformance kit now requires a provider to expose normalized `tokens` whenever
  it reports raw `usage`.

### Deprecated

- `RuntimeRunStatus.usage` (raw provider-native counts). Use `tokens`. The field is
  still populated; no removal is scheduled.

## [0.6.0] - 2026-06-15

### Added

- `assertSafeRelativePath(value)` (root + `./contracts`) — an opt-in validator
  for free-form relative paths (e.g. a raw `?path=` value bound for a
  workspace/wiki file endpoint). Rejects absolute paths, URL schemes,
  backslashes, and `.`/`..` segments including percent-encoded forms; returns the
  cleaned `a/b/c` form. `appendHttpQuery` only URL-encodes and does not sanitize,
  so untrusted path values should pass through this first. The manifest workspace
  whitelist (`resolveTeamWorkspacePath`) remains the primary guard.
- `typecheck:docs` gate (`tsconfig.docs.json`) — typechecks the shipped
  documentation examples (`docs/*.ts`) against the package source, in `verify`
  and CI. Doc examples are outside the build, so this prevents them drifting from
  the real exports.

### Fixed

- Documentation examples no longer reference names the package does not export.
  `docs/team-manifest.consumer.template.ts` used `TeamManifestMember` /
  `TeamManifestTeam` (the real exports are `ManifestMember` / `ManifestTeam`) and
  imported `TeamRegistryConfig` from the root (it ships on `./extensions/cavi`).
  `docs/cavi-team-manifest.example.ts` placed `portalId` as a top-level identity
  field (host hints belong in `identity.metadata`) and imported
  `TeamRegistryConfig` from the root. No runtime/API change — examples only.

### Documentation

- `docs/team-manifest.md` adds a "Workspace Files And Path Safety" section
  covering the whitelist boundary, the unsanitized raw `?path=` query, and the
  `assertSafeRelativePath` helper, and corrects the `configureTeamRegistryConfig`
  import to the `./extensions/cavi` subpath.

## [0.5.0] - 2026-06-06

### Added

- `@cavi-ai/api-client/providers/codex` — a runtime-only Codex provider backed
  by the OpenAI Responses API. `CodexApiClient` defaults to `gpt-5-codex`,
  starts background responses, supports polling via `getRun`, cancellation via
  `cancelRun`, and maps Responses SSE into canonical `RunStreamEvent`s.
- `createCodexProviderModule` for registering Codex with
  `createRuntimeProviderRegistry` under `codex-responses` with `codex` and
  `openai-codex` aliases.

### Changed

- Package metadata and README now describe Codex as an additive runtime-only
  provider. The root export remains curated; Codex is available only through
  its provider subpath.

## [0.4.1] - 2026-06-06

### Changed

- npm package metadata only — no code change. The `package.json` `description`
  and `keywords` now surface Claude Managed Agents (beta) (`managed-agents`,
  `claude-managed-agents`, `stateful-agents`, `mcp`, `agents`), since a
  published version's registry metadata can only be updated by publishing a new
  version.

## [0.4.0] - 2026-06-06

### Added

- **Claude Managed Agents (beta) support** under
  `@cavi-ai/api-client/providers/claude`. The Anthropic Managed Agents beta
  (`managed-agents-2026-04-01`) is a stateful, server-run agent surface
  (persisted/versioned agents → per-run sessions → containerized
  environments) with an SSE event stream. This release wires it to the
  package's universal `RuntimeClient` contract so the same code can target a
  managed Claude agent or any gateway provider. Wire shapes were verified
  against the live beta API on 2026-06-05/06.
- `ClaudeManagedAgentClient` — implements `RuntimeClient` and adds the full
  managed-agents control plane: sessions (`createSession`, `getSession`,
  `sendMessage`, `sendEvents`, `interruptSession`, `archiveSession`,
  `listEvents`, `openEventStream`), agents and environments
  (`createAgent`, `updateAgent`, `getAgent`, `createEnvironment`). Supports
  either an `apiKey` (`x-api-key`) or an OAuth `authToken` (Bearer), with
  configurable request and stream timeouts.
- Steering round-trips: `confirmTool` (`user.tool_confirmation`) and
  `respondCustomTool` (`user.custom_tool_result`), including the optional
  `session_thread_id` for multiagent fan-out.
- `driveManagedAgentSession` — a stream-first session driver with history
  dedupe and reconnect that is deadlock-safe across reconnects (tool answers
  are marked responded only after a successful send, so a dropped stream
  re-drives instead of stalling). Handlers cover messages, tool confirmations,
  custom tools, outcome evaluation, and thread events.
- Typed session events: `parseSessionEvent` / `parseSessionEventData` and a
  discriminated `ManagedAgentSessionEvent` union (message, tool_use,
  custom_tool_use, tool_result, status, error, outcome_start/progress/end,
  thread_created/status/message, other) with predicates
  (`sessionEventNeedsConfirmation`, `isCustomToolUseEvent`,
  `isTerminalSessionEvent`, `isOutcomeEndEvent`, `isThreadEvent`).
- Outcomes — `defineOutcome` for rubric-graded session loops, surfaced as
  `outcome_*` events.
- Multiagent threads — `listThreads`, `getThread`, `archiveThread`,
  `listThreadEvents`, `openThreadEventStream`.
- Memory stores — full CRUD over stores, memories, and memory versions
  (`createMemoryStore`/`getMemoryStore`/`listMemoryStores`/`deleteMemoryStore`/
  `archiveMemoryStore`, `createMemory`/`getMemory`/`listMemories`/
  `updateMemory`/`deleteMemory`, `listMemoryVersions`/`getMemoryVersion`/
  `redactMemoryVersion`). `updateMemory` is `POST` (verified against the live
  API — the beta does not accept `PATCH` here).
- Vaults & MCP credentials — `createVault`/`getVault`/`listVaults`/
  `updateVault`/`deleteVault`/`archiveVault` and credential CRUD
  (`createCredential`/`getCredential`/`listCredentials`/`updateCredential`/
  `deleteCredential`/`archiveCredential`) plus
  `validateMcpOauthCredential` for `static_bearer` and `mcp_oauth` MCP auth.
- Self-hosted environment monitoring — `getWorkQueueStats` and `stopWork`
  for `self_hosted` environments. This is queue observation and control only;
  the package does not ship a tool-executing worker (that boundary stays with
  the host).
- Webhook verification — `verifyManagedAgentWebhook` / `parseWebhookEvent`
  implementing the Standard Webhooks signing scheme the Anthropic SDK uses
  (`webhook-id`/`webhook-timestamp`/`webhook-signature` with `x-webhook-*`
  aliases, HMAC-SHA256 over `id.timestamp.body`, base64 `whsec_` key,
  5-minute tolerance) via Web Crypto — no new runtime dependency. Verified
  against the scheme with an independent `node:crypto` signer; live delivery
  is not part of this release.
- `buildManagedAgentTeamsPlan` / `provisionManagedAgentTeams` — map a
  `TeamManifest` to a Managed Agents coordinator + roster, reading
  per-member model/system/tools from `metadata.claude`.
- `createClaudeManagedAgentProviderModule` — a `claude-managed-agents`
  provider module.
- Docs-integrity test gate (`src/__tests__/docs-integrity.test.ts`): fails
  the build (and therefore `prepublishOnly`) if the published version has no
  matching `CHANGELOG.md` entry, if a released heading is undated, or if the
  README documents a subpath the package does not export.

### Notes

- No breaking changes. The stateless Claude Messages-API client
  (`ClaudeApiClient`) is unchanged; Managed Agents is an additive subtree
  re-exported from the same `@cavi-ai/api-client/providers/claude` entry.

## [0.3.0] - 2026-06-04

### Added

- OpenClaw Workboard mirror under `@cavi-ai/api-client/providers/openclaw`,
  including native Workboard statuses, priorities, Gateway RPC method names, and
  a small RPC helper over caller-supplied transport.
- Manifest coverage for native `workboard.*` Gateway RPC methods, with the
  vendored RPC fixture updated so manifest drift remains test-covered.
- CAVI Project Board compatibility adapter that projects native Workboard cards
  into legacy backlog/workspace snapshots and routes known backlog/call
  mutations through typed Workboard RPC when an RPC client is available.

### Changed

- Documented OpenClaw Workboard as a Gateway RPC surface rather than an HTTP
  route table.
- Clarified legacy kanban and CAVI Project Board REST entries as compatibility
  surfaces that follow upstream runtime/plugin behavior.

## [0.2.1] - 2026-06-01

This release reorganizes the package around a provider-agnostic `RuntimeClient`
contract, adds the first runtime-only provider (Claude / Anthropic), and curates
the public surface. No consumers depend on the `0.2.x` line yet, so the surface
changes are a pre-publish clean-up rather than a consumer-facing break.

### Added

- Provider-agnostic `RuntimeClient` contract — the universal tier (capabilities ·
  runs · streaming) that every provider implements, with `GatewayClient`
  re-expressed as an extension. New `RuntimeRunStartBody` / `RuntimeRunStatus`
  (no gateway fields), `RuntimeCapabilities`, and `RuntimeProviderModule`.
- Claude (Anthropic) runtime-only provider at
  `@cavi-ai/api-client/providers/claude` — synchronous runs and SSE streaming
  normalized into the canonical `RunStreamEvent`, built via
  `createClaudeProviderModule({ apiKey })`.
- Credential / auth seam — `bearerCredentials`, `apiKeyCredentials`, and
  `auth.resolveHeaders` on `BaseHttpApiClient`, so a provider declares its own
  scheme (bearer · cookie · `x-api-key`).
- Protocol-version guard — `checkProtocolVersion` / `assertProtocolVersion` and a
  typed `ProtocolMismatch` error.
- Manifest as an interface — `TeamManifestSource` (static + cached/refreshable)
  and `TeamRouteResolver`, so a host brings its own manifest and the package owns
  no manifest data.
- Generic provider registry — `createProviderRegistry` and
  `createRuntimeProviderRegistry`, so runtime-only providers register and resolve
  alongside gateway providers.
- Canonical run-stream contract in `core/runtime` (`RUN_STREAM_EVENT_NAMES`, the
  `RunStreamEvent` union, and the `RunEventStream*` interfaces); `RuntimeClient`
  gains an optional `streamRun`.
- A provider runtime conformance kit and a CI acceptance gate
  (`typecheck:gate`) that proves the Runtime contract holds the Claude shape.
- `withFallback` optional `onResolve` hook for live-vs-mock observability.
- `MIGRATION.md` mapping the public-surface relocations.
- Provider-agnostic manifest schema at
  `src/core/gateway/providers/manifest.types.ts`, plus the OpenClaw manifest at
  `src/providers/openclaw/manifest.ts` (mirroring the vendored gateway doc), its
  derived constants in `src/providers/openclaw/manifest.derive.ts`, and a
  conformance test that fails the build on drift.

### Changed

- `RuntimeClient.getRun` / `cancelRun` are now optional — synchronous/stateless
  providers omit them instead of throwing.
- Manifest child types renamed `TeamManifest{Team,Member,Identity,RouteConfig}` →
  `Manifest*`; `ManifestIdentity` drops `portalId` / `sector*` into a generic
  `metadata` bag (the consuming registry reads them from there).
- The root entry is slimmed to a curated stable API. Provider modules, the CAVI
  extension, and low-level core primitives are reachable only via their subpaths
  (`./providers/*`, `./extensions/cavi`, `./core/*`) — see `MIGRATION.md`.
- `X-Portal-Client-Id` is now opt-out (`includePortalClientIdHeader`); the Claude
  provider opts out so it doesn't send a gateway header to non-gateway backends.
- Unified capability dispatch: provider modules route the UI's single capability
  calls to each gateway's native surface. `OpenClawMediaApiClient` /
  `OpenClawWikiApiClient` / `OpenClawAgentConfigApiClient` throw a typed
  `EndpointNotFound` until a plugin manifest registers routes.

### Removed

- ~64 re-exports were dropped from the root entry and relocated to their
  subpaths. No symbols were lost — a reachability test guards that every one
  still resolves via `./providers/*`, `./extensions/cavi`, or `./core/*`.
- `OPENCLAW_MEDIA_API_ENDPOINTS`, `OPENCLAW_WIKI_API_ENDPOINTS`, and
  `OPENCLAW_AGENT_CONFIG_API_ENDPOINTS` aliases in `contracts/paths.ts` — those
  `/v1/media/*` and `/v1/wiki/*` REST paths do not exist on OpenClaw.

## [0.2.0] - 2026-05-28

First public release of `@cavi-ai/api-client` as a standalone, gateway-agnostic
client for agent runtimes.

### Added

- Gateway-agnostic HTTP (`BaseHttpApiClient`, `CaviControlApiClient`), WebSocket
  RPC (`GatewayRpcClient`), SSE run-event streams, and run/media/wiki clients.
- `GatewayApiClient` with a provider-module registry for built-in and
  host-supplied gateways (Hermes, OpenClaw, or your own).
- Typed error surface — `HttpApiError`, `GatewayHttpError`, `GatewayRpcError`,
  `ApiClientError` — with guards `isHttpApiError`, `isGatewayHttpError`,
  `isAuthError`, `isAbortError`, and `getErrorStatus`.
- Structured graceful degradation via `DataEnvelope`, `withFallback`, and
  `withMutationResult`.
- Owned path and surface contracts (`resolvePath`, `resolveCaviPath`) plus a
  runtime-supplied team manifest with normalization, lookup validation,
  workspace-path whitelisting, and route bindings.
- Optional React bindings at `@cavi-ai/api-client/frameworks/react`; UI-framework
  bindings live as siblings under `frameworks/**`.
- CAVI extension adapters for product-shaped dashboards and fallback providers.
- Strict package-boundary hardening tests, ESM-only build, and subpath exports.
- Public release docs, including contributing, security, architecture, code of
  conduct, issue templates, CI, and trusted npm publishing workflow.

[Unreleased]: https://github.com/cavi-ai/cavi-api-client/compare/v0.23.0...HEAD
[0.23.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/cavi-ai/cavi-api-client/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.19.0...v0.21.0
[0.20.0]: https://github.com/cavi-ai/cavi-api-client/commit/b37ae83acd4ebca935fafa0a954714fbe21c9f93
[0.19.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.11.0...v0.12.0
[0.5.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/cavi-ai/cavi-api-client/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/cavi-ai/cavi-api-client/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/cavi-ai/cavi-api-client/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/cavi-ai/cavi-api-client/releases/tag/v0.2.0
