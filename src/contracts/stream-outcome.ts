import { classifyCapabilityFailure, gapResult, liveResult, type CapabilityResult } from "./capability-result.js";
import { fallbackGap } from "../core/gateway/envelope/envelope.js";
import type { RuntimeClient } from "../core/runtime/client.js";
import type { RuntimeRunErrorDetails } from "../core/runtime/run.js";
import {
  isNonTerminalStreamError,
  RUN_STREAM_EVENT_NAMES,
  type RunEventStreamHandlers,
} from "../core/runtime/run-stream.js";
import type { RunStreamOutcome } from "./capability-client.js";

function isAbortError(error: unknown): boolean {
  return (error as { name?: unknown } | null | undefined)?.name === "AbortError";
}

export type StreamInvoke = (
  handlers: RunEventStreamHandlers,
  options?: { signal?: AbortSignal; onRunId?: (runId: string) => void },
) => Promise<void>;

/**
 * Observe a stream call, settle abort/error/terminal outcomes, and optionally
 * request a best-effort cancel. Attach uses `cancelOnAbort: false` so a local
 * unsubscribe does not cancel an existing run.
 */
export async function settleStreamCall(params: {
  call: string;
  runtime: RuntimeClient;
  handlers: RunEventStreamHandlers;
  stream: StreamInvoke;
  streamOptions?: { signal?: AbortSignal };
  cancelOnAbort: boolean;
  initialRunId?: string | null;
}): Promise<CapabilityResult<RunStreamOutcome>> {
  let runId: string | null = params.initialRunId ?? null;
  let outcome: RunStreamOutcome["outcome"] = null;
  let errorDetails: RuntimeRunErrorDetails | undefined;
  let sawError = false;
  let lastError: unknown;
  const wrapped: RunEventStreamHandlers = {
    onEvent: (event) => {
      if (runId === null && event.runId) runId = event.runId;
      if (event.event === RUN_STREAM_EVENT_NAMES.RUN_COMPLETED) {
        outcome = "completed";
        errorDetails = undefined;
      } else if (event.event === RUN_STREAM_EVENT_NAMES.RUN_FAILED) {
        outcome = "failed";
        errorDetails = event.errorDetails;
      } else if (event.event === RUN_STREAM_EVENT_NAMES.RUN_CANCELLED) {
        outcome = "cancelled";
        errorDetails = undefined;
      }
      params.handlers.onEvent(event);
    },
    onError: (error) => {
      if (!isNonTerminalStreamError(error)) {
        sawError = true;
        lastError = error;
      }
      params.handlers.onError?.(error);
    },
    onComplete: params.handlers.onComplete,
  };

  const abortedGap = async (): Promise<CapabilityResult<RunStreamOutcome>> => {
    let cancelNote: string;
    if (params.cancelOnAbort && runId !== null && params.runtime.cancelRun) {
      try {
        void params.runtime.cancelRun(runId).catch(() => undefined);
      } catch {
        // A synchronous cleanup failure must not prevent abort settlement.
      }
      cancelNote = `cancel requested for run ${runId}`;
    } else {
      cancelNote = params.cancelOnAbort
        ? "no cancel issued (run id unknown or cancelRun unsupported)"
        : "local observation stopped";
    }
    return gapResult(
      fallbackGap("capability:streaming", params.call, `${params.call} aborted: ${cancelNote}`, "request-aborted"),
    );
  };

  const streamInvokeOptions = {
    ...params.streamOptions,
    onRunId: (id: string) => {
      if (runId === null && id) runId = id;
    },
  };
  try {
    await params.stream(wrapped, streamInvokeOptions);
  } catch (error) {
    if (params.streamOptions?.signal?.aborted || isAbortError(error)) return abortedGap();
    return gapResult(
      classifyCapabilityFailure({
        error,
        area: "capability:streaming",
        expectedContract: params.call,
        call: params.call,
      }),
    );
  }
  if (params.streamOptions?.signal?.aborted) return abortedGap();
  if (outcome !== null || !sawError) {
    return liveResult({
      runId,
      outcome,
      ...(errorDetails ? { errorDetails } : {}),
    });
  }
  if (isAbortError(lastError)) return abortedGap();
  return gapResult(
    classifyCapabilityFailure({
      error: lastError,
      area: "capability:streaming",
      expectedContract: params.call,
      call: params.call,
    }),
  );
}
