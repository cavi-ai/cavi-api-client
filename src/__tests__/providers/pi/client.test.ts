import { describe, expect, it, vi } from "vitest";
import { ApiClientErrorCode, ApiClientErrorType } from "../../../core/errors.js";
import { getTransportErrorMetadata } from "../../../core/transport/error.js";
import { isNonTerminalStreamError, type RunStreamEvent } from "../../../core/runtime/run-stream.js";
import { PiRpcClient, type PiRpcClientOptions } from "../../../providers/pi/client.js";
import { PI_RUNTIME_SUPPORT } from "../../../providers/pi/capabilities.js";
import { assistantMessage, completeRun, createFakePi, type FakePiOptions } from "./fake-pi.js";

const CWD = "/repo";

function setup(fake: FakePiOptions = {}, options: Partial<PiRpcClientOptions> = {}) {
  const pi = createFakePi(fake);
  const client = new PiRpcClient({ cwd: CWD, spawnImpl: pi.spawnImpl, ...options });
  return { pi, client };
}

function collect() {
  const events: RunStreamEvent[] = [];
  const errors: unknown[] = [];
  let completed = 0;
  return {
    events,
    errors,
    get completed() {
      return completed;
    },
    handlers: {
      onEvent: (event: RunStreamEvent) => events.push(event),
      onError: (error: unknown) => errors.push(error),
      onComplete: () => {
        completed += 1;
      },
    },
  };
}

describe("PiRpcClient configuration", () => {
  it("requires an absolute cwd", () => {
    expect(() => new PiRpcClient({ cwd: "" })).toThrow(/cwd is required/);
    expect(() => new PiRpcClient({ cwd: "relative/repo" })).toThrow(/cwd must be an absolute path/);
    expect(() => new PiRpcClient(undefined as unknown as PiRpcClientOptions)).toThrow(/options are required/);
  });

  it("rejects client-owned flags and invalid options", () => {
    for (const flag of ["--mode", "--mode=json", "--print", "-p", "--model", "--model=x", "--no-session", "--session-dir"]) {
      expect(() => new PiRpcClient({ cwd: CWD, args: [flag] })).toThrow(/is set by the client/);
    }
    expect(() => new PiRpcClient({ cwd: CWD, args: [""] })).toThrow(/nonempty strings/);
    expect(() => new PiRpcClient({ cwd: CWD, args: "x" as unknown as string[] })).toThrow(/array of strings/);
    expect(() => new PiRpcClient({ cwd: CWD, command: " " })).toThrow(/command must be a nonblank string/);
    expect(() => new PiRpcClient({ cwd: CWD, defaultTimeoutMs: 0 })).toThrow(/defaultTimeoutMs/);
    expect(() => new PiRpcClient({ cwd: CWD, runTimeoutMs: Number.NaN })).toThrow(/runTimeoutMs/);
    expect(() => new PiRpcClient({ cwd: CWD, env: { A: 1 } as unknown as Record<string, string> })).toThrow(/env/);
    expect(() => new PiRpcClient({ cwd: CWD, onStderr: "x" as unknown as () => void })).toThrow(/onStderr/);
    try {
      new PiRpcClient({ cwd: CWD, args: ["--mode"] });
    } catch (error) {
      expect(error).toMatchObject({ type: ApiClientErrorType.Configuration, code: ApiClientErrorCode.InvalidConfig });
    }
  });

  it("reports provider-managed auth and the RPC protocol", async () => {
    const { client } = setup();
    await expect(client.getRuntimeCapabilities()).resolves.toEqual({
      providerKind: "pi",
      protocolVersion: "rpc-jsonl",
      auth: { type: "provider-managed", required: false },
      supports: PI_RUNTIME_SUPPORT,
    });
    expect(PI_RUNTIME_SUPPORT).toEqual({ runs: true, streaming: true });
  });
});

