import type { RuntimeRunErrorDetails, RuntimeRunStatus } from "../../core/runtime/run.js";
import { normalizeRuntimeUsage } from "../../core/runtime/usage.js";
import { isRecord, piProtocolError } from "./protocol.js";

/** One stdout record: a command `response`, a session event, or an extension UI request. */
export type PiRpcRecord = { type: string; [key: string]: unknown };

/** A command response correlated by `id`. */
export type PiRpcResponse = {
  type: "response";
  id?: string;
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
};

/** What Pi did with a submitted prompt. */
export type PiPromptDisposition = "started" | "queued" | "handled";

/** Usage totals accumulated across every assistant message of one run. */
export type PiRunUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  total_tokens: number;
  reasoning_tokens?: number;
};

const USAGE_FIELDS: ReadonlyArray<[source: string, target: keyof PiRunUsage]> = [
  ["input", "input_tokens"],
  ["output", "output_tokens"],
  ["cacheRead", "cache_read_input_tokens"],
  ["cacheWrite", "cache_creation_input_tokens"],
  ["totalTokens", "total_tokens"],
];

const COMPLETED_STOP_REASONS = new Set(["stop", "length", "toolUse"]);

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Parse one decoded stdout value into a typed record. */
export function parsePiRecord(value: unknown): PiRpcRecord {
  if (!isRecord(value)) throw piProtocolError("stdout record must be a JSON object");
  if (typeof value.type !== "string" || !value.type.trim()) {
    throw piProtocolError("stdout record type must be a nonblank string");
  }
  if (value.type === "response") parsePiResponse(value);
  return value as PiRpcRecord;
}

/** Validate a `response` record's envelope. */
export function parsePiResponse(value: Record<string, unknown>): PiRpcResponse {
  if (value.id !== undefined && typeof value.id !== "string") {
    throw piProtocolError("response id must be a string when present");
  }
  if (typeof value.command !== "string" || !value.command.trim()) {
    throw piProtocolError("response command must be a nonblank string");
  }
  if (typeof value.success !== "boolean") {
    throw piProtocolError("response success must be a boolean");
  }
  if (value.success === false && (typeof value.error !== "string" || !value.error.trim())) {
    throw piProtocolError("failed response must include an error message");
  }
  return value as unknown as PiRpcResponse;
}

/** Read the session identifier from a `get_state` response; it becomes the run ID. */
export function parsePiSessionId(data: unknown): string {
  if (!isRecord(data)) throw piProtocolError("get_state data must be a record");
  const sessionId = data.sessionId;
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw piProtocolError("get_state sessionId must be a nonblank string");
  }
  if (data.isStreaming !== undefined && data.isStreaming !== false) {
    throw piProtocolError("a new RPC process must not already be streaming");
  }
  return sessionId;
}

/** Read the disposition from a `prompt` response. */
export function parsePiPromptDisposition(data: unknown): PiPromptDisposition {
  if (!isRecord(data)) throw piProtocolError("prompt data must be a record");
  const disposition = data.disposition;
  if (disposition !== "started" && disposition !== "queued" && disposition !== "handled") {
    throw piProtocolError("prompt disposition must be started, queued, or handled");
  }
  return disposition;
}

/** Read the `aborted` flag from an `agent_settled` event. */
export function parsePiSettledAborted(record: PiRpcRecord): boolean {
  if (typeof record.aborted !== "boolean") {
    throw piProtocolError("agent_settled aborted must be a boolean");
  }
  return record.aborted;
}

/** Concatenate the text blocks of a Pi content array; other block types are skipped. */
export function readPiText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) throw piProtocolError("message content must be a string or array");
  let text = "";
  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string") {
      throw piProtocolError("content blocks must be typed records");
    }
    if (block.type === "text") {
      if (typeof block.text !== "string") throw piProtocolError("text blocks must contain string text");
      text += block.text;
    }
  }
  return text;
}

