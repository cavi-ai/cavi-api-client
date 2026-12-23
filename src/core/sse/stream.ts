import { combineAbortSignalsWithCleanup } from "./abort-signals.js";

export type SseMessage = {
  data: string;
  event?: string;
  id?: string;
  retry?: number;
};

export type SseMessageHandler = (message: SseMessage) => void;

export type SseStreamOptions = Readonly<{
  /** Maximum incomplete event buffer in UTF-8 bytes. Defaults to 16 MiB. */
  maxBufferBytes?: number;
}>;

const DEFAULT_MAX_SSE_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_DECODE_CHUNK_BYTES = 64 * 1024;

class SseBufferLimitError extends RangeError {
  readonly code = "sse-buffer-limit";
}

function resolveMaxBufferBytes(value: number | undefined): number {
  const limit = value ?? DEFAULT_MAX_SSE_BUFFER_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError("maxBufferBytes must be a positive safe integer");
  }
  return limit;
}

export function isSseContentType(contentType: string | null | undefined): boolean {
  return (contentType ?? "").toLowerCase().includes("text/event-stream");
}

export function parseSseBlock(block: string): SseMessage | null {
  const lines = block.split(/\r?\n/u);
  const dataLines: string[] = [];
  let event: string | undefined;
  let id: string | undefined;
  let retry: number | undefined;

  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    const field = separator >= 0 ? line.slice(0, separator) : line;
    const rawValue = separator >= 0 ? line.slice(separator + 1) : "";
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;

    if (field === "data") {
      dataLines.push(value);
    } else if (field === "event") {
      event = value;
    } else if (field === "id") {
      id = value;
    } else if (field === "retry") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) retry = parsed;
    }
  }

  if (dataLines.length === 0) return null;
  return {
    data: dataLines.join("\n"),
    ...(event !== undefined ? { event } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(retry !== undefined ? { retry } : {}),
  };
}

export function takeNextSseBlock(buffer: string): { block: string; rest: string } | null {
  const lfBoundary = buffer.indexOf("\n\n");
  const crlfBoundary = buffer.indexOf("\r\n\r\n");
  if (lfBoundary < 0 && crlfBoundary < 0) return null;
  if (crlfBoundary >= 0 && (lfBoundary < 0 || crlfBoundary < lfBoundary)) {
    return { block: buffer.slice(0, crlfBoundary), rest: buffer.slice(crlfBoundary + 4) };
  }
  return { block: buffer.slice(0, lfBoundary), rest: buffer.slice(lfBoundary + 2) };
}

type SseFramer = {
  push(text: string, onMessage: SseMessageHandler, signal?: AbortSignal): void;
  remainder(): string;
  bufferedBytes(): number;
};

function createSseFramer(maxBufferBytes: number, encoder: TextEncoder): SseFramer {
  const delimiter = /\r\n\r\n|\n\n/g;
  const delimiterPrefix = /(?:\r\n\r|\r\n|[\r\n])$/u;
  let carry = "";
  let fragments: string[] = [];
  let bufferedBytes = 0;
  const appendFragment = (fragment: string): void => {
    if (!fragment) return;
    fragments.push(fragment);
    bufferedBytes += encoder.encode(fragment).byteLength;
  };
  return {
    push(text, onMessage, signal) {
      const incoming = carry + text;
      let start = 0;
      delimiter.lastIndex = 0;
      for (let match = delimiter.exec(incoming); match; match = delimiter.exec(incoming)) {
        if (signal?.aborted) return;
        appendFragment(incoming.slice(start, match.index));
        if (bufferedBytes > maxBufferBytes) {
          throw new SseBufferLimitError("SSE buffer exceeds the configured size limit");
        }
        const message = parseSseBlock(fragments.join(""));
        fragments = [];
        bufferedBytes = 0;
        start = delimiter.lastIndex;
        if (message) onMessage(message);
      }
      const rest = incoming.slice(start);
      carry = delimiterPrefix.exec(rest.slice(-3))?.[0] ?? "";
      appendFragment(rest.slice(0, rest.length - carry.length));
      if (bufferedBytes + carry.length > maxBufferBytes) {
        throw new SseBufferLimitError("SSE buffer exceeds the configured size limit");
      }
    },
    remainder() {
      return fragments.join("") + carry;
    },
    bufferedBytes() {
      return bufferedBytes + carry.length;
    },
  };
}

export function drainSseMessages(
  buffer: string,
  onMessage: SseMessageHandler,
): string {
  const encoder = new TextEncoder();
  const framer = createSseFramer(Number.MAX_SAFE_INTEGER, encoder);
  framer.push(buffer, onMessage);
  return framer.remainder();
}

export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onMessage: SseMessageHandler,
  options: SseStreamOptions = {},
): Promise<void> {
  const maxBufferBytes = resolveMaxBufferBytes(options.maxBufferBytes);
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();
  const decodeChunkBytes = Math.min(maxBufferBytes, MAX_DECODE_CHUNK_BYTES);
  const framer = createSseFramer(maxBufferBytes, encoder);
  const appendDecoded = (decoded: string): void => {
    if (decoded.length === 0 || signal.aborted) return;
    framer.push(decoded, onMessage, signal);
  };
  const onAbort = (): void => {
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      // best effort
    }
  };
  signal.addEventListener("abort", onAbort);
  try {
    if (signal.aborted) onAbort();
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        appendDecoded(decoder.decode());
        break;
      }
      for (let offset = 0; offset < value.byteLength; offset += decodeChunkBytes) {
        if (signal.aborted) break;
        appendDecoded(decoder.decode(
          value.subarray(offset, Math.min(value.byteLength, offset + decodeChunkBytes)),
          { stream: true },
        ));
      }
    }
    if (!signal.aborted) {
      const trailing = parseSseBlock(framer.remainder());
      if (trailing) onMessage(trailing);
    }
  } catch (error) {
    try {
      void reader.cancel(error).catch(() => undefined);
    } catch {
      // Preserve the decode/handler failure that terminated the stream.
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

export function combineAbortSignals(a: AbortSignal, b: AbortSignal | undefined): AbortSignal {
  return combineAbortSignalsWithCleanup(a, b).signal;
}
