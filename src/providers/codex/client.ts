import { combineAbortSignalsWithCleanup } from "../../core/sse/abort-signals.js";
import { ApiClientError, ApiClientErrorCode } from "../../core/errors.js";
import { BaseHttpApiClient } from "../../core/http/client.js";
import { bearerCredentials } from "../../core/http/credentials.js";
import { isHttpApiError } from "../../core/http/errors.js";
import type { HttpApiClientOptions, HttpApiTransport } from "../../core/http/types.js";
import type { RuntimeCapabilities } from "../../core/runtime/capabilities.js";
import type { RuntimeClient } from "../../core/runtime/client.js";
import { CODEX_RUNTIME_SUPPORT } from "./capabilities.js";
import type { RuntimeRunStartBody, RuntimeRunStatus } from "../../core/runtime/run.js";
import { buildDryRunStatus, buildDryRunStreamEvent } from "../../core/runtime/dry-run.js";
import {
  RUN_STREAM_EVENT_NAMES,
  type RunEventStreamHandlers,
} from "../../core/runtime/run-stream.js";
import { consumeSseStream } from "../../core/sse/index.js";
import {
  CODEX_API_BASE_URL,
  CODEX_API_ENDPOINTS,
  CODEX_DEFAULT_MODEL,
  codexBatchCancelPath,
  codexBatchPath,
  codexResponseCancelPath,
  codexResponsePath,
} from "./paths.js";
import {
  buildCodexResponseBody,
  mapOpenAIResponseToRunStatus,
  mapResponseStatus,
  type OpenAIResponse,
} from "./response.js";
import type {
  RuntimeBatchRequest,
  RuntimeBatchStatus,
  RuntimeBatchResult,
} from "../../core/runtime/batch.js";
import { CodexFilesClient } from "./files.js";
import { buildBatchInputJsonl, mapOpenAIBatch, mapOpenAIBatchResult, parseOpenAIBatchOutput } from "./batch.js";
import { iterateJsonlLines, parseJsonlObject } from "../../core/runtime/batch-jsonl.js";
import {
  mapOpenAIResponseStreamEvent,
  readOpenAIResponseRunId,
} from "./stream.js";

export { CODEX_API_BASE_URL, CODEX_API_ENDPOINTS, CODEX_DEFAULT_MODEL } from "./paths.js";

const BATCH_CREATE_REJECTIONS = new Set([400, 401, 403, 413, 415, 422]);

export type CodexApiClientOptions = {
  /** OpenAI API key. Keep this backend-owned; do not expose it to browsers/mobile clients. */
  apiKey: string;
  /** Default model when a run does not specify one. */
  defaultModel?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  onTrace?: HttpApiClientOptions["onTrace"];
  defaultTimeoutMs?: number;
  cache?: RequestCache;
  credentials?: RequestCredentials;
};


export class CodexApiClient extends BaseHttpApiClient implements RuntimeClient {
  readonly request: HttpApiTransport;
  private readonly defaultModel: string;
  private readonly files: CodexFilesClient;

  constructor(options: CodexApiClientOptions) {
    const apiKey = options.apiKey?.trim();
    if (!apiKey) {
      throw new ApiClientError("codex-responses: an api key is required", {
        code: ApiClientErrorCode.ValidationFailed,
      });
    }
    super("codex-responses", {
      baseUrl: options.baseUrl?.trim() || CODEX_API_BASE_URL,
      includePortalClientIdHeader: false,
      auth: { resolveHeaders: bearerCredentials(apiKey) },
      defaultTimeoutMs: options.defaultTimeoutMs,
      cache: options.cache,
      credentials: options.credentials,
      fetchImpl: options.fetchImpl,
      onTrace: options.onTrace,
    });
    this.request = this.createTransport();
    this.defaultModel = options.defaultModel?.trim() || CODEX_DEFAULT_MODEL;
    this.files = new CodexFilesClient(options);
  }

  async getRuntimeCapabilities(): Promise<RuntimeCapabilities> {
    return {
      providerKind: "codex-responses",
      protocolVersion: "responses-v1",
      auth: { type: "bearer", required: true },
      supports: CODEX_RUNTIME_SUPPORT,
    };
  }

  async startRun(body: RuntimeRunStartBody): Promise<RuntimeRunStatus> {
    const payload = buildCodexResponseBody(body, this.defaultModel, { background: true, store: true });
    if (body.dryRun) {
      return buildDryRunStatus(payload.model as string);
    }
    const response = await this.request<OpenAIResponse>(CODEX_API_ENDPOINTS.responses, {
      method: "POST",
      body: payload,
    });
    return mapOpenAIResponseToRunStatus(response);
  }

  async getRun(runId: string): Promise<RuntimeRunStatus> {
    const response = await this.request<OpenAIResponse>(codexResponsePath(runId), { method: "GET" });
    return mapOpenAIResponseToRunStatus(response);
  }

  async cancelRun(runId: string): Promise<{ status: string }> {
    const response = await this.request<OpenAIResponse>(codexResponseCancelPath(runId), { method: "POST" });
    return { status: mapResponseStatus(response.status) };
  }

