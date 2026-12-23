import { describe, expect, it } from "vitest";
import { iterateJsonlLines, parseJsonlObject } from "../../../core/runtime/batch-jsonl.js";
import { ApiClientErrorCode } from "../../../core/errors.js";

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("iterateJsonlLines", () => {
  it("yields a complete line before the stream ends", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode('{"custom_id":"a"}\n'));
        await gate;
        controller.enqueue(encoder.encode('{"custom_id":"b"}\n'));
        controller.close();
      },
    });
    const lines = iterateJsonlLines(body);
    await expect(lines.next()).resolves.toEqual({ value: '{"custom_id":"a"}', done: false });
    release();
    await expect(lines.next()).resolves.toEqual({ value: '{"custom_id":"b"}', done: false });
  });

  it("rejects a malformed object", () => {
    expect(() => parseJsonlObject("{bad", 1, "codex-responses")).toThrowError(
      expect.objectContaining({ code: ApiClientErrorCode.InvalidJson }),
    );
  });

  it("joins a line split across chunks", async () => {
    const seen: string[] = [];
    for await (const line of iterateJsonlLines(streamFrom(['{"a":', '1}\n']))) {
      seen.push(line);
    }
    expect(seen).toEqual(['{"a":1}']);
  });
});
