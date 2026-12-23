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
  /** Wait for completion when the provider can revise earlier text. */
  bufferText?: boolean;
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
  let messageId = options.messageId?.trim() || "";
  let textId = options.textId?.trim() || "";
  const bufferText = options.bufferText ?? false;
  let started = false;
  let textStarted = false;
  let deltas: string | undefined;
  let closed = false;

  const ensureStart = (chunks: UiMessageStreamChunk[]): void => {
    if (started) return;
    messageId ||= globalThis.crypto.randomUUID();
    textId ||= messageId;
    started = true;
    chunks.push({ type: "start", messageId });
  };

  const emitText = (chunks: UiMessageStreamChunk[], delta: string): void => {
    ensureStart(chunks);
    if (!textStarted) {
      textStarted = true;
      chunks.push({ type: "text-start", id: textId });
    }
    chunks.push({ type: "text-delta", id: textId, delta });
  };

  const closeText = (chunks: UiMessageStreamChunk[]): void => {
    if (!textStarted) return;
    chunks.push({ type: "text-end", id: textId });
    textStarted = false;
  };

  const closePartialText = (chunks: UiMessageStreamChunk[]): void => {
    if (bufferText && deltas !== undefined) emitText(chunks, deltas);
    closeText(chunks);
  };

  return {
    push(event) {
      if (closed) return [];
      messageId ||= event.runId.trim();
      const chunks: UiMessageStreamChunk[] = [];
      if (event.event === RUN_STREAM_EVENT_NAMES.MESSAGE_DELTA) {
        deltas = (deltas ?? "") + event.delta;
        if (!bufferText) emitText(chunks, event.delta);
        return chunks;
      }
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_COMPLETED) {
        ensureStart(chunks);
        let finishReason: UiMessageStreamFinishReason = "stop";
        const output = event.output;
        if (bufferText || deltas === undefined) {
          const text = output ?? deltas;
          if (text !== undefined) emitText(chunks, text);
        } else if (output !== undefined && output !== deltas) {
          if (output.startsWith(deltas)) {
            emitText(chunks, output.slice(deltas.length));
          } else {
            finishReason = "error";
          }
        }
        closeText(chunks);
        if (finishReason === "error") {
          chunks.push({ type: "error", errorText: "Completed output differs from streamed text" });
        }
        chunks.push({ type: "finish", finishReason });
        closed = true;
        return chunks;
      }
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_FAILED) {
        ensureStart(chunks);
        closePartialText(chunks);
        chunks.push({ type: "error", errorText: event.error });
        chunks.push({ type: "finish", finishReason: "error" });
        closed = true;
        return chunks;
      }
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_CANCELLED) {
        ensureStart(chunks);
        closePartialText(chunks);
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
      closePartialText(chunks);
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
