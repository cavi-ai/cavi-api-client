import { describe, expect, it } from "vitest";
import { translatePiEvent } from "../../../providers/pi/stream.js";

describe("translatePiEvent", () => {
  it("maps text deltas and skips other assistant updates", () => {
    expect(translatePiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hi" } }, "r"))
      .toEqual({ event: "message.delta", runId: "r", delta: "hi" });
    expect(translatePiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "" } }, "r")).toBeNull();
    for (const type of ["start", "text_start", "text_end", "thinking_delta", "toolcall_start", "toolcall_delta", "toolcall_end"]) {
      expect(translatePiEvent({ type: "message_update", assistantMessageEvent: { type, delta: "x" } }, "r")).toBeNull();
    }
    expect(() => translatePiEvent({ type: "message_update" }, "r")).toThrow(/assistantMessageEvent/);
    expect(() => translatePiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta" } }, "r")).toThrow(/delta/);
  });

  it("maps tool execution lifecycles", () => {
    expect(translatePiEvent({ type: "tool_execution_start", toolCallId: "c", toolName: "read" }, "r")).toEqual({
      event: "tool.call.started",
      runId: "r",
      toolCall: { id: "c", name: "read", status: "running" },
    });
    expect(translatePiEvent({ type: "tool_execution_end", toolCallId: "c", toolName: "read", isError: false }, "r")).toEqual({
      event: "tool.call.completed",
      runId: "r",
      toolCall: { id: "c", name: "read", status: "completed" },
    });
    expect(translatePiEvent({
      type: "tool_execution_end",
      toolCallId: "c",
      toolName: "bash",
      result: { content: [{ type: "text", text: "exit 1" }] },
      isError: true,
      durationMs: 7,
    }, "r")).toEqual({
      event: "tool.call.failed",
      runId: "r",
      toolCall: { id: "c", name: "bash", status: "failed", error: "exit 1", durationMs: 7 },
    });
    expect(() => translatePiEvent({ type: "tool_execution_start", toolName: "x" }, "r")).toThrow(/toolCallId/);
    expect(() => translatePiEvent({ type: "tool_execution_end", toolCallId: "c", toolName: "x" }, "r")).toThrow(/isError/);
  });

  it("ignores lifecycle, queue, compaction, and retry events", () => {
    for (const type of [
      "agent_start", "agent_end", "agent_settled", "turn_start", "turn_end", "message_start", "message_end",
      "tool_execution_update", "queue_update", "compaction_start", "compaction_end", "auto_retry_start",
      "auto_retry_end", "extension_error", "future_event",
    ]) {
      expect(translatePiEvent({ type }, "r")).toBeNull();
    }
  });
});
