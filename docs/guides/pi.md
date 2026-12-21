# Pi coding agent integration

Version 0.23.0 adds an opt-in adapter for the
[Pi coding agent](https://github.com/earendil-works/pi) (`pi` CLI,
`@earendil-works/pi-coding-agent`). It is not registered by default.

Pi has no HTTP server. The adapter drives Pi's
[RPC mode](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)
(`pi --mode rpc`): strict JSON Lines commands on stdin, responses and session
events on stdout. The contract was verified against Pi 1.7.0
(`PI_CODING_AGENT_VERSION`). The TypeScript entry is Node.js only because it
starts a child process; install the `pi` CLI and configure its model
credentials (`pi auth login` or provider environment variables) separately.

## TypeScript

```ts
import { createApiClient, createRuntimeProviderRegistry } from "@cavi-ai/api-client";
import { createPiProviderModule } from "@cavi-ai/api-client/providers/pi";

const pi = createApiClient("pi", {
  registry: createRuntimeProviderRegistry({
    modules: [
      createPiProviderModule({
        cwd: "/absolute/path/to/repository",
        defaultModel: "anthropic/claude-sonnet-4-5",
        env: { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? "" },
      }),
    ],
  }),
});

const started = await pi.startRun({ input: "Summarize the failing tests." });
```

`PiRpcClient` accepts the same options directly:

| Option | Purpose |
| --- | --- |
| `cwd` | Required absolute working directory (the repository Pi operates on) |
| `command` | Executable, default `pi` on `PATH` |
| `args` | Arguments placed before the client-owned flags, such as `["--tools", "read,grep"]`, or a script path for `node` |
| `env` | Variables merged over the parent environment |
| `defaultModel` | Model pattern used when a run omits `model` (`provider/id`, fuzzy ID, optional `:<thinking>`) |
| `sessionDir` | Persist sessions there; the default passes `--no-session` |
| `defaultTimeoutMs` | Deadline for each RPC command response, including startup; default 20 seconds |
| `runTimeoutMs` | Optional deadline for a whole `startRun`; the run is aborted when it expires |
| `onStderr` | Receives Pi diagnostics; stderr is drained and discarded by default |
| `spawnImpl` | Replaces child-process creation for tests, containers, or remote launchers |

The client owns `--mode`, `--print`/`-p`, `--model`, `--no-session`, and
`--session-dir`; passing them in `args` throws a configuration error.

## Run lifecycle

Each run owns one `pi --mode rpc` process. The client reads the session ID with
`get_state` (it becomes the run ID), sends one `prompt`, consumes events until
`agent_settled`, then closes stdin and signals the process. Runs are isolated
and may execute concurrently.

- `startRun` resolves with the settled status. `output` is the final assistant
  message text; `usage`/`tokens` sum every model call in the run; `model` is
  `provider/model` from the final message. Provider errors become
  `status: "failed"` with Pi's `errorMessage`; aborted runs are `cancelled`. A
  prompt consumed by an extension command (`disposition: "handled"`) completes
  without output.
- `streamRun` maps `text_delta` updates to `message.delta`, tool executions to
  `tool.call.started` / `tool.call.completed` / `tool.call.failed`, and
  `agent_settled` to the terminal `run.completed`, `run.failed`, or
  `run.cancelled` event. Thinking, tool-argument streaming, queue, compaction,
  and retry events are not forwarded. A caller abort sends Pi's `abort` and
  settles silently.
- Lifecycle is sync-store: `getRun` reports `running` for an in-flight run of
  the same client and otherwise the remembered terminal status, or `unknown`
  for foreign IDs. `cancelRun` sends `abort` to an in-flight run.
- `dispose()` on the facade or `PiRpcClient` aborts in-flight runs, waits for their
  processes to exit, and refuses new runs.

Input must be a nonblank string. Message arrays, tools, and metadata are
rejected; configure Pi tools through `args`. `instructions` are passed as
`--append-system-prompt`, which keeps Pi's coding-agent system prompt. Pi reads
that value as a file when it names an existing path relative to `cwd`.

Extension dialogs (`select`, `confirm`, `input`, `editor`) are declined
automatically so a headless run never blocks; permission-gate extensions
therefore deny. Fire-and-forget extension UI records are ignored.

Process exits before settlement reject with a `TransportError` (`kind:
"stdio"`). Malformed stdout is a `protocol_mismatch` failure. Pass `onStderr`
to capture Pi's diagnostics, such as an unknown model at startup.

## Python

```python
from cavi_runtime import create_runtime_client

async with create_runtime_client(
    "pi",
    cwd="/absolute/path/to/repository",
    default_model="anthropic/claude-sonnet-4-5",
) as client:
    run = await client.start_run({"input": "Summarize the failing tests."})
```

The Python client provides `start_run`, `get_run`, `cancel_run`, and `close`
with the same process model and status mapping. Options are `cwd`, `command`,
`args`, `env`, `default_model`, `session_dir`, `timeout` (per command, default
60 seconds), `run_timeout`, `on_stderr`, and `max_response_bytes` (default
16 MiB per JSON Lines record). Process failures raise `transport_unavailable`,
rejected commands `request_failed`, and malformed output
`transport_protocol_error`. Native Python does not stream.
