import { ApiClientError, ApiClientErrorCode } from "../errors.js";

/** Yield trimmed non-empty JSONL lines with their physical line numbers. */
export async function* iterateJsonlLines(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<{ line: string; lineNumber: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let lineNumber = 0;
  let done = false;
  try {
    while (!done) {
      signal?.throwIfAborted();
      const { value, done: atEnd } = await reader.read();
      done = atEnd;
      buffer += decoder.decode(value, { stream: !done });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        lineNumber += 1;
        signal?.throwIfAborted();
        if (line) yield { line, lineNumber };
        newline = buffer.indexOf("\n");
      }
    }
    const trailing = buffer.trim();
    signal?.throwIfAborted();
    if (trailing) yield { line: trailing, lineNumber: lineNumber + 1 };
  } finally {
    if (!done) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function parseJsonlObject(line: string, lineNumber: number, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (cause) {
    throw new ApiClientError(`${label}: invalid batch JSONL at line ${lineNumber}`, {
      code: ApiClientErrorCode.InvalidJson,
      cause,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ApiClientError(`${label}: invalid batch JSONL at line ${lineNumber}`, {
      code: ApiClientErrorCode.InvalidJson,
    });
  }
  return parsed as Record<string, unknown>;
}
