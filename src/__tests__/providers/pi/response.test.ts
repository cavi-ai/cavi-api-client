import { describe, expect, it } from "vitest";
import { ApiClientErrorCode } from "../../../core/errors.js";
import {
  parsePiPromptDisposition,
  parsePiRecord,
  parsePiSessionId,
  parsePiSettledAborted,
  PiRunAccumulator,
  readPiText,
} from "../../../providers/pi/response.js";

describe("Pi response parsing", () => {
  it("validates record and response envelopes", () => {
    expect(parsePiRecord({ type: "agent_start" })).toEqual({ type: "agent_start" });
    expect(parsePiRecord({ id: "1", type: "response", command: "abort", success: true })).toMatchObject({ command: "abort" });
    for (const value of [
      null,
      [],
      { type: "" },
      { type: 1 },
      { type: "response", command: "", success: true },
      { type: "response", command: "x", success: "yes" },
      { type: "response", command: "x", success: false },
      { type: "response", id: 1, command: "x", success: true },
    ]) {
      expect(() => parsePiRecord(value), JSON.stringify(value)).toThrow(
        expect.objectContaining({ code: ApiClientErrorCode.ProtocolMismatch }),
      );
    }
  });

  it("reads the session ID, prompt disposition, and settled flag", () => {
    expect(parsePiSessionId({ sessionId: "01a2", isStreaming: false })).toBe("01a2");
    expect(parsePiSessionId({ sessionId: "01a2" })).toBe("01a2");
    expect(() => parsePiSessionId({ sessionId: " " })).toThrow(/sessionId/);
    expect(() => parsePiSessionId(null)).toThrow(/get_state data/);
    expect(() => parsePiSessionId({ sessionId: "a", isStreaming: true })).toThrow(/already be streaming/);
    for (const disposition of ["started", "queued", "handled"] as const) {
      expect(parsePiPromptDisposition({ disposition })).toBe(disposition);
    }
    expect(() => parsePiPromptDisposition({ disposition: "done" })).toThrow(/disposition/);
    expect(() => parsePiPromptDisposition(undefined)).toThrow(/prompt data/);
    expect(parsePiSettledAborted({ type: "agent_settled", aborted: true })).toBe(true);
    expect(() => parsePiSettledAborted({ type: "agent_settled", aborted: "no" })).toThrow(/aborted/);
  });

  it("reads text blocks and skips other content", () => {
    expect(readPiText("plain")).toBe("plain");
    expect(readPiText([
      { type: "thinking", thinking: "x" },
      { type: "text", text: "a" },
      { type: "toolCall", id: "c", name: "n", arguments: {} },
      { type: "text", text: "" },
      { type: "text", text: "b" },
    ])).toBe("ab");
    expect(() => readPiText(1)).toThrow(/content/);
    expect(() => readPiText([{ text: "x" }])).toThrow(/typed records/);
    expect(() => readPiText([{ type: "text", text: 1 }])).toThrow(/string text/);
  });
});

describe("PiRunAccumulator", () => {
  const message = (overrides: Record<string, unknown> = {}) => ({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "out" }],
      provider: "anthropic",
      model: "claude",
      stopReason: "stop",
      usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, totalTokens: 10 },
      ...overrides,
    },
  });

  it("ignores non-assistant and non-message_end records", () => {
    const run = new PiRunAccumulator("r");
    run.observe({ type: "message_start", message: { role: "assistant" } });
    run.observe({ type: "message_end", message: { role: "user", content: "x" } });
    run.observe({ type: "turn_end" });
    expect(run.settle(false)).toEqual({ run_id: "r", status: "failed", error: "pi: run settled without an assistant message" });
    expect(run.handled()).toEqual({ run_id: "r", status: "completed" });
  });

  it("accumulates usage and keeps the last assistant message", () => {
    const run = new PiRunAccumulator("r");
    run.observe(message({ content: [{ type: "text", text: "first" }] }));
    run.observe(message({ usage: { input: 1, output: 1 } }));
    run.observe(message({ usage: undefined }));
    expect(run.settle(false)).toMatchObject({
      status: "completed",
      model: "anthropic/claude",
      output: "out",
      usage: {
        input_tokens: 2,
        output_tokens: 3,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 4,
        total_tokens: 10,
      },
      tokens: { inputTokens: 2, outputTokens: 3, totalTokens: 10, cacheReadTokens: 3, cacheWriteTokens: 4 },
    });
  });

  it("rejects malformed assistant messages and usage", () => {
    const run = new PiRunAccumulator("r");
    expect(() => run.observe({ type: "message_end", message: null })).toThrow(/message_end message/);
    expect(() => run.observe(message({ model: 1 }))).toThrow(/model/);
    expect(() => run.observe(message({ stopReason: "" }))).toThrow(/stopReason/);
    expect(() => run.observe(message({ usage: [] }))).toThrow(/usage must be a record/);
    expect(() => run.observe(message({ usage: { input: "1" } }))).toThrow(/usage.input/);
    expect(() => run.observe(message({ usage: { reasoning: Number.POSITIVE_INFINITY } }))).toThrow(/usage.reasoning/);
  });
});
