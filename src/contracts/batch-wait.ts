import { ApiClientError, ApiClientErrorCode, ApiClientErrorType } from "../core/errors.js";
import { protocolError } from "../core/error-factories.js";
import type { ContractGap } from "../core/gateway/envelope/types.js";
import type { RuntimeBatchStatus } from "../core/runtime/batch.js";
import type { CapabilityClient } from "./capability-client.js";
import type { RunWaitOptions } from "./run-wait.js";

export type BatchWaitOptions = RunWaitOptions;

/** Every stopped wait retains its last observed batch and retrieval attempt count. */
export type BatchWaitResult =
  | {
    reason: "ready" | "failed" | "poll-limit" | "timeout" | "aborted";
    batch: RuntimeBatchStatus;
    polls: number;
  }
  | { reason: "gap"; batch: RuntimeBatchStatus; polls: number; gap: ContractGap };

const MAX_TIMER_MS = 2 ** 31 - 1;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

function observeOrStop<T>(
  request: Promise<T>,
  signal: AbortSignal,
): Promise<{ stopped: true } | { stopped: false; value: T }> {
  return new Promise((resolve, reject) => {
    function stop() {
      signal.removeEventListener("abort", stop);
      resolve({ stopped: true });
    }
    signal.addEventListener("abort", stop, { once: true });
    request.then((value) => {
      signal.removeEventListener("abort", stop);
      resolve({ stopped: false, value });
    }, (error) => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
    if (signal.aborted) stop();
  });
}

function batchWaitOutcome(batch: RuntimeBatchStatus): "ready" | "failed" | undefined {
  if (batch.resultsAvailable === true) return "ready";
  if (batch.status === "failed") return "failed";
}

/**
 * Wait until an existing batch reports `resultsAvailable` or fails without
 * results. Local abort and timeout do not cancel the batch, submit work, or
 * dispose the client.
 * An observation for a different batch id is a protocol error.
 */
export async function waitForBatch(
  client: Pick<CapabilityClient, "getBatch">,
  initialBatch: RuntimeBatchStatus,
  options: BatchWaitOptions = {},
): Promise<BatchWaitResult> {
  const { maxPolls = 60, pollIntervalMs = 1_000, maxWaitMs = 60_000, signal } = options;
  if (!Number.isSafeInteger(maxPolls) || maxPolls < 0 ||
      !Number.isInteger(pollIntervalMs) || pollIntervalMs < 0 || pollIntervalMs > MAX_TIMER_MS ||
      !Number.isInteger(maxWaitMs) || maxWaitMs < 0 || maxWaitMs > MAX_TIMER_MS) {
    throw new ApiClientError("Use a non-negative safe poll count and integer timer budgets up to 2,147,483,647 ms.", {
      type: ApiClientErrorType.Validation, code: ApiClientErrorCode.InvalidRequest,
    });
  }
  const initialOutcome = batchWaitOutcome(initialBatch);
  if (initialOutcome) return { reason: initialOutcome, batch: initialBatch, polls: 0 };
  if (signal?.aborted) return { reason: "aborted", batch: initialBatch, polls: 0 };
  if (maxPolls === 0) return { reason: "poll-limit", batch: initialBatch, polls: 0 };
  if (maxWaitMs === 0) return { reason: "timeout", batch: initialBatch, polls: 0 };

  const batchId = initialBatch.batch_id;
  let batch = initialBatch;
  let polls = 0;
  let interruption: "aborted" | "timeout" | undefined;
  const controller = new AbortController();
  function interrupt(reason: "aborted" | "timeout") {
    if (controller.signal.aborted) return;
    interruption = reason;
    controller.abort();
  }
  const callerAbort = () => interrupt("aborted");
  signal?.addEventListener("abort", callerAbort, { once: true });
  const deadline = setTimeout(() => interrupt("timeout"), maxWaitMs);
  try {
    if (signal?.aborted) callerAbort();
    while (true) {
      if (controller.signal.aborted) return { reason: interruption ?? "aborted", batch, polls };
      const outcome = batchWaitOutcome(batch);
      if (outcome) return { reason: outcome, batch, polls };
      if (polls >= maxPolls) return { reason: "poll-limit", batch, polls };
      await pause(pollIntervalMs, controller.signal);
      if (controller.signal.aborted) return { reason: interruption ?? "aborted", batch, polls };
      polls += 1;
      const observation = await observeOrStop(client.getBatch(batchId), controller.signal);
      if (observation.stopped) return { reason: interruption ?? "aborted", batch, polls };
      if (!observation.value.ok) return { reason: "gap", batch, polls, gap: observation.value.gap };
      if (observation.value.data.batch_id !== batchId) {
        throw protocolError(ApiClientErrorType.Transport, "getBatch returned a different batch ID than requested");
      }
      batch = observation.value.data;
    }
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", callerAbort);
  }
}