  async submitBatch(requests: RuntimeBatchRequest[]): Promise<RuntimeBatchStatus> {
    const jsonl = buildBatchInputJsonl(requests, (body) =>
      buildCodexResponseBody(body, this.defaultModel, {}),
    );
    const inputFile = await this.files.uploadFile(jsonl, "batch");
    let raw: Record<string, unknown>;
    try {
      raw = await this.request<Record<string, unknown>>(CODEX_API_ENDPOINTS.batches, {
        method: "POST",
        body: {
          input_file_id: inputFile.id,
          endpoint: CODEX_API_ENDPOINTS.responses,
          completion_window: "24h",
        },
      });
    } catch (error) {
      // A timeout or server failure may occur after the batch was committed.
      if (isHttpApiError(error) && BATCH_CREATE_REJECTIONS.has(error.status) &&
          typeof inputFile.id === "string" && inputFile.id) {
        try {
          await this.files.deleteFile(inputFile.id);
        } catch {
          // Keep the create error. The file client traces HTTP cleanup failures.
        }
      }
      throw error;
    }
    return mapOpenAIBatch(raw);
  }

  async getBatch(batchId: string): Promise<RuntimeBatchStatus> {
    const raw = await this.request<Record<string, unknown>>(codexBatchPath(batchId));
    return mapOpenAIBatch(raw);
  }

  async cancelBatch(batchId: string): Promise<RuntimeBatchStatus> {
    const raw = await this.request<Record<string, unknown>>(codexBatchCancelPath(batchId), { method: "POST" });
    return mapOpenAIBatch(raw);
  }

  async getBatchResults(batchId: string): Promise<RuntimeBatchResult[]> {
    const raw = await this.request<Record<string, unknown>>(codexBatchPath(batchId));
    const outputFileId = typeof raw.output_file_id === "string" ? raw.output_file_id : undefined;
    const errorFileId = typeof raw.error_file_id === "string" ? raw.error_file_id : undefined;
    if (!outputFileId && !errorFileId) {
      throw new ApiClientError(
        `codex-responses: batch ${batchId} results are not available yet — poll getBatch until resultsAvailable is true`,
        { code: ApiClientErrorCode.EndpointNotFound },
      );
    }
    const results: RuntimeBatchResult[] = [];
    if (outputFileId) {
      results.push(
        ...parseOpenAIBatchOutput(
          await this.files.downloadFileContent(outputFileId),
          mapOpenAIResponseToRunStatus,
          { malformedLine: "throw" },
        ),
      );
    }
    if (errorFileId) {
      results.push(
        ...parseOpenAIBatchOutput(
          await this.files.downloadFileContent(errorFileId),
          mapOpenAIResponseToRunStatus,
          { malformedLine: "throw" },
        ),
      );
    }
    return results;
  }

  async iterateBatchResults(
    batchId: string,
    options?: { signal?: AbortSignal },
  ): Promise<AsyncIterable<RuntimeBatchResult>> {
    const signal = options?.signal;
    const raw = await this.request<Record<string, unknown>>(codexBatchPath(batchId), { signal });
    const outputFileId = typeof raw.output_file_id === "string" ? raw.output_file_id : undefined;
    const errorFileId = typeof raw.error_file_id === "string" ? raw.error_file_id : undefined;
    if (!outputFileId && !errorFileId) {
      throw new ApiClientError(
        `codex-responses: batch ${batchId} results are not available yet — poll getBatch until resultsAvailable is true`,
        { code: ApiClientErrorCode.EndpointNotFound },
      );
    }
    const files = this.files;
    return {
      async *[Symbol.asyncIterator]() {
        for (const fileId of [outputFileId, errorFileId]) {
          if (!fileId) continue;
          const body = await files.openFileContentStream(fileId, signal);
          for await (const { line, lineNumber } of iterateJsonlLines(body, signal)) {
            yield mapOpenAIBatchResult(
              parseJsonlObject(line, lineNumber, "codex-responses"),
              mapOpenAIResponseToRunStatus,
            );
          }
        }
      },
    };
  }

  async streamRun(
    body: RuntimeRunStartBody,
    handlers: RunEventStreamHandlers,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const payload = buildCodexResponseBody(body, this.defaultModel, {
      background: true,
      store: true,
      stream: true,
    });
    if (body.dryRun) {
      handlers.onEvent(buildDryRunStreamEvent(payload.model as string));
      handlers.onComplete?.();
      return;
    }

    const controller = new AbortController();
    const { signal, dispose } = combineAbortSignalsWithCleanup(controller.signal, options.signal);

    try {
      const response = await this.requestRaw(CODEX_API_ENDPOINTS.responses, {
        method: "POST",
        body: payload,
        signal,
      });
      if (!response.body) {
        throw new ApiClientError("codex-responses: streaming response had no body", {
          code: ApiClientErrorCode.RequestFailed,
        });
      }

      let runId = "";
      let terminalSeen = false;
      await consumeSseStream(response.body, signal, (sse) => {
        if (terminalSeen) return;
        const startId = readOpenAIResponseRunId(sse);
        if (startId) runId = startId;
        const event = mapOpenAIResponseStreamEvent(sse, runId);
        if (!event) return;
        terminalSeen = event.event === RUN_STREAM_EVENT_NAMES.RUN_COMPLETED ||
          event.event === RUN_STREAM_EVENT_NAMES.RUN_FAILED ||
          event.event === RUN_STREAM_EVENT_NAMES.RUN_CANCELLED;
        handlers.onEvent(event);
        if (terminalSeen) controller.abort();
      });
      if (options.signal?.aborted) return;
      if (!terminalSeen) {
        throw new ApiClientError("codex-responses: stream ended before a terminal event", {
          code: ApiClientErrorCode.TransportProtocolError,
        });
      }
      handlers.onComplete?.();
    } catch (error) {
      if (handlers.onError) handlers.onError(error);
      else throw error;
    } finally {
      dispose();
    }
  }

}
