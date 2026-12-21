import { isAbsolute } from "node:path";
import { ApiClientError, ApiClientErrorCode, ApiClientErrorType, toError } from "../../core/errors.js";
import type { StdioSpawn } from "../../core/transport/node/stdio.js";
import type { RuntimeCapabilities } from "../../core/runtime/capabilities.js";
import type { RuntimeClient } from "../../core/runtime/client.js";
import { buildDryRunStatus, buildDryRunStreamEvent } from "../../core/runtime/dry-run.js";
import type { RuntimeRunStartBody, RuntimeRunStatus } from "../../core/runtime/run.js";
import {
  markNonTerminalStreamError,
  RUN_STREAM_EVENT_NAMES,
  type RunEventStreamHandlers,
  type RunStreamEvent,
} from "../../core/runtime/run-stream.js";
import {
  SynchronousRunStore,
  unknownSynchronousRun,
} from "../../core/runtime/synchronous-run-store.js";
import { PI_RUNTIME_SUPPORT } from "./capabilities.js";
import {
  PI_DEFAULT_COMMAND,
  PI_RPC_PROTOCOL,
  piConfigError,
  piProtocolError,
  validatePiRunId,
} from "./protocol.js";
import {
  buildPiProcessArgs,
  buildPiRunRequest,
  validatePiArgs,
  type PiRunRequest,
} from "./request.js";
import {
  parsePiPromptDisposition,
  parsePiSessionId,
  parsePiSettledAborted,
  PiRunAccumulator,
  type PiRpcRecord,
} from "./response.js";
import { PiRpcProcess } from "./rpc-process.js";
import { translatePiEvent } from "./stream.js";

const DEFAULT_TIMEOUT_MS = 20_000;

export type PiRpcClientOptions = {
  /**
   * Absolute working directory Pi operates in (the repository). Required:
   * the client never assumes the host process's directory.
   */
  cwd: string;
  /** Executable that starts Pi. Defaults to `pi` on `PATH`. */
  command?: string;
  /**
   * Arguments placed before the client-owned RPC flags, e.g. a script path
   * for `node`, a package for `npx`, or Pi flags such as `--tools read,grep`.
   * `--mode`, `--print`/`-p`, `--model`, `--no-session`, and `--session-dir`
   * are owned by the client and rejected here.
   */
  args?: readonly string[];
  /** Environment variables merged over the parent environment (e.g. provider API keys). */
  env?: Readonly<Record<string, string>>;
  /** Model pattern used when a run omits `model` (`provider/id`, fuzzy ID, optional `:<thinking>`). */
  defaultModel?: string;
  /** Persist run sessions under this directory. By default runs use `--no-session`. */
  sessionDir?: string;
  /** Deadline for each RPC command response, including process startup. Defaults to 20 seconds. */
  defaultTimeoutMs?: number;
  /** Optional deadline for a whole `startRun`; the run is aborted when it expires. Unbounded by default. */
  runTimeoutMs?: number;
  /** Receives Pi's stderr diagnostics. Stderr is drained and discarded by default. */
  onStderr?: (chunk: Uint8Array) => void;
  /** Override child-process creation (tests, containers, remote launchers). */
  spawnImpl?: StdioSpawn;
};

type ActiveRun = {
  process: PiRpcProcess;
  result?: RuntimeRunStatus;
};

type RunHooks = {
  onRecord?: (record: PiRpcRecord, runId: string) => void;
};

function positiveTimeout(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw piConfigError(`${field} must be a positive finite number of milliseconds`);
  }
  return value;
}

function optionalNonblank(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw piConfigError(`${field} must be a nonblank string`);
  return value.trim();
}

function validateEnv(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw piConfigError("env must be a record of strings");
  }
  const env: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") throw piConfigError("env must be a record of strings");
    env[key] = entry;
  }
  return Object.freeze(env);
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new ApiClientError("pi: run aborted", {
    type: ApiClientErrorType.Abort,
    code: ApiClientErrorCode.Aborted,
  });
}

function terminalEvent(status: RuntimeRunStatus): RunStreamEvent {
  if (status.status === "failed") {
    return {
      event: RUN_STREAM_EVENT_NAMES.RUN_FAILED,
      runId: status.run_id,
      error: status.error ?? "pi: run failed",
      ...(status.errorDetails ? { errorDetails: status.errorDetails } : {}),
    };
  }
  if (status.status === "cancelled") {
    return { event: RUN_STREAM_EVENT_NAMES.RUN_CANCELLED, runId: status.run_id };
  }
  return {
    event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED,
    runId: status.run_id,
    ...(status.output !== undefined ? { output: status.output } : {}),
    ...(status.tokens ? { usage: status.tokens } : {}),
  };
}

