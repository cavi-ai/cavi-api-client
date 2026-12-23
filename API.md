# API reference

Start with the [consumer documentation](https://cavi-ai.xyz/docs/api-client)
for provider setup and complete workflows. Prefer `createApiClient` for
application code; use the raw `RuntimeClient` contract when implementing an
adapter or managing its execution interface directly.

## Find the right reference

| Need | Editable source |
| --- | --- |
| Choose and configure a provider | [Provider setup](docs/api-client/source/pages/guides/providers.md) |
| Connect an application endpoint | [Server requests](docs/api-client/source/pages/guides/server.md) |
| Run, retrieve, and cancel work | [Requests](docs/api-client/source/pages/guides/requests.md) |
| Handle stream events and terminal states | [Streaming](docs/api-client/source/pages/guides/streaming.md) |
| Handle gaps and exceptions | [Error handling](docs/api-client/source/pages/guides/errors.md) |
| Integrate a service with HTTP | [HTTP integration](docs/api-client/source/pages/guides/http.md) |
| Select an import path | [Imports](docs/api-client/source/pages/guides/imports.md) |
| Inspect raw method signatures and mappings | [Operations](docs/api-client/source/pages/operations/index.md) |
| Upgrade a consumer | [Migration](MIGRATION.md) |

Generated declaration references cover every published subpath, including the
opt-in OpenCode provider. They are built from the pinned package tarball rather
than inferred from development source. `package.json` `exports` is the import
contract; the generated release manifest identifies the documented surface.

## Documentation sources and delivery

Consumer guidance lives in `docs/api-client/source/pages`; edit it there and
regenerate the versioned artifact. The built tree lives under
`docs/api-client/v<documented version>`. Repository provider guides are
pointers into that consumer guidance; maintainer procedures remain separate.

The docs site ingests the GitHub release asset
`cavi-api-client-docs-v{VERSION}.tar.gz`. The npm package contains a convenience
copy for offline reading. See the [consumer contract](docs/api-client/CONSUMER.md)
for provenance, navigation, and integrity requirements.

```sh
export CAVI_DOCS_PACKAGE_TGZ="$(node scripts/docs/fetch-stable.mjs)"
pnpm run docs:build
pnpm run build
pnpm docs:check
```

The required package gate is `pnpm run verify`. For runtime HTTP providers,
operation checks compare verbs and complete route shapes against owning
transport calls and built path helpers. Gateway and CAVI pages retain static
prefix checks. These checks do not validate query parameters, wire schemas,
or live backend compatibility.

## Runtime lifecycle

`createApiClient(...).dispose()` awaits provider-owned teardown when its runtime
implements the optional `RuntimeClient.dispose()` hook. Pi uses the hook to stop
in-flight work and wait for its child processes to exit.

`refreshCapabilities()` supersedes outstanding capability reads. Earlier
resolutions cannot replace the refreshed support map or manifest.
`waitForRun` raises `ProtocolMismatch` when retrieval returns a different run ID.

OpenClaw cancellation sends the session key for recent runs started by the same
client. Persist the owning session key alongside the run ID and pass
`cancelRun(runId, { sessionKey })` when cancelling a recovered run.

## Codex normalization (0.19.0)

Version 0.19.0 preserves an explicit string `output_text`, including an
empty string. Otherwise, run statuses, successful batch responses, and completed
stream events concatenate `output_text` content from native `message` items in
wire order, without inserted separators. Tool calls, reasoning, refusals, and
malformed items are excluded. An observed empty text string remains `output: ""`;
no observed text remains an absent normalized `output`.
Partial text does not change a failed or incomplete run into a successful one.

The checked-in reference describes the pinned 0.20.0 source snapshot. Published
release documentation is built from the exact npm artifact. Check the
[changelog](CHANGELOG.md#0230---2026-12-21) before upgrading.

## HTTP integration

Provider additions in 0.21.0 are described in the
[provider compatibility guide](docs/guides/provider-compatibility.md):
`OpenCodeV2ApiClient` / `createOpenCodeV2ProviderModule`, Hermes
`dashboardProfile`, Managed Agents `observeRunCompletion` and `listAllEvents`,
and OpenClaw `normalizeRunStatus`. Existing defaults remain compatible.
The Hermes provider subpath exports `createHermesRuntimeControlClient` and
`HermesRuntimeControlOptions` for typed dashboard/profile configuration.

Use the [HTTP integration guide](docs/api-client/source/pages/guides/http.md)
for response ownership, deadlines, cancellation, typed errors, credentials,
Fetch controls, and runnable packed-package tests. Check the changelog for
behavior changes before using the guide with an older package.

## Pi coding agent (0.23.0)

Version 0.23.0 adds `PiRpcClient` and `createPiProviderModule` on the
Node.js-only `@cavi-ai/api-client/providers/pi` entry, plus native Python
`create_runtime_client("pi", cwd=...)`. The adapter drives Pi's JSON Lines RPC
mode (`pi --mode rpc`) with one owned child process per run; it has no HTTP
routes. TypeScript declares `runs` and `streaming`; lifecycle is sync-store with
`abort` for in-flight runs. See the [Pi guide](docs/guides/pi.md).

## Python runtime access (0.21.0)

Version 0.21.0 provides [Python runtime access](docs/guides/python-runtime.md)
through native clients for all seven providers, installed with pip independently
of Node/npm. Python includes lifecycle calls and completion helpers; streaming,
batches, and control planes remain outside that surface. `serveRuntimeBridge`
from `core/transport/node` supports application-owned TypeScript adapters;
only bridge mode requires Node.

Native Python OpenClaw outcomes normalize `ok`/`error` to `completed`/`failed`
and retain `provider_status`. Completed Managed Agents sessions expose text from
paginated agent-message events. OpenCode completes abort cleanup for active
submissions before closing its transport. See the [Python package guide](python/README.md).

Version 0.19.0 removes Gemini's provider and file entries. See
[migration guidance](MIGRATION.md#remove-gemini-integrations-0190).

## Run outcome errors (0.19.0)

`ApiClientErrorType.Run` and `ApiClientErrorCode.RunFailed`, `RunCancelled`,
`RunIncomplete`, and `RunOutputMissing` are additive exports from the root and
`core/errors`. Use them when an application requires completed output:

```ts
import { ApiClientError, ApiClientErrorCode, ApiClientErrorType } from "@cavi-ai/api-client";

throw new ApiClientError("The run completed without required text", {
  type: ApiClientErrorType.Run,
  code: ApiClientErrorCode.RunOutputMissing,
});
```

Preserve the run in `cause` for protected diagnostics when available.
`RunIncomplete` does not assert backend failure or cancellation, and
`RunCancelled` does not mean a local request was aborted. Providers continue
returning lifecycle states; these codes do not automatically turn a run into
a thrown exception. Versioned examples use the matching string values to stay
compatible with the pinned release.

## Result helpers (0.19.0)

The root and `core/runtime` export `requireCompletedRun`, `requireRunText`,
`requireCompletedStream`, `requireStreamText`, and `createStreamTextCollector`.
Completion helpers return the original object with a narrowed completion state
and preserve extra fields. Text helpers require completion, accept an explicit
empty string, and throw `RunOutputMissing` for absent output. Run text prefers
`output` over legacy `response`; stream text consumes caller-collected `output`.
`createStreamTextCollector({ maxChars })` accumulates `message.delta` text and
prefers an explicit terminal snapshot, including an empty string. Exceeding
`maxChars` throws `InvalidRequest` and preserves the last accepted text.
`waitForBatch` returns `reason: "ready"` when a batch reports
`resultsAvailable` and `reason: "failed"` when a failed batch has no
available results.
`attachRun(runId, handlers, options?)` subscribes to an existing Hermes or
OpenClaw run without submitting it again. Hermes requires `sessionKey`.
Attachment observes future events only. Abort stops local observation and
does not cancel the backend run. Providers without attachment resolve
`ok: false`.
`iterateBatchResults(batchId, { signal })` yields Codex and Claude batch
results as JSONL lines arrive. Aborting ends the active request. During
iteration, aborts and request timeouts reject the pending read. Exiting the
loop early closes the download. A malformed row fails the iterator with its
physical line number. `getBatchResults` returns the full array.
`attachRun` and `iterateBatchResults` are required on the factory return
type, `CreatedCapabilityClient` from `@cavi-ai/api-client/contracts`.
They are optional on `CapabilityClient`.
OpenClaw and Hermes `streamRun` calls end the subscription and return a
`request-invalid` gap when the collector exceeds this limit.

Failed and cancelled outcomes use `RunFailed` and `RunCancelled`. All other
uncompleted outcomes use `RunIncomplete`, including unknown states, null
stream outcomes, and `dry_run` run states. The original input is retained in
`cause`. Helpers neither validate nullable stream identity nor perform polling,
retries, cancellation, or disposal. Existing client methods are unchanged.

See [complete development examples](docs/guides/run-results.md) for service and
streaming integration. These helpers require 0.19.0 or later.

## Optional UI and session helpers

`@cavi-ai/api-client/frameworks/ui-message-stream` converts `RunStreamEvent`
sequences into UI message stream chunks. It does not change
`CapabilityClient.streamRun`.
`createMemoryConversationSession` keeps conversation items in memory.
`applySessionToStartBody` preserves the original input for empty sessions and
prepends history for providers that accept message-array input.
Callers own any persistence beyond the in-memory adapter.

## Bounded run wait (0.19.0)

`waitForRun(client, initialRun, options)` and its `RunWaitOptions` and
`RunWaitResult` types are exported from the root and `contracts`. The client
only needs the facade's `getRun` method; the helper never submits, cancels,
or disposes. It polls started/running/stopping states sequentially and returns
the last observed run and retrieval attempt count on every resolved exit.

Options default to `maxPolls: 60`, `pollIntervalMs: 1_000`, and
`maxWaitMs: 60_000`; an optional caller `signal` ends the local wait. Timer
budgets are non-negative integers up to 2,147,483,647 ms; the poll budget is
a non-negative safe integer. Terminal and unknown initial states return
immediately. Active runs with a zero budget make no retrieval calls.

`reason` distinguishes `terminal`, `state-not-pollable`, `poll-limit`, `timeout`,
`aborted`, and `gap`. Gaps retain the original `ContractGap`; terminal includes
failed and cancelled runs, so inspect the run or use the output helpers.
Authentication and unclassified exceptions propagate unchanged.

The deadline and signal bound local waits on pending retrievals, without
aborting the request or cancelling backend work. Late results and rejections
are safely ignored. Set transport timeouts separately. See
[the development guide](docs/guides/run-results.md) for the complete example.
The [authorized background workflow](docs/guides/owned-background-runs.md)
demonstrates read/cancel permissions and authorization before every poll.

## Execution failure details (0.19.0)

`RuntimeRunErrorDetails` is exported from the root and `core/runtime`.
`RuntimeRunStatus`, `run.failed` events, and `RunStreamOutcome` accept optional
`errorDetails` with observed `providerCode`, `providerType`, and `reason`
strings. These values retain their provider vocabulary; they are distinct
from package `ApiClientErrorCode` values and client `RuntimeErrorMetadata`.

Codex response and stream mappings project native error codes/types and
incompletion reasons; Claude Messages stream mappings project native error
types. Missing or malformed fields remain absent. Existing statuses, error
strings, and exception behavior are unchanged. The facade retains failed-event
details in its settled outcome, and opt-in completion helpers retain the
original outcome in `cause`. No retry safety or public-safe text is inferred.
See [the development guide](docs/guides/run-results.md) for application handling.

## Maintainer references

- [Architecture](ARCHITECTURE.md): layers and ownership.
- [Development](docs/guides/development.md): generation and package gates.
- [Provider exports](docs/guides/exports.md): exhaustive import inventory.
- [Security](SECURITY.md): disclosure and transport protections.
