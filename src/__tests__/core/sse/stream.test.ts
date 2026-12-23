import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  combineAbortSignals,
  consumeSseStream,
  drainSseMessages,
  isSseContentType,
  parseSseBlock,
  takeNextSseBlock,
} from "../../../core/sse";

function streamFromText(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function streamInChunks(text: string, chunkBytes: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.length) controller.close();
      else {
        const chunk = bytes.subarray(offset, offset + chunkBytes);
        offset += chunk.length;
        controller.enqueue(chunk);
      }
    },
  });
}

describe("core SSE stream helpers", () => {
  it("settles a pre-aborted stream without reading and releases its body", async () => {
    const controller = new AbortController();
    controller.abort();
    const cancel = vi.fn();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { source = c; }, cancel });
    const onMessage = vi.fn();
    const pending = consumeSseStream(body, controller.signal, onMessage);
    try {
      expect(await Promise.race([pending.then(() => true), new Promise<false>(r => setTimeout(() => r(false), 50))])).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(onMessage).not.toHaveBeenCalled();
      expect(body.locked).toBe(false);
    } finally {
      if (!cancel.mock.calls.length) source.close();
      await pending;
    }
  });

  it("parses SSE blocks with comments, named events, ids, retry, and multi-line data", () => {
    expect(
      parseSseBlock(": heartbeat\nevent: run.delta\nid: evt-1\nretry: 2500\ndata: {\"a\":1}\ndata: {\"b\":2}"),
    ).toEqual({
      event: "run.delta",
      id: "evt-1",
      retry: 2500,
      data: "{\"a\":1}\n{\"b\":2}",
    });
    expect(parseSseBlock(": heartbeat")).toBeNull();
  });

  it("takes complete SSE blocks and leaves incomplete buffers intact", () => {
    expect(takeNextSseBlock("data: one\n\nrest")).toEqual({
      block: "data: one",
      rest: "rest",
    });
    expect(takeNextSseBlock("data: one\r\n\r\nrest")).toEqual({
      block: "data: one",
      rest: "rest",
    });
    expect(takeNextSseBlock("data: partial")).toBeNull();
  });

  it("drains complete messages from an SSE buffer", () => {
    const seen: string[] = [];
    const rest = drainSseMessages("data: one\n\ndata: two\n\npartial", (message) => {
      seen.push(message.data);
    });

    expect(seen).toEqual(["one", "two"]);
    expect(rest).toBe("partial");
  });

  it("consumes a readable SSE stream and emits trailing data", async () => {
    const seen: string[] = [];

    await consumeSseStream(
      streamFromText("data: one\n\ndata: two"),
      new AbortController().signal,
      (message) => {
        seen.push(message.data);
      },
    );

    expect(seen).toEqual(["one", "two"]);
  });

  it("recognizes split CRLF, LF and UTF-8 sequences", async () => {
    const events: string[] = [];
    await consumeSseStream(
      streamInChunks("data: café\r\n\r\ndata: 🌱\n\ndata: last", 1),
      new AbortController().signal,
      ({ data }) => events.push(data),
    );
    expect(events).toEqual(["café", "🌱", "last"]);
  });

  it.each([128, 256])("reads a %i KiB event in small fragments", async (sizeKiB) => {
    const payload = "a".repeat(sizeKiB * 1024);
    const events: string[] = [];
    await consumeSseStream(
      streamInChunks(`data: ${payload}\n\ndata: done\n\n`, 16),
      new AbortController().signal,
      ({ data }) => events.push(data),
    );
    expect(events).toEqual([payload, "done"]);
  });

  it("rejects an incomplete SSE event that exceeds the configured buffer limit", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${"a".repeat(16)}`));
        controller.enqueue(new TextEncoder().encode("b".repeat(16)));
      },
      cancel,
    });
    const onMessage = vi.fn();

    await expect(consumeSseStream(
      body,
      new AbortController().signal,
      onMessage,
      { maxBufferBytes: 24 },
    )).rejects.toThrow("SSE buffer exceeds the configured size limit");
    expect(onMessage).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("validates the buffer limit before locking the response body", async () => {
    const body = streamFromText("data: ready\n\n");

    await expect(consumeSseStream(
      body,
      new AbortController().signal,
      () => undefined,
      { maxBufferBytes: 0 },
    )).rejects.toThrow("maxBufferBytes must be a positive safe integer");
    expect(body.locked).toBe(false);
  });

  it("combines abort signals", () => {
    const left = new AbortController();
    const right = new AbortController();
    const signal = combineAbortSignals(left.signal, right.signal);
    const listener = vi.fn();
    signal.addEventListener("abort", listener);

    right.abort();

    expect(signal.aborted).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("removes both source listeners after either signal aborts", () => {
    const left = new AbortController();
    const right = new AbortController();

    combineAbortSignals(left.signal, right.signal);
    expect(getEventListeners(left.signal, "abort")).toHaveLength(1);
    expect(getEventListeners(right.signal, "abort")).toHaveLength(1);

    right.abort();

    expect(getEventListeners(left.signal, "abort")).toHaveLength(0);
    expect(getEventListeners(right.signal, "abort")).toHaveLength(0);
  });

  it("returns the same complete messages from buffered and streamed input", async () => {
    const text = "data: one\n\ndata: two\r\n\r\ndata: leftover";
    const buffered: string[] = [];
    const streamed: string[] = [];
    const rest = drainSseMessages(text, (message) => buffered.push(message.data));
    await consumeSseStream(streamFromText(text), new AbortController().signal, (message) => {
      streamed.push(message.data);
    });
    expect(buffered).toEqual(["one", "two"]);
    expect(streamed).toEqual(["one", "two", "leftover"]);
    expect(rest).toBe("data: leftover");
  });

  it("recognizes SSE content types", () => {
    expect(isSseContentType("text/event-stream")).toBe(true);
    expect(isSseContentType("text/event-stream; charset=utf-8")).toBe(true);
    expect(isSseContentType("application/json")).toBe(false);
    expect(isSseContentType(null)).toBe(false);
  });
});