/**
 * `RuntimeClient` for the Pi coding agent over its RPC mode. Each run owns one
 * `pi --mode rpc` child process: the client reads the session ID (the run
 * ID), sends one `prompt`, consumes session events until `agent_settled`, and
 * closes the process. Runs are therefore isolated and may execute
 * concurrently. Node.js only.
 *
 * Lifecycle is sync-store: `getRun` reports `running` for an in-flight run of
 * this client and otherwise the remembered terminal status (or an honest
 * `unknown`); `cancelRun` sends Pi's `abort` to an in-flight run.
 */
export class PiRpcClient implements RuntimeClient {
  readonly cwd: string;
  private readonly command: string;
  private readonly args: readonly string[];
  private readonly env?: Readonly<Record<string, string>>;
  private readonly defaultModel?: string;
  private readonly sessionDir?: string;
  private readonly timeoutMs: number;
  private readonly runTimeoutMs?: number;
  private readonly onStderr?: (chunk: Uint8Array) => void;
  private readonly spawnImpl?: StdioSpawn;
  private readonly runStore = new SynchronousRunStore();
  private readonly active = new Map<string, ActiveRun>();
  private readonly processes = new Set<PiRpcProcess>();
  private readonly shutdowns = new WeakMap<PiRpcProcess, Promise<void>>();
  private disposed = false;

  constructor(options: PiRpcClientOptions) {
    if (typeof options !== "object" || options === null) throw piConfigError("options are required");
    const cwd = options.cwd;
    if (typeof cwd !== "string" || !cwd.trim()) throw piConfigError("cwd is required");
    if (!isAbsolute(cwd)) throw piConfigError("cwd must be an absolute path");
    this.cwd = cwd;
    this.command = optionalNonblank(options.command, "command") ?? PI_DEFAULT_COMMAND;
    this.args = validatePiArgs(options.args);
    this.env = validateEnv(options.env);
    this.defaultModel = optionalNonblank(options.defaultModel, "defaultModel");
    this.sessionDir = optionalNonblank(options.sessionDir, "sessionDir");
    this.timeoutMs = positiveTimeout(options.defaultTimeoutMs, "defaultTimeoutMs") ?? DEFAULT_TIMEOUT_MS;
    this.runTimeoutMs = positiveTimeout(options.runTimeoutMs, "runTimeoutMs");
    if (options.onStderr !== undefined && typeof options.onStderr !== "function") {
      throw piConfigError("onStderr must be a function");
    }
    this.onStderr = options.onStderr;
    if (options.spawnImpl !== undefined && typeof options.spawnImpl !== "function") {
      throw piConfigError("spawnImpl must be a function");
    }
    this.spawnImpl = options.spawnImpl;
  }

  async getRuntimeCapabilities(): Promise<RuntimeCapabilities> {
    return {
      providerKind: "pi",
      protocolVersion: PI_RPC_PROTOCOL,
      auth: { type: "provider-managed", required: false },
      supports: PI_RUNTIME_SUPPORT,
    };
  }

  async startRun(body: RuntimeRunStartBody): Promise<RuntimeRunStatus> {
    const request = buildPiRunRequest(body, this.defaultModel);
    if (body.dryRun) return buildDryRunStatus(request.model);
    this.assertOpen();
    return this.execute(request, {}, undefined, this.runTimeoutMs);
  }

  async streamRun(
    body: RuntimeRunStartBody,
    handlers: RunEventStreamHandlers,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const request = buildPiRunRequest(body, this.defaultModel);
    const signal = options.signal;
    if (signal?.aborted) return;
    if (body.dryRun) {
      handlers.onEvent(buildDryRunStreamEvent(request.model));
      handlers.onComplete?.();
      return;
    }
    this.assertOpen();

    let handlerFailed = false;
    let handlerError: unknown;
    const emit = (event: RunStreamEvent): void => {
      try {
        handlers.onEvent(event);
      } catch (error) {
        handlerFailed = true;
        handlerError = error;
        throw error;
      }
    };

    let status: RuntimeRunStatus;
    try {
      status = await this.execute(request, {
        onRecord: (record, runId) => {
          let event: RunStreamEvent | null;
          try {
            event = translatePiEvent(record, runId);
          } catch (error) {
            // One malformed non-terminal event is reported, not fatal.
            try {
              handlers.onError?.(markNonTerminalStreamError(toError(error)));
            } catch (handlerFailure) {
              handlerFailed = true;
              handlerError = handlerFailure;
              throw handlerFailure;
            }
            return;
          }
          if (event) emit(event);
        },
      }, signal);
    } catch (error) {
      if (handlerFailed) throw handlerError;
      if (signal?.aborted) return;
      if (!handlers.onError) throw error;
      handlers.onError(error);
      return;
    }
    emit(terminalEvent(status));
    handlers.onComplete?.();
  }

  async getRun(runId: string): Promise<RuntimeRunStatus> {
    validatePiRunId(runId);
    if (this.active.has(runId)) return { run_id: runId, status: "running" };
    return this.runStore.get(runId) ?? unknownSynchronousRun("pi", runId);
  }