type PiAssistantSnapshot = {
  provider: string;
  model: string;
  stopReason: string;
  output: string;
  errorMessage?: string;
  rawStopReason?: string;
};

function parseAssistantMessage(message: Record<string, unknown>): PiAssistantSnapshot {
  for (const key of ["provider", "model", "stopReason"] as const) {
    if (typeof message[key] !== "string" || !(message[key] as string).trim()) {
      throw piProtocolError(`assistant message ${key} must be a nonblank string`);
    }
  }
  const snapshot: PiAssistantSnapshot = {
    provider: message.provider as string,
    model: message.model as string,
    stopReason: message.stopReason as string,
    output: readPiText(message.content),
  };
  if (typeof message.errorMessage === "string" && message.errorMessage.trim()) {
    snapshot.errorMessage = message.errorMessage.trim();
  }
  if (typeof message.rawStopReason === "string" && message.rawStopReason.trim()) {
    snapshot.rawStopReason = message.rawStopReason;
  }
  return snapshot;
}

/**
 * Collect the authoritative `message_end` assistant messages of one run and
 * map the settled run to a universal status. Usage is summed across every
 * model call the run made; output is the final assistant message's text.
 */
export class PiRunAccumulator {
  private last?: PiAssistantSnapshot;
  private usage?: PiRunUsage;

  constructor(readonly runId: string) {}

  /** Observe one session event. Non-assistant `message_end` records are ignored. */
  observe(record: PiRpcRecord): void {
    if (record.type !== "message_end") return;
    const message = record.message;
    if (!isRecord(message)) throw piProtocolError("message_end message must be a record");
    if (message.role !== "assistant") return;
    this.last = parseAssistantMessage(message);
    this.addUsage(message.usage);
  }

  private addUsage(value: unknown): void {
    if (value === undefined) return;
    if (!isRecord(value)) throw piProtocolError("assistant usage must be a record");
    const usage: PiRunUsage = this.usage ?? {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      total_tokens: 0,
    };
    for (const [source, target] of USAGE_FIELDS) {
      const count = value[source];
      if (count === undefined) continue;
      if (!finiteNumber(count)) throw piProtocolError(`assistant usage.${source} must be numeric`);
      usage[target] = (usage[target] ?? 0) + count;
    }
    if (value.reasoning !== undefined) {
      if (!finiteNumber(value.reasoning)) throw piProtocolError("assistant usage.reasoning must be numeric");
      usage.reasoning_tokens = (usage.reasoning_tokens ?? 0) + value.reasoning;
    }
    this.usage = usage;
  }

  /** Status for a prompt Pi handled without starting a run (an extension command). */
  handled(): RuntimeRunStatus {
    return { run_id: this.runId, status: "completed" };
  }

  /** Status once Pi reports `agent_settled`. */
  settle(aborted: boolean): RuntimeRunStatus {
    const last = this.last;
    const base: RuntimeRunStatus = { run_id: this.runId, status: "completed" };
    if (last) {
      base.model = `${last.provider}/${last.model}`;
      base.output = last.output;
    }
    if (this.usage) {
      const usage = { ...this.usage } as Record<string, number>;
      base.usage = usage;
      const tokens = normalizeRuntimeUsage(usage, "pi");
      if (tokens) base.tokens = tokens;
    }

    if (aborted || last?.stopReason === "aborted") return { ...base, status: "cancelled" };
    if (!last) {
      return { ...base, status: "failed", error: "pi: run settled without an assistant message" };
    }
    if (COMPLETED_STOP_REASONS.has(last.stopReason)) return base;

    const errorDetails: RuntimeRunErrorDetails = { reason: last.rawStopReason ?? last.stopReason };
    const error = last.stopReason === "error"
      ? last.errorMessage ?? "pi: run failed"
      : `pi: run settled with stop reason ${last.stopReason}`;
    return { ...base, status: "failed", error, errorDetails };
  }
}