describe("PiRpcClient.startRun", () => {
  it("spawns one RPC process per run and maps the settled run", async () => {
    const { pi, client } = setup({}, {
      command: "/opt/pi/bin/pi",
      args: ["--tools", "read,grep"],
      env: { ANTHROPIC_API_KEY: "test-key" },
      defaultModel: "anthropic/claude-sonnet",
    });
    const status = await client.startRun({ input: "Review", instructions: "Be brief." });

    expect(status).toEqual({
      run_id: "session-1",
      status: "completed",
      model: "faux/scripted",
      output: "done",
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 1,
        total_tokens: 18,
      },
      tokens: {
        raw: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 2,
          cache_creation_input_tokens: 1,
          total_tokens: 18,
        },
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 18,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
      },
    });
    expect(pi.spawns).toHaveLength(1);
    expect(pi.spawns[0]).toMatchObject({
      command: "/opt/pi/bin/pi",
      cwd: CWD,
      args: [
        "--tools", "read,grep",
        "--mode", "rpc", "--no-session",
        "--model", "anthropic/claude-sonnet",
        "--append-system-prompt", "Be brief.",
      ],
    });
    expect(pi.spawns[0]?.env?.ANTHROPIC_API_KEY).toBe("test-key");
    expect(pi.spawns[0]?.env?.PATH).toBe(process.env.PATH);
    const child = pi.children[0]!;
    expect(child.commands.map((command) => command.type)).toEqual(["get_state", "prompt"]);
    expect(child.commands[1]).toEqual({ id: "cavi-2", type: "prompt", message: "Review" });
    expect(child.ended).toBe(true);
    expect(child.killed).toBe(true);
    expect(child.guardsStdinErrors).toBe(true);
    await expect(client.getRun("session-1")).resolves.toEqual(status);
  });

  it("inherits the parent environment and persists sessions when configured", async () => {
    const { pi, client } = setup({}, { sessionDir: "/var/pi-sessions" });
    await client.startRun({ input: "x", model: "openai/gpt-5" });
    expect(pi.spawns[0]?.env).toBeUndefined();
    expect(pi.spawns[0]?.args).toEqual(["--mode", "rpc", "--session-dir", "/var/pi-sessions", "--model", "openai/gpt-5"]);
  });

  it("sums usage across turns and reports the final assistant text", async () => {
    const { client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "message_end", message: { role: "user", content: "x", timestamp: 1 } });
        child.send({ type: "message_end", message: assistantMessage("calling tool", { stopReason: "toolUse", usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, reasoning: 1 } }) });
        child.send({ type: "message_end", message: { role: "toolResult", toolCallId: "t", toolName: "bash", content: [], isError: false, timestamp: 1 } });
        child.send({ type: "message_end", message: assistantMessage("", { content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "final" }, { type: "toolCall", id: "c", name: "n", arguments: {} }], usage: { input: 4, output: 5, cacheRead: 6, cacheWrite: 7, totalTokens: 22, reasoning: 2 } }) });
        child.send({ type: "agent_settled", aborted: false });
      },
    });
    const status = await client.startRun({ input: "x" });
    expect(status.output).toBe("final");
    expect(status.usage).toEqual({
      input_tokens: 5,
      output_tokens: 7,
      cache_read_input_tokens: 6,
      cache_creation_input_tokens: 7,
      total_tokens: 25,
      reasoning_tokens: 3,
    });
  });

  it("maps provider failures, aborts, and unrecognized stop reasons", async () => {
    const scenarios: Array<[Record<string, unknown>, boolean, Record<string, unknown>]> = [
      [{ stopReason: "error", errorMessage: "rate limited", content: [] }, false, { status: "failed", error: "rate limited", errorDetails: { reason: "error" }, output: "" }],
      [{ stopReason: "error", content: [], rawStopReason: "overloaded" }, false, { status: "failed", error: "pi: run failed", errorDetails: { reason: "overloaded" } }],
      [{ stopReason: "aborted", content: [] }, false, { status: "cancelled", output: "" }],
      [{ stopReason: "length" }, false, { status: "completed", output: "partial" }],
      [{ stopReason: "deferred" }, false, { status: "failed", error: "pi: run settled with stop reason deferred", errorDetails: { reason: "deferred" } }],
      [{ stopReason: "stop" }, true, { status: "cancelled" }],
    ];
    for (const [overrides, aborted, expected] of scenarios) {
      const { client } = setup({
        onPrompt: (child, command) => {
          child.respond(command, { disposition: "started" });
          child.send({ type: "message_end", message: assistantMessage("partial", overrides) });
          child.send({ type: "agent_settled", aborted });
        },
      });
      await expect(client.startRun({ input: "x" })).resolves.toMatchObject(expected);
    }
  });

  it("fails a settled run without an assistant message", async () => {
    const { client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "agent_settled", aborted: false });
      },
    });
    await expect(client.startRun({ input: "x" })).resolves.toEqual({
      run_id: "session-1",
      status: "failed",
      error: "pi: run settled without an assistant message",
    });
  });

  it("completes a prompt that an extension command handled without a run", async () => {
    const { pi, client } = setup({
      onPrompt: (child, command) => child.respond(command, { disposition: "handled" }),
    });
    await expect(client.startRun({ input: "/reload" })).resolves.toEqual({ run_id: "session-1", status: "completed" });
    expect(pi.children[0]?.commands.map((command) => command.type)).toEqual(["get_state", "prompt"]);
  });

  it("rejects prompt failures, queued prompts, and malformed state", async () => {
    const rejected = setup({ onPrompt: (child, command) => child.reject(command, "No model selected") });
    await expect(rejected.client.startRun({ input: "x" })).rejects.toMatchObject({
      message: "pi: prompt failed: No model selected",
      code: ApiClientErrorCode.RequestFailed,
    });
    await expect(rejected.client.getRun("session-1")).resolves.toMatchObject({ status: "unknown" });

    const queued = setup({ onPrompt: (child, command) => child.respond(command, { disposition: "queued" }) });
    await expect(queued.client.startRun({ input: "x" })).rejects.toMatchObject({ code: ApiClientErrorCode.ProtocolMismatch });

    const busy = setup({ onGetState: (child, command) => child.respond(command, { sessionId: "s", isStreaming: true }) });
    await expect(busy.client.startRun({ input: "x" })).rejects.toThrow(/must not already be streaming/);

    const noSession = setup({ onGetState: (child, command) => child.respond(command, {}) });
    await expect(noSession.client.startRun({ input: "x" })).rejects.toThrow(/sessionId must be a nonblank string/);
  });

  it("rejects when the process exits or fails before the run settles", async () => {
    const exited = setup({ onGetState: (child) => child.exit(1) });
    const error = await exited.client.startRun({ input: "x" }).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "TransportError", message: "pi: RPC process exited with 1" });
    expect(getTransportErrorMetadata(error)).toMatchObject({ kind: "stdio", phase: "close", code: 1 });

    const crashed = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.fail();
      },
    });
    await expect(crashed.client.startRun({ input: "x" })).rejects.toThrow("pi: RPC process failed to start or crashed");

    const clean = setup({ onPrompt: (child, command) => {
      child.respond(command, { disposition: "started" });
      child.exit(0);
    } });
    await expect(clean.client.startRun({ input: "x" })).rejects.toThrow("pi: RPC process exited");
  });

  it("treats non-JSON-Lines stdout and malformed records as protocol failures", async () => {
    const garbage = setup({ onGetState: (child) => child.raw("not json\n") });
    await expect(garbage.client.startRun({ input: "x" })).rejects.toMatchObject({
      code: ApiClientErrorCode.ProtocolMismatch,
      message: expect.stringMatching(/stdout is not valid JSON Lines/),
    });
    expect(garbage.pi.children[0]?.killed).toBe(true);

    const untyped = setup({ onGetState: (child) => child.send({ id: "cavi-1" }) });
    await expect(untyped.client.startRun({ input: "x" })).rejects.toThrow(/record type must be a nonblank string/);

    const parse = setup({ onGetState: (child) => child.send({ type: "response", command: "parse", success: false, error: "bad" }) });
    await expect(parse.client.startRun({ input: "x" })).rejects.toThrow(/uncorrelated parse response: bad/);

    const mismatch = setup({ onGetState: (child, command) => child.send({ id: command.id, type: "response", command: "prompt", success: true }) });
    await expect(mismatch.client.startRun({ input: "x" })).rejects.toThrow(/response to get_state reported command prompt/);

    const badMessage = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "message_end", message: assistantMessage("x", { provider: "" }) });
      },
    });
    await expect(badMessage.client.startRun({ input: "x" })).rejects.toThrow(/assistant message provider/);

    const badSettle = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "agent_settled" });
      },
    });
    await expect(badSettle.client.startRun({ input: "x" })).rejects.toThrow(/agent_settled aborted must be a boolean/);
  });

  it("times out an unanswered command and an overlong run", async () => {
    const silent = setup({ onGetState: () => undefined }, { defaultTimeoutMs: 20 });
    await expect(silent.client.startRun({ input: "x" })).rejects.toMatchObject({
      code: ApiClientErrorCode.Timeout,
      message: "pi: get_state response timed out after 20ms",
    });

    const slow = setup({
      onPrompt: (child, command) => child.respond(command, { disposition: "started" }),
    }, { runTimeoutMs: 20 });
    await expect(slow.client.startRun({ input: "x" })).rejects.toMatchObject({
      code: ApiClientErrorCode.Timeout,
      message: "pi: run exceeded 20ms",
    });
    const child = slow.pi.children[0]!;
    expect(child.commands.map((command) => command.type)).toEqual(["get_state", "prompt", "abort"]);
    await expect(slow.client.getRun("session-1")).resolves.toEqual({ run_id: "session-1", status: "cancelled" });
  });

  it("declines extension dialogs and ignores fire-and-forget UI requests", async () => {
    const { pi, client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "extension_ui_request", id: "ui-1", method: "select", title: "Allow?", options: ["Yes", "No"] });
        child.send({ type: "extension_ui_request", id: "ui-2", method: "notify", message: "hi" });
        child.send({ type: "extension_ui_request", id: "ui-3", method: "confirm", title: "Sure?", message: "" });
        completeRun(child);
      },
    });
    await client.startRun({ input: "x" });
    const responses = pi.children[0]!.commands.filter((command) => command.type === "extension_ui_response");
    expect(responses).toEqual([
      { type: "extension_ui_response", id: "ui-1", cancelled: true },
      { type: "extension_ui_response", id: "ui-3", cancelled: true },
    ]);
  });

  it("forwards stderr to onStderr", async () => {
    const chunks: string[] = [];
    const { client } = setup({
      onGetState: (child, command) => {
        child.writeStderr("warming up\n");
        child.respond(command, { sessionId: "s1" });
      },
    }, { onStderr: (chunk) => chunks.push(new TextDecoder().decode(chunk)) });
    await client.startRun({ input: "x" });
    expect(chunks).toEqual(["warming up\n"]);
  });

  it("returns dry runs without spawning and validates requests first", async () => {
    const { pi, client } = setup({}, { defaultModel: "faux/scripted" });
    await expect(client.startRun({ input: "x", dryRun: true })).resolves.toMatchObject({
      status: "dry_run",
      model: "faux/scripted",
    });
    await expect(client.startRun({ input: [{ role: "user", content: "x" }] })).rejects.toThrow(/message-array input/);
    expect(pi.spawns).toHaveLength(0);
  });
});

