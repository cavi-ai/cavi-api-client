import {
  RUN_STREAM_EVENT_NAMES,
  type RunStreamEvent,
  type RunStreamToolCall,
} from "../../core/runtime/run-stream.js";
import { isRecord, piProtocolError } from "./protocol.js";
import { readPiText, type PiRpcRecord } from "./response.js";

function requiredString(record: Record<string, unknown>, key: string, context: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw piProtocolError(`${context} ${key} must be a nonblank string`);
  }
  return value;
}

function serializeArgs(args: unknown): string | undefined {
  if (args === undefined) return undefined;
  try {
    return JSON.stringify(args);
  } catch {
    return undefined;
  }
}

function resultText(result: unknown): string | undefined {
  if (!isRecord(result) || result.content === undefined) return undefined;
  return readPiText(result.content);
}

/**
 * Translate one non-terminal Pi session event to the canonical run-stream
 * union. Text deltas and tool executions map; every other event (thinking,
 * tool-call argument streaming, queue, compaction, retry) returns `null`.
 * Terminal events are produced from `agent_settled` by the client, which owns
 * the run's accumulated state.
 */
export function translatePiEvent(record: PiRpcRecord, runId: string): RunStreamEvent | null {
  switch (record.type) {
    case "message_update": {
      const update = record.assistantMessageEvent;
      if (!isRecord(update)) throw piProtocolError("message_update assistantMessageEvent must be a record");
      if (update.type !== "text_delta") return null;
      if (typeof update.delta !== "string") throw piProtocolError("text_delta delta must be a string");
      return update.delta
        ? { event: RUN_STREAM_EVENT_NAMES.MESSAGE_DELTA, runId, delta: update.delta }
        : null;
    }
    case "tool_execution_start": {
      const toolCall: RunStreamToolCall = {
        id: requiredString(record, "toolCallId", record.type),
        name: requiredString(record, "toolName", record.type),
        status: "running",
      };
      const input = serializeArgs(record.args);
      if (input !== undefined) toolCall.input = input;
      return { event: RUN_STREAM_EVENT_NAMES.TOOL_CALL_STARTED, runId, toolCall };
    }
    case "tool_execution_end": {
      if (typeof record.isError !== "boolean") {
        throw piProtocolError("tool_execution_end isError must be a boolean");
      }
      const failed = record.isError;
      const toolCall: RunStreamToolCall = {
        id: requiredString(record, "toolCallId", record.type),
        name: requiredString(record, "toolName", record.type),
        status: failed ? "failed" : "completed",
      };
      const text = resultText(record.result);
      if (text !== undefined) {
        if (failed) toolCall.error = text;
        else toolCall.output = text;
      }
      if (typeof record.durationMs === "number" && Number.isFinite(record.durationMs)) {
        toolCall.durationMs = record.durationMs;
      }
      return {
        event: failed ? RUN_STREAM_EVENT_NAMES.TOOL_CALL_FAILED : RUN_STREAM_EVENT_NAMES.TOOL_CALL_COMPLETED,
        runId,
        toolCall,
      };
    }
    default:
      return null;
  }
}
