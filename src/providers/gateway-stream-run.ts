import type { RuntimeClient, RuntimeRunStartBody } from "../core/runtime/client.js";
import {
  isNonTerminalStreamError,
  RUN_STREAM_EVENT_NAMES,
  type RunEventStreamHandlers,
  type RunEventStreamProvider,
  type RunEventStreamSubscription,
} from "../core/runtime/run-stream.js";
import { CapabilityCallRejected } from "../contracts/capability-result.js";
import { ApiClientError, ApiClientErrorCode, ApiClientErrorType, toError } from "../core/errors.js";

const TERMINAL_EVENTS: ReadonlySet<string> = new Set([
  RUN_STREAM_EVENT_NAMES.RUN_COMPLETED,
  RUN_STREAM_EVENT_NAMES.RUN_FAILED,
  RUN_STREAM_EVENT_NAMES.RUN_CANCELLED,
]);

export type GatewayStreamRunBridge = (
  body: RuntimeRunStartBody,
  handlers: RunEventStreamHandlers,
  options?: {
    signal?: AbortSignal;
    /** Invoked with the run id as soon as `startRun` returns (before events). */
    onRunId?: (runId: string) => void;
  },
) => Promise<void>;

/**
 * The gateway half of the unified `streamRun`: start the run through the
 * gateway runtime, subscribe to its run-event stream, forward canonical
 * events, and settle on the terminal lifecycle event or onComplete.
 * `run.failed` is a lifecycle event. A throw from the consumer's `onEvent`
 * rejects the bridge and disposes the subscription.
 *
 * `onError` is treated as TERMINAL by default (matching the SSE provider's
 * contract: onError and onComplete are mutually exclusive and either ends the
 * stream), so a mid-stream transport failure rejects the bridge for the facade
 * to classify. The ONE exception is an error tagged
 * `markNonTerminalStreamError` (per-frame protocol errors from the
 * control-plane→run-stream adapter): those are forwarded to `handlers.onError`
 * for observability but do NOT settle the stream.
 *
 * `handlers.onComplete` fires exactly once (a local once-guard) on the FIRST of
 * a terminal run event or the provider's own onComplete — so handler-driven
 * consumers always get an end-of-stream signal even when the provider disposes
 * before emitting its natural onComplete (the Hermes SSE case). onError does
 * not fire onComplete (they are mutually exclusive).
 *
 * The bridge has NO internal timeout — a silent contract-violating provider
 * (one that emits neither a terminal event, onComplete, nor onError) hangs
 * until the caller's AbortSignal fires.
 */
export function createGatewayStreamRun(params: {
  runtime: RuntimeClient;
  createProvider: (body: RuntimeRunStartBody, runId: string) => RunEventStreamProvider;
  /** Validate the body before the run starts; throw CapabilityCallRejected to refuse. */
  validate?: (body: RuntimeRunStartBody) => void;
}): GatewayStreamRunBridge {
  return async (body, handlers, options) => {
    // An already-aborted call must not start a run or open a subscription. The
    // bridge treats abort as a resolve (documented abort-settles-ok), so settle
    // silently: no validate, no startRun, no provider connect (I1). A signal
    // that aborts LATER (during startRun / after subscribe) is handled by the
    // onAbort listener and the post-subscribe aborted check below.
    if (options?.signal?.aborted) return;
    params.validate?.(body);
    const status = await params.runtime.startRun(body);
    const runId = status.run_id;
    // Report the run id up front so an abort landing before the first event can
    // still issue a best-effort cancel.
    options?.onRunId?.(runId);
    const provider = params.createProvider(body, runId);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let completeFired = false;
      let subscription: RunEventStreamSubscription | null = null;
      // Fire the consumer's onComplete at most once, whether the end-of-stream
      // arrives as a terminal event or the provider's own onComplete.
      const fireComplete = (): void => {
        // Once (completeFired) and never after settle. onComplete and
        // onError/abort are mutually exclusive: a terminal event fires
        // fireComplete BEFORE finish (settled still false), but a provider's
        // own onComplete arriving AFTER an error/abort settle is dropped.
        if (settled || completeFired) return;
        completeFired = true;
        handlers.onComplete?.();
      };
      const finish = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        options?.signal?.removeEventListener("abort", onAbort);
        void subscription?.dispose();
        if (error === undefined) resolve();
        else reject(toError(error));
      };
      const onAbort = (): void => finish();
      options?.signal?.addEventListener("abort", onAbort, { once: true });

      provider
        .subscribe(
          { runId, ...(options?.signal ? { signal: options.signal } : {}) },
          {
            onEvent: (event) => {
              // Drop everything after settle: a terminal frame racing an
              // abort/error settle must not forward or fire onComplete (I2).
              if (settled) return;
              try {
                handlers.onEvent(event);
              } catch (error) {
                finish(toError(error));
                return;
              }
              if (TERMINAL_EVENTS.has(event.event)) {
                fireComplete();
                finish();
              }
            },
            onError: (error) => {
              if (settled) return;
              handlers.onError?.(error);
              // Per-frame protocol errors are observability-only; only a
              // terminal error settles (and rejects) the bridge.
              if (isNonTerminalStreamError(error)) return;
              finish(error ?? new ApiClientError("stream transport error", {
                type: ApiClientErrorType.Transport,
                code: ApiClientErrorCode.TransportUnavailable,
              }));
            },
            onComplete: () => {
              fireComplete();
              finish();
            },
          },
        )
        .then((sub) => {
          subscription = sub;
          if (settled) void sub.dispose();
        }, finish);

      // A signal already aborted before subscribe was wired won't fire the
      // listener (listeners added to an aborted signal never run), so settle
      // explicitly — the `.then` above disposes the subscription once it lands.
      if (options?.signal?.aborted) finish();
    });
  };
}

/**
 * Hermes SSE requires a session key header; the universal body carries it via
 * the gateway superset fields. Missing key is a caller mistake, named before
 * any request happens.
 */
export function requireGatewaySessionKey(body: RuntimeRunStartBody): string {
  const gatewayBody = body as {
    sessionKey?: string;
    session_key?: string;
    session_id?: string;
  };
  const sessionKey = (
    gatewayBody.sessionKey ??
    gatewayBody.session_key ??
    gatewayBody.session_id ??
    ""
  ).trim();
  if (!sessionKey) {
    throw new CapabilityCallRejected(
      "Hermes streaming requires sessionKey (or session_key/session_id) on the run body",
      400,
    );
  }
  return sessionKey;
}