describe("PiRpcClient.streamRun", () => {
  it("streams deltas and tool calls and ends with the settled status", async () => {
    const { client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "agent_start" });
        child.send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan" } });
        child.send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Run" } });
        child.send({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "ls" } });
        child.send({ type: "tool_execution_end", toolCallId: "call_1", toolName: "bash", result: { content: [{ type: "text", text: "a\n" }] }, isError: false, durationMs: 4 });
        child.send({ type: "tool_execution_start", toolCallId: "call_2", toolName: "edit", args: {} });
        child.send({ type: "tool_execution_end", toolCallId: "call_2", toolName: "edit", result: { content: [{ type: "text", text: "Blocked" }] }, isError: true });
        child.send({ type: "message_end", message: assistantMessage("Done") });
        child.send({ type: "agent_settled", aborted: false });
      },
    });
    const sink = collect();
    await client.streamRun({ input: "x" }, sink.handlers);

    expect(sink.errors).toEqual([]);
    expect(sink.completed).toBe(1);
    expect(sink.events).toEqual([
      { event: "message.delta", runId: "session-1", delta: "Run" },
      { event: "tool.call.started", runId: "session-1", toolCall: { id: "call_1", name: "bash", status: "running", input: "{\"command\":\"ls\"}" } },
      { event: "tool.call.completed", runId: "session-1", toolCall: { id: "call_1", name: "bash", status: "completed", output: "a\n", durationMs: 4 } },
      { event: "tool.call.started", runId: "session-1", toolCall: { id: "call_2", name: "edit", status: "running", input: "{}" } },
      { event: "tool.call.failed", runId: "session-1", toolCall: { id: "call_2", name: "edit", status: "failed", error: "Blocked" } },
      {
        event: "run.completed",
        runId: "session-1",
        output: "Done",
        usage: expect.objectContaining({ inputTokens: 10, outputTokens: 5, totalTokens: 18 }),
      },
    ]);
    await expect(client.getRun("session-1")).resolves.toMatchObject({ status: "completed", output: "Done" });
  });

  it("emits run.failed and run.cancelled terminal events", async () => {
    const failed = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "message_end", message: assistantMessage("", { stopReason: "error", errorMessage: "boom" }) });
        child.send({ type: "agent_settled", aborted: false });
      },
    });
    const failedSink = collect();
    await failed.client.streamRun({ input: "x" }, failedSink.handlers);
    expect(failedSink.events.at(-1)).toEqual({ event: "run.failed", runId: "session-1", error: "boom", errorDetails: { reason: "error" } });

    const cancelled = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "agent_settled", aborted: true });
      },
    });
    const cancelledSink = collect();
    await cancelled.client.streamRun({ input: "x" }, cancelledSink.handlers);
    expect(cancelledSink.events).toEqual([{ event: "run.cancelled", runId: "session-1" }]);
    expect(cancelledSink.completed).toBe(1);
  });

  it("cancels an in-flight run through cancelRun", async () => {
    let release!: () => void;
    const prompted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pi, client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        release();
      },
    });
    const sink = collect();
    const streaming = client.streamRun({ input: "x" }, sink.handlers);
    await prompted;
    await expect(client.getRun("session-1")).resolves.toEqual({ run_id: "session-1", status: "running" });
    await expect(client.cancelRun("session-1")).resolves.toEqual({ status: "cancelled" });
    await streaming;
    expect(sink.events).toEqual([{ event: "run.cancelled", runId: "session-1" }]);
    expect(pi.children[0]!.commands.map((command) => command.type)).toEqual(["get_state", "prompt", "abort"]);
    await expect(client.getRun("session-1")).resolves.toEqual({ run_id: "session-1", status: "cancelled" });
    await expect(client.cancelRun("session-1")).resolves.toEqual({ status: "cancelled" });
  });

  it("settles silently on caller abort and aborts the Pi run", async () => {
    const controller = new AbortController();
    const { pi, client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" } });
        queueMicrotask(() => controller.abort());
      },
    });
    const sink = collect();
    await client.streamRun({ input: "x" }, sink.handlers, { signal: controller.signal });
    expect(sink.events).toEqual([{ event: "message.delta", runId: "session-1", delta: "partial" }]);
    expect(sink.errors).toEqual([]);
    expect(sink.completed).toBe(0);
    await vi.waitFor(() => expect(pi.children[0]!.killed).toBe(true));
    expect(pi.children[0]!.commands.map((command) => command.type)).toContain("abort");
    await expect(client.getRun("session-1")).resolves.toEqual({ run_id: "session-1", status: "cancelled" });

    const already = new AbortController();
    already.abort();
    await client.streamRun({ input: "x" }, sink.handlers, { signal: already.signal });
    expect(pi.spawns).toHaveLength(1);
  });

  it("reports process failures through onError, or throws without one", async () => {
    const options: FakePiOptions = {
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.exit(3);
      },
    };
    const reported = setup(options);
    const sink = collect();
    await reported.client.streamRun({ input: "x" }, sink.handlers);
    expect(sink.events).toEqual([]);
    expect(sink.completed).toBe(0);
    expect(sink.errors).toHaveLength(1);
    expect(sink.errors[0]).toMatchObject({ message: "pi: RPC process exited with 3" });

    const thrown = setup(options);
    await expect(thrown.client.streamRun({ input: "x" }, { onEvent: () => undefined })).rejects.toThrow(
      "pi: RPC process exited with 3",
    );
  });

  it("reports malformed non-terminal events without ending the stream", async () => {
    const { client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        child.send({ type: "tool_execution_start", toolName: "bash" });
        completeRun(child, "ok");
      },
    });
    const sink = collect();
    await client.streamRun({ input: "x" }, sink.handlers);
    expect(sink.errors).toHaveLength(1);
    expect(isNonTerminalStreamError(sink.errors[0])).toBe(true);
    expect(sink.events.map((event) => event.event)).toEqual(["message.delta", "run.completed"]);
  });

  it("propagates a throwing event handler and closes the process", async () => {
    const { pi, client } = setup();
    const failure = new Error("handler broke");
    const onError = vi.fn();
    await expect(client.streamRun({ input: "x" }, {
      onEvent: () => {
        throw failure;
      },
      onError,
    })).rejects.toBe(failure);
    expect(onError).not.toHaveBeenCalled();
    expect(pi.children[0]!.killed).toBe(true);
  });

  it("emits a dry-run event without spawning", async () => {
    const { pi, client } = setup();
    const sink = collect();
    await client.streamRun({ input: "x", dryRun: true }, sink.handlers);
    expect(sink.events).toEqual([expect.objectContaining({ event: "run.completed", status: "dry_run" })]);
    expect(sink.completed).toBe(1);
    expect(pi.spawns).toHaveLength(0);
  });
});

