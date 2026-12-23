import {
  RUN_STREAM_EVENT_NAMES,
  type RunStreamEvent,
} from "../../core/runtime/run-stream.js";

export type UiMessageStreamFinishReason = "stop" | "error" | "interrupted" | "other";

export type UiMessageStreamChunk =
  | { type: "start"; messageId: string }
  | { type: "text-start"; id: string }
  | { type: "text-delta"; id: string; delta: string }
  | { type: "text-end"; id: string }
  | { type: "error"; errorText: string }
  | { type: "abort"; reason?: string }
  | { type: "finish"; finishReason: UiMessageStreamFinishReason };

export type UiMessageStreamAdapterOptions = {
  messageId?: string;
  textId?: string;
};

export type UiMessageStreamAdapter = {
  push(event: RunStreamEvent): UiMessageStreamChunk[];
  /** Close an unfinished text block and emit `finish` if no terminal event arrived. */
  finish(): UiMessageStreamChunk[];
};

/**
 * Convert canonical run-stream events into UI message stream chunks.
 * The adapter is optional and does not change `CapabilityClient.streamRun`.
 */
export function createUiMessageStreamAdapter(
  options: UiMessageStreamAdapterOptions = {},
): UiMessageStreamAdapter {
  const messageId = options.messageId?.trim() || "msg";
  const textId = options.textId?.trim() || messageId;
  let started = false;
  let textStarted = false;
  let sawDelta = false;
  let closed = false;

  const ensureStart = (chunks: UiMessageStreamChunk[]): void => {
    if (started) return;
    started = true;
    chunks.push({ type: "start", messageId });
  };

  const ensureText = (chunks: UiMessageStreamChunk[]): void => {
    ensureStart(chunks);
    if (textStarted) return;
    textStarted = true;
    chunks.push({ type: "text-start", id: textId });
  };

  const closeText = (chunks: UiMessageStreamChunk[]): void => {
    if (!textStarted) return;
    chunks.push({ type: "text-end", id: textId });
    textStarted = false;
  };

  return {
    push(event) {
      if (closed) return [];
      const chunks: UiMessageStreamChunk[] = [];
      if (event.event === RUN_STREAM_EVENT_NAMES.MESSAGE_DELTA) {
        ensureText(chunks);
        sawDelta = true;
        chunks.push({ type: "text-delta", id: textId, delta: event.delta });
        return chunks;
      }
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_COMPLETED) {
        ensureStart(chunks);
        if (!sawDelta && event.output !== undefined) {
          ensureText(chunks);
          chunks.push({ type: "text-delta", id: textId, delta: event.output });
        }
        closeText(chunks);
        chunks.push({ type: "finish", finishReason: "stop" });
        closed = true;
        return chunks;
      }
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_FAILED) {
        ensureStart(chunks);
        closeText(chunks);
        chunks.push({ type: "error", errorText: event.error });
        chunks.push({ type: "finish", finishReason: "error" });
        closed = true;
        return chunks;
      }
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_CANCELLED) {
        ensureStart(chunks);
        closeText(chunks);
        chunks.push({ type: "abort", ...(event.reason ? { reason: event.reason } : {}) });
        chunks.push({ type: "finish", finishReason: "interrupted" });
        closed = true;
        return chunks;
      }
      return chunks;
    },
    finish() {
      if (closed) return [];
      const chunks: UiMessageStreamChunk[] = [];
      ensureStart(chunks);
      closeText(chunks);
      chunks.push({ type: "finish", finishReason: "other" });
      closed = true;
      return chunks;
    },
  };
}

/** Encode one UI message stream chunk as an SSE `data:` frame. */
export function encodeUiMessageStreamChunk(chunk: UiMessageStreamChunk): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

export const UI_MESSAGE_STREAM_DONE = "data: [DONE]\n\n";
