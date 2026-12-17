import { spawn } from "node:child_process";
import process from "node:process";
import { ApiClientError, ApiClientErrorCode, ApiClientErrorType } from "../../core/errors.js";
import type { TransportByteChannel, TransportFrameDecoder } from "../../core/transport/channel.js";
import { TransportError } from "../../core/transport/error.js";
import { jsonLinesCodec } from "../../core/transport/framing.js";
import {
  createStdioTransport,
  type StdioChildLike,
  type StdioSpawn,
} from "../../core/transport/node/stdio.js";
import { piProtocolError } from "./protocol.js";
import { parsePiRecord, type PiRpcRecord, type PiRpcResponse } from "./response.js";

/** Extension dialog methods block Pi until answered; a headless client declines them. */
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

export type PiRpcProcessOptions = {
  command: string;
  args: readonly string[];
  cwd: string;
  /** Merged over the parent environment when supplied. */
  env?: Readonly<Record<string, string>>;
  spawnImpl?: StdioSpawn;
  onStderr?: (chunk: Uint8Array) => void;
};

type PendingCommand = {
  command: string;
  resolve: (response: PiRpcResponse) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};

type StdinWithErrors = StdioChildLike["stdin"] & {
  on?: (event: "error", listener: (error: unknown) => void) => unknown;
};

/**
 * Spawn through the caller's implementation (or Node's) and absorb stdin pipe
 * errors: a write racing the child's exit surfaces as an `exit`, not as an
 * unhandled `error` event on the pipe.
 */
function guardedSpawn(spawnImpl: StdioSpawn | undefined): StdioSpawn {
  return (command, args, options) => {
    const child = spawnImpl
      ? spawnImpl(command, args, options)
      : spawn(command, [...args], {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options.env === undefined ? {} : { env: { ...options.env } }),
          stdio: ["pipe", "pipe", "pipe"],
        }) as unknown as StdioChildLike;
    const stdin = child.stdin as StdinWithErrors;
    if (typeof stdin.on === "function") stdin.on("error", () => undefined);
    return child;
  };
}

function mergedEnvironment(env: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
  if (env === undefined) return undefined;
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") merged[key] = value;
  }
  return Object.assign(merged, env);
}

function exitError(cause: unknown): TransportError {
  const metadata = cause instanceof TransportError ? cause.transport : undefined;
  const message = metadata?.code !== undefined
    ? `pi: RPC process exited with ${metadata.code}`
    : cause === undefined
      ? "pi: RPC process exited"
      : "pi: RPC process failed to start or crashed";
  return new TransportError(message, {
    metadata: {
      kind: "stdio",
      phase: "close",
      operation: "pi.process",
      retryable: false,
      attempt: 1,
      ...(metadata?.code === undefined ? {} : { code: metadata.code }),
    },
    ...(cause === undefined ? {} : { cause }),
  });
}

/**
 * One owned `pi --mode rpc` child process: strict JSON Lines framing, command
 * and response correlation by `id`, session-event fan-out, and automatic
 * declining of extension dialogs. Every failure is terminal for the process.
 */
export class PiRpcProcess {
  private readonly transport: TransportByteChannel;
  private readonly decoder: TransportFrameDecoder<unknown>;
  private readonly codec = jsonLinesCodec<unknown>();
  private readonly pending = new Map<string, PendingCommand>();
  private readonly listeners = new Set<(record: PiRpcRecord) => void>();
  private readonly endListeners = new Set<(reason: unknown) => void>();
  private nextId = 0;
  private endReason: unknown;
  private ended = false;

  constructor(options: PiRpcProcessOptions) {
    this.decoder = this.codec.createDecoder();
    const env = mergedEnvironment(options.env);
    this.transport = createStdioTransport({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      ...(env === undefined ? {} : { env }),
      // Always drain stderr so a chatty child can never block on a full pipe.
      stderr: options.onStderr ?? (() => undefined),
      spawnImpl: guardedSpawn(options.spawnImpl),
    });
    this.transport.subscribe((chunk) => this.receive(chunk));
    this.transport.subscribeClose((error) => this.end(exitError(error)));
  }

