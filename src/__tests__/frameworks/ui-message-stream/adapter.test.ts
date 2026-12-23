import { describe, expect, it } from "vitest";
import {
  createUiMessageStreamAdapter,
  encodeUiMessageStreamChunk,
  UI_MESSAGE_STREAM_DONE,
} from "../../../frameworks/ui-message-stream/adapter.js";
import { RUN_STREAM_EVENT_NAMES } from "../../../core/runtime/run-stream.js";

describe("createUiMessageStreamAdapter", () => {
  it("maps deltas and a completed terminal into UI stream chunks", () => {
    const adapter = createUiMessageStreamAdapter({ messageId: "msg_1", textId: "text_1" });
    const chunks = [
      ...adapter.push({ event: RUN_STREAM_EVENT_NAMES.MESSAGE_DELTA, runId: "run-1", delta: "he" }),
      ...adapter.push({ event: RUN_STREAM_EVENT_NAMES.MESSAGE_DELTA, runId: "run-1", delta: "llo" }),
      ...adapter.push({ event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED, runId: "run-1", output: "hello" }),
    ];
    expect(chunks).toEqual([
      { type: "start", messageId: "msg_1" },
      { type: "text-start", id: "text_1" },
      { type: "text-delta", id: "text_1", delta: "he" },
      { type: "text-delta", id: "text_1", delta: "llo" },
      { type: "text-end", id: "text_1" },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(encodeUiMessageStreamChunk(chunks[2]!)).toBe(
      'data: {"type":"text-delta","id":"text_1","delta":"he"}\n\n',
    );
    expect(UI_MESSAGE_STREAM_DONE).toBe("data: [DONE]\n\n");
  });

  it("uses an explicit terminal snapshot when no deltas arrived", () => {
    const adapter = createUiMessageStreamAdapter({ messageId: "msg_2" });
    expect(adapter.push({
      event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED,
      runId: "run-2",
      output: "",
    })).toEqual([
      { type: "start", messageId: "msg_2" },
      { type: "text-start", id: "msg_2" },
      { type: "text-delta", id: "msg_2", delta: "" },
      { type: "text-end", id: "msg_2" },
      { type: "finish", finishReason: "stop" },
    ]);
  });

  it("uses run-specific default IDs and appends the unseen terminal suffix", () => {
    const first = createUiMessageStreamAdapter();
    const second = createUiMessageStreamAdapter();
    expect(first.push({ event: "message.delta", runId: "run-1", delta: "hello" })).toEqual([
      { type: "start", messageId: "run-1" },
      { type: "text-start", id: "run-1" },
      { type: "text-delta", id: "run-1", delta: "hello" },
    ]);
    expect(first.push({ event: "run.completed", runId: "run-1", output: "hello!" })).toEqual([
      { type: "text-delta", id: "run-1", delta: "!" },
      { type: "text-end", id: "run-1" },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(second.push({ event: "run.completed", runId: "run-2" })[0]).toEqual({
      type: "start", messageId: "run-2",
    });
  });

  it("emits the authoritative snapshot when buffered text was revised", () => {
    const adapter = createUiMessageStreamAdapter({ bufferText: true });
    expect(adapter.push({ event: "message.delta", runId: "run-1", delta: "hello" })).toEqual([]);
    expect(adapter.push({ event: "run.completed", runId: "run-1", output: "goodbye" })).toEqual([
      { type: "start", messageId: "run-1" },
      { type: "text-start", id: "run-1" },
      { type: "text-delta", id: "run-1", delta: "goodbye" },
      { type: "text-end", id: "run-1" },
      { type: "finish", finishReason: "stop" },
    ]);
  });

  it("reports a conflicting completion after live text", () => {
    const adapter = createUiMessageStreamAdapter();
    adapter.push({ event: "message.delta", runId: "run-1", delta: "hello" });
    expect(adapter.push({ event: "run.completed", runId: "run-1", output: "goodbye" })).toEqual([
      { type: "text-end", id: "run-1" },
      { type: "error", errorText: "Completed output differs from streamed text" },
      { type: "finish", finishReason: "error" },
    ]);
  });
});
