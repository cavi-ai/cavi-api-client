import type {
  RuntimeBatchCounts,
  RuntimeBatchRequest,
  RuntimeBatchResult,
  RuntimeBatchStatus,
} from "../../core/runtime/batch.js";
import type { RuntimeRunStatus } from "../../core/runtime/run.js";
import { ApiClientError, ApiClientErrorCode } from "../../core/errors.js";
import { CODEX_API_ENDPOINTS } from "./paths.js";
import type { OpenAIResponse } from "./response.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Build the OpenAI Batch input file (JSONL). Each line targets the Responses endpoint. */
export function buildBatchInputJsonl(
  requests: RuntimeBatchRequest[],
  buildBody: (body: RuntimeBatchRequest["body"]) => Record<string, unknown>,
): string {
  return requests
    .map((request) =>
      JSON.stringify({
        custom_id: request.customId,
        method: "POST",
        url: CODEX_API_ENDPOINTS.responses,
        body: buildBody(request.body),
      }),
    )
    .join("\n");
}

const OPENAI_BATCH_STATUS: Record<string, RuntimeBatchStatus["status"]> = {
  validating: "in_progress",
  in_progress: "in_progress",
  finalizing: "in_progress",
  completed: "completed",
  failed: "failed",
  cancelling: "canceling",
  cancelled: "cancelled",
  expired: "expired",
};

/** Map an OpenAI Batch object to the canonical batch status. */
export function mapOpenAIBatch(raw: unknown): RuntimeBatchStatus {
  const record = isRecord(raw) ? raw : {};
  const rawStatus = typeof record.status === "string" ? record.status : "";
  const status = OPENAI_BATCH_STATUS[rawStatus] ?? "in_progress";

  const rc = isRecord(record.request_counts) ? record.request_counts : {};
  const counts: RuntimeBatchCounts = {};
  if (typeof rc.total === "number") counts.total = rc.total;
  if (typeof rc.completed === "number") counts.succeeded = rc.completed;
  if (typeof rc.failed === "number") counts.errored = rc.failed;

  const out: RuntimeBatchStatus = {
    batch_id: typeof record.id === "string" ? record.id : "",
    status,
    // A batch can end with only an error file (all requests failed), so results
    // are retrievable when EITHER the output or error file is present.
    resultsAvailable:
      typeof record.output_file_id === "string" || typeof record.error_file_id === "string",
  };
  if (Object.keys(counts).length) out.counts = counts;
  const created = record.created_at;
  if (typeof created === "number" || typeof created === "string") out.createdAt = created;
  const ended = record.completed_at ?? record.failed_at ?? record.expired_at ?? record.cancelled_at;
  if (typeof ended === "number" || typeof ended === "string") out.endedAt = ended;
  return out;
}

function errorMessage(value: unknown): string {
  if (isRecord(value)) {
    if (typeof value.message === "string") return value.message;
    const inner = value.error;
    if (isRecord(inner) && typeof inner.message === "string") return inner.message;
  }
  return "batch request errored";
}

export type ParseOpenAIBatchOutputOptions = {
  /**
   * `skip` preserves the historical low-level parser behavior. `throw` is used
   * by CodexApiClient for downloaded batch files so malformed JSONL cannot
   * silently hide missing request results.
   */
  malformedLine?: "skip" | "throw";
};

function handleMalformedLine(
  lineNumber: number,
  options: ParseOpenAIBatchOutputOptions,
  cause?: unknown,
): null {
  if (options.malformedLine === "throw") {
    throw new ApiClientError(
      `codex-responses: invalid batch JSONL at line ${lineNumber}`,
      {
        code: ApiClientErrorCode.InvalidJson,
        cause,
      },
    );
  }
  return null;
}

function parseJsonlRecord(
  line: string,
  lineNumber: number,
  options: ParseOpenAIBatchOutputOptions,
): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    return handleMalformedLine(lineNumber, options, error);
  }
  if (!isRecord(parsed)) {
    return handleMalformedLine(lineNumber, options);
  }
  return parsed;
}

/** Parse an OpenAI batch output/error file (JSONL) into canonical results. */
export function parseOpenAIBatchOutput(
  jsonlText: string,
  mapResponse: (response: OpenAIResponse) => RuntimeRunStatus,
  options: ParseOpenAIBatchOutputOptions = {},
): RuntimeBatchResult[] {
  const out: RuntimeBatchResult[] = [];
  let lineStart = 0;
  let lineNumber = 1;
  for (let index = 0; index <= jsonlText.length; index += 1) {
    if (index < jsonlText.length && jsonlText.charCodeAt(index) !== 10) {
      continue;
    }
    const trimmed = jsonlText.slice(lineStart, index).trim();
    lineStart = index + 1;
    const currentLineNumber = lineNumber;
    lineNumber += 1;
    if (!trimmed) continue;
    const parsed = parseJsonlRecord(trimmed, currentLineNumber, options);
    if (!parsed) continue;
    out.push(mapOpenAIBatchResult(parsed, mapResponse));
  }
  return out;
}

export function mapOpenAIBatchResult(
  parsed: Record<string, unknown>,
  mapResponse: (response: OpenAIResponse) => RuntimeRunStatus,
): RuntimeBatchResult {
  const customId = typeof parsed.custom_id === "string" ? parsed.custom_id : "";
  const response = isRecord(parsed.response) ? parsed.response : null;
  const statusCode = response?.status_code;
  if (parsed.error == null && typeof statusCode === "number" && statusCode >= 200 && statusCode < 300
    && isRecord(response?.body)) {
    return { customId, outcome: "succeeded", run: mapResponse(response.body as OpenAIResponse) };
  }
  return { customId, outcome: "errored", error: errorMessage(parsed.error ?? response?.body) };
}