  /** The reason the process ended, or `undefined` while it is running. */
  get failure(): unknown {
    return this.endReason;
  }

  /** Observe session events and other non-response records. */
  subscribe(listener: (record: PiRpcRecord) => void): () => void {
    if (!this.ended) this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Observe process termination; invoked immediately when already ended. */
  onEnd(listener: (reason: unknown) => void): () => void {
    if (this.ended) {
      listener(this.endReason);
      return () => undefined;
    }
    this.endListeners.add(listener);
    return () => this.endListeners.delete(listener);
  }

  /** Send one command and resolve with its successful response. */
  request(command: { type: string } & Record<string, unknown>, timeoutMs: number): Promise<PiRpcResponse> {
    if (this.ended) return Promise.reject(this.endReason);
    const id = `cavi-${++this.nextId}`;
    let frame: Uint8Array;
    try {
      frame = this.codec.encode({ id, ...command });
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<PiRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new ApiClientError(`pi: ${command.type} response timed out after ${timeoutMs}ms`, {
          type: ApiClientErrorType.Timeout,
          code: ApiClientErrorCode.Timeout,
        }));
      }, timeoutMs);
      this.pending.set(id, { command: command.type, resolve, reject, timer });
      this.transport.write(frame).catch((error: unknown) => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        reject(this.endReason ?? error);
      });
    });
  }

  /** Close stdin and signal the child; Pi treats both as an orderly shutdown. */
  async close(): Promise<void> {
    if (!this.ended) {
      this.end(new ApiClientError("pi: RPC process closed", {
        type: ApiClientErrorType.Abort,
        code: ApiClientErrorCode.Aborted,
      }));
    }
    try {
      await this.transport.close();
    } catch {
      // Closing an already-exited child is best effort.
    }
  }

  private receive(chunk: Uint8Array): void {
    if (this.ended) return;
    let values: readonly unknown[];
    try {
      values = this.decoder.push(chunk);
    } catch (error) {
      this.fail(piProtocolError(`stdout is not valid JSON Lines (${(error as Error).message})`));
      return;
    }
    for (const value of values) {
      if (this.ended) return;
      let record: PiRpcRecord;
      try {
        record = parsePiRecord(value);
      } catch (error) {
        this.fail(error);
        return;
      }
      this.dispatch(record);
    }
  }

  private dispatch(record: PiRpcRecord): void {
    if (record.type === "response") {
      const response = record as unknown as PiRpcResponse;
      if (response.id === undefined) {
        this.fail(piProtocolError(`uncorrelated ${response.command} response: ${response.error ?? "no error"}`));
        return;
      }
      const entry = this.pending.get(response.id);
      if (!entry) return;
      this.pending.delete(response.id);
      clearTimeout(entry.timer);
      if (response.command !== entry.command) {
        entry.reject(piProtocolError(`response to ${entry.command} reported command ${response.command}`));
      } else if (response.success) {
        entry.resolve(response);
      } else {
        entry.reject(new ApiClientError(`pi: ${entry.command} failed: ${response.error}`, {
          type: ApiClientErrorType.Transport,
          code: ApiClientErrorCode.RequestFailed,
        }));
      }
      return;
    }
    if (record.type === "extension_ui_request") {
      if (typeof record.method === "string" && DIALOG_METHODS.has(record.method) && typeof record.id === "string") {
        this.transport
          .write(this.codec.encode({ type: "extension_ui_response", id: record.id, cancelled: true }))
          .catch(() => undefined);
      }
      return;
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(record);
      } catch (error) {
        this.fail(error);
        return;
      }
    }
  }

  private fail(reason: unknown): void {
    this.end(reason);
    void this.transport.close().catch(() => undefined);
  }

  private end(reason: unknown): void {
    if (this.ended) return;
    this.ended = true;
    this.endReason = reason;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
    this.listeners.clear();
    const listeners = [...this.endListeners];
    this.endListeners.clear();
    for (const listener of listeners) {
      try {
        listener(reason);
      } catch {
        // End observers are isolated.
      }
    }
  }
}
