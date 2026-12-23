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
    await expect(lines.next()).resolves.toEqual({
      value: { line: '{"custom_id":"a"}', lineNumber: 1 },
      done: false,
    });
    release();
    await expect(lines.next()).resolves.toEqual({
      value: { line: '{"custom_id":"b"}', lineNumber: 2 },
      done: false,
    });
    await expect(lines.next()).resolves.toMatchObject({ done: true });
  });

  it("rejects a malformed object", () => {
    expect(() => parseJsonlObject("{bad", 1, "codex-responses")).toThrowError(
      expect.objectContaining({ code: ApiClientErrorCode.InvalidJson }),
    );
  });

  it("joins a trailing line split across chunks and counts blank lines", async () => {
    const rows = [];
    for await (const row of iterateJsonlLines(streamFrom(['\n{"a":', '1}']))) {
      rows.push(row);
    }
    expect(rows).toEqual([{ line: '{"a":1}', lineNumber: 2 }]);
  });
});
