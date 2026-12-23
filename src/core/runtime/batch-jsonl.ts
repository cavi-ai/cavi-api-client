import { ApiClientError, ApiClientErrorCode } from "../errors.js";

/** Yield trimmed non-empty JSONL lines from a byte stream. */
export async function* iterateJsonlLines(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        return;
      }
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) yield line;
        newline = buffer.indexOf("\n");
      }
      if (done) break;
    }
    const trailing = buffer.trim();
    if (trailing) yield trailing;
  } finally {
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