  async cancelRun(runId: string): Promise<{ status: string }> {
    validatePiRunId(runId);
    const run = this.active.get(runId);
    if (!run) return { status: this.runStore.get(runId)?.status ?? "unknown" };
    try {
      await run.process.request({ type: "abort" }, this.timeoutMs);
    } catch (error) {
      // The run settled and its process closed before Pi answered the abort.
      if (run.result) return { status: run.result.status };
      throw error;
    }
    return { status: run.result?.status ?? "cancelled" };
  }

  /**
   * Abort every in-flight run, close their processes, and refuse new runs.
   * Idempotent.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    const processes = [...this.processes];
    await Promise.all(processes.map((child) => this.abortAndClose(child)));
  }

  private assertOpen(): void {
    if (this.disposed) throw piConfigError("client is disposed");
  }

  /** Abort the process's in-flight work (when still running), then close it. */
  private abortAndClose(child: PiRpcProcess, abort = true): Promise<void> {
    const closing = this.shutdowns.get(child);
    if (closing) return closing;
    const shutdown = Promise.resolve().then(async () => {
      try {
        if (abort && child.failure === undefined) {
          await child.request({ type: "abort" }, this.timeoutMs).catch(() => undefined);
        }
        await child.close();
      } finally {
        this.processes.delete(child);
      }
    });
    this.shutdowns.set(child, shutdown);
    return shutdown;
  }

  /**
   * Run one prompt in a fresh RPC process and resolve with its settled
   * status. Rejects on process, protocol, deadline, or caller-abort failures.
   */
  private async execute(
    request: PiRunRequest,
    hooks: RunHooks,
    signal?: AbortSignal,
    deadlineMs?: number,
  ): Promise<RuntimeRunStatus> {
    const child = new PiRpcProcess({
      command: this.command,
      args: buildPiProcessArgs({ args: this.args, sessionDir: this.sessionDir }, request),
      cwd: this.cwd,
      ...(this.env === undefined ? {} : { env: this.env }),
      ...(this.onStderr === undefined ? {} : { onStderr: this.onStderr }),
      ...(this.spawnImpl === undefined ? {} : { spawnImpl: this.spawnImpl }),
    });
    this.processes.add(child);
    let runId: string | undefined;
    let settledRun = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const interrupted = new Promise<never>((_, reject) => {
        child.onEnd(reject);
        if (signal) {
          onAbort = () => reject(abortReason(signal));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }
        if (deadlineMs !== undefined) {
          timer = setTimeout(() => reject(new ApiClientError(`pi: run exceeded ${deadlineMs}ms`, {
            type: ApiClientErrorType.Timeout,
            code: ApiClientErrorCode.Timeout,
          })), deadlineMs);
        }
      });
      interrupted.catch(() => undefined);
      const race = <T>(operation: Promise<T>): Promise<T> => Promise.race([operation, interrupted]);

      const state = await race(child.request({ type: "get_state" }, this.timeoutMs));
      this.assertOpen();
      const id = parsePiSessionId(state.data);
      if (this.active.has(id)) {
        throw piProtocolError(`session ${id} is already in use by an active run of this client`);
      }
      runId = id;
      const run: ActiveRun = { process: child };
      this.active.set(id, run);

      const accumulator = new PiRunAccumulator(id);
      const settled = new Promise<RuntimeRunStatus>((resolve, reject) => {
        child.subscribe((record) => {
          accumulator.observe(record);
          if (record.type === "agent_settled") {
            const status = accumulator.settle(parsePiSettledAborted(record));
            run.result = status;
            resolve(status);
            return;
          }
          hooks.onRecord?.(record, id);
        });
        child.onEnd(reject);
      });
      settled.catch(() => undefined);

      const prompt = await race(child.request({ type: "prompt", message: request.message }, this.timeoutMs));
      const disposition = parsePiPromptDisposition(prompt.data);
      if (disposition === "queued") throw piProtocolError("a new RPC process queued the run prompt");
      const status = disposition === "handled" ? accumulator.handled() : await race(settled);
      settledRun = true;
      run.result = status;
      this.runStore.remember(status);
      return status;
    } catch (error) {
      if (runId !== undefined) {
        const interruptedByCaller = signal?.aborted === true ||
          (error instanceof ApiClientError && error.code === ApiClientErrorCode.Timeout && child.failure === undefined);
        if (interruptedByCaller) this.runStore.remember({ run_id: runId, status: "cancelled" });
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      if (runId !== undefined) this.active.delete(runId);
      const cleanup = this.abortAndClose(child, !settledRun);
      // A caller abort settles promptly; process cleanup continues in the background.
      if (signal?.aborted) void cleanup.catch(() => undefined);
      else await cleanup.catch(() => undefined);
    }
  }
}
