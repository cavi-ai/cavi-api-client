import type { StdioChildLike, StdioSpawn } from "../../../core/transport/node/stdio.js";

type Command = { id?: string; type: string; [key: string]: unknown };

export type FakePiScenario = (child: FakePiChild, command: Command) => void;

export type FakePiOptions = {
  /** Session IDs handed out per spawned process, in order. */
  sessionIds?: string[];
  /** Called for every `prompt`; responds and emits events. Defaults to a completed run. */
  onPrompt?: FakePiScenario;
  /** Called for every `abort`; defaults to settling the run as aborted, then responding. */
  onAbort?: FakePiScenario;
  /** Called for every `get_state`; defaults to an idle session. */
  onGetState?: FakePiScenario;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function assistantMessage(
  text: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "faux",
    provider: "faux",
    model: "scripted",
    usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, totalTokens: 18, cost: { total: 0 } },
    stopReason: "stop",
    timestamp: 1,
    ...overrides,
  };
}

/** Emit a basic completed run: one text delta and a final assistant message. */
export function completeRun(child: FakePiChild, text = "done", overrides: Record<string, unknown> = {}): void {
  child.send({ type: "agent_start" });
  child.send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text } });
  child.send({ type: "message_end", message: assistantMessage(text, overrides) });
  child.send({ type: "agent_settled", aborted: false });
}

export class FakePiChild implements StdioChildLike {
  readonly commands: Command[] = [];
  readonly stdinChunks: string[] = [];
  ended = false;
  killed = false;
  exited = false;
  private buffer = "";
  private readonly events = new Map<string, Array<(...args: unknown[]) => void>>();
  private readonly stdoutListeners: Array<(chunk: Uint8Array) => void> = [];
  private readonly stderrListeners: Array<(chunk: Uint8Array) => void> = [];
  private readonly stdinErrorListeners: Array<(error: unknown) => void> = [];

  constructor(
    readonly sessionId: string,
    private readonly options: FakePiOptions,
  ) {}

  readonly stdin = {
    write: (chunk: Uint8Array): boolean => {
      const text = decoder.decode(chunk);
      this.stdinChunks.push(text);
      this.buffer += text;
      let newline: number;
      while ((newline = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        const command = JSON.parse(line) as Command;
        this.commands.push(command);
        queueMicrotask(() => this.handle(command));
      }
      return true;
    },
    end: (): void => {
      this.ended = true;
    },
    once: (_event: "drain", _listener: () => void): void => undefined,
    on: (_event: "error", listener: (error: unknown) => void): void => {
      this.stdinErrorListeners.push(listener);
    },
  };

  readonly stdout = {
    on: (_event: "data", listener: (chunk: Uint8Array) => void): void => {
      this.stdoutListeners.push(listener);
    },
  };

  readonly stderr = {
    on: (_event: "data", listener: (chunk: Uint8Array) => void): void => {
      this.stderrListeners.push(listener);
    },
  };

  once(event: "error" | "exit", listener: (...args: unknown[]) => void): void {
    this.events.set(event, [...(this.events.get(event) ?? []), listener]);
  }

  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.exit(null, "SIGTERM"));
    return true;
  }

  /** True when a stdin error listener was attached (guards EPIPE races). */
  get guardsStdinErrors(): boolean {
    return this.stdinErrorListeners.length > 0;
  }

  /** Write one JSON record to stdout. */
  send(record: unknown): void {
    this.raw(`${JSON.stringify(record)}\n`);
  }

  /** Write raw text to stdout. */
  raw(text: string): void {
    if (this.exited) return;
    const chunk = encoder.encode(text);
    for (const listener of [...this.stdoutListeners]) listener(chunk);
  }

  writeStderr(text: string): void {
    const chunk = encoder.encode(text);
    for (const listener of [...this.stderrListeners]) listener(chunk);
  }

  respond(command: Command, data?: unknown): void {
    this.send({
      id: command.id,
      type: "response",
      command: command.type,
      success: true,
      ...(data === undefined ? {} : { data }),
    });
  }

  reject(command: Command, error: string): void {
    this.send({ id: command.id, type: "response", command: command.type, success: false, error });
  }

  exit(code: number | null, signal?: string): void {
    if (this.exited) return;
    this.exited = true;
    for (const listener of this.events.get("exit") ?? []) listener(code, signal);
  }

  fail(): void {
    for (const listener of this.events.get("error") ?? []) listener(new Error("spawn ENOENT"));
  }

  private handle(command: Command): void {
    if (this.exited) return;
    switch (command.type) {
      case "get_state":
        if (this.options.onGetState) this.options.onGetState(this, command);
        else this.respond(command, { sessionId: this.sessionId, isStreaming: false, messageCount: 0 });
        return;
      case "prompt":
        if (this.options.onPrompt) {
          this.options.onPrompt(this, command);
        } else {
          this.respond(command, { disposition: "started" });
          completeRun(this);
        }
        return;
      case "abort":
        if (this.options.onAbort) {
          this.options.onAbort(this, command);
        } else {
          this.send({ type: "agent_settled", aborted: true });
          this.respond(command);
        }
        return;
      default:
        return;
    }
  }
}

/** A scripted stand-in for `pi --mode rpc`. */
export function createFakePi(options: FakePiOptions = {}) {
  const children: FakePiChild[] = [];
  const spawns: Array<{ command: string; args: readonly string[]; cwd?: string; env?: Readonly<Record<string, string>> }> = [];
  let counter = 0;
  const spawnImpl: StdioSpawn = (command, args, spawnOptions) => {
    spawns.push({ command, args: [...args], ...spawnOptions });
    const sessionId = options.sessionIds?.[counter] ?? `session-${counter + 1}`;
    counter += 1;
    const child = new FakePiChild(sessionId, options);
    children.push(child);
    return child;
  };
  return { spawnImpl, children, spawns };
}