describe("PiRpcClient lifecycle", () => {
  it("reports unknown runs honestly and validates run IDs", async () => {
    const { client } = setup();
    await expect(client.getRun("foreign")).resolves.toMatchObject({ run_id: "foreign", status: "unknown" });
    await expect(client.cancelRun("foreign")).resolves.toEqual({ status: "unknown" });
    await expect(client.getRun(" ")).rejects.toMatchObject({ code: ApiClientErrorCode.ValidationFailed });
    await expect(client.cancelRun("")).rejects.toMatchObject({ code: ApiClientErrorCode.ValidationFailed });
  });

  it("runs concurrently in isolated processes", async () => {
    const { pi, client } = setup({ sessionIds: ["a", "b"] });
    const [first, second] = await Promise.all([
      client.startRun({ input: "one" }),
      client.startRun({ input: "two" }),
    ]);
    expect([first.run_id, second.run_id].sort()).toEqual(["a", "b"]);
    expect(pi.children).toHaveLength(2);
  });

  it("rejects a session ID already held by an active run", async () => {
    let release!: () => void;
    const prompted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client } = setup({
      sessionIds: ["same", "same"],
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        release();
      },
    });
    const first = client.startRun({ input: "x" });
    await prompted;
    await expect(client.startRun({ input: "y" })).rejects.toThrow(/session same is already in use/);
    await client.cancelRun("same");
    await expect(first).resolves.toMatchObject({ status: "cancelled" });
  });

  it("dispose aborts in-flight runs and refuses new runs", async () => {
    let release!: () => void;
    const prompted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pi, client } = setup({
      onPrompt: (child, command) => {
        child.respond(command, { disposition: "started" });
        release();
      },
    });
    const running = client.startRun({ input: "x" });
    await prompted;
    await client.dispose();
    await expect(running).resolves.toMatchObject({ status: "cancelled" });
    expect(pi.children[0]!.killed).toBe(true);
    await expect(client.startRun({ input: "x" })).rejects.toThrow("pi: client is disposed");
    await expect(client.streamRun({ input: "x" }, { onEvent: () => undefined })).rejects.toThrow("pi: client is disposed");
    await client.dispose();
  });
});
