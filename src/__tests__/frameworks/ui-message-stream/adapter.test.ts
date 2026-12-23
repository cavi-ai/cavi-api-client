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
});
