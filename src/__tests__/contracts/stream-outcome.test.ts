import { describe, expect, it, vi } from "vitest";
import { settleStreamCall } from "../../contracts/stream-outcome.js";
import { RUN_STREAM_EVENT_NAMES } from "../../core/runtime/run-stream.js";
import type { RuntimeClient } from "../../core/runtime/client.js";

const runtime: RuntimeClient = {
  getRuntimeCapabilities: async () => ({ providerKind: "test", supports: { streaming: true } }),
  startRun: async () => ({ run_id: "run-1", status: "started" }),
  cancelRun: vi.fn(async () => ({ status: "cancelled" })),
};

describe("settleStreamCall", () => {
  it("reports a terminal outcome on a clean stream", async () => {
    const result = await settleStreamCall({
      call: "client.streamRun()",
      runtime,
      handlers: { onEvent: () => undefined },
      cancelOnAbort: true,
      stream: async (handlers) => {
        handlers.onEvent({ event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED, runId: "run-1" });
      },
    });
    expect(result).toEqual({
      ok: true,
      source: "live",
      data: { runId: "run-1", outcome: "completed" },
    });
  });

  it("maps caller abort to a request-aborted gap and requests cancel", async () => {
    const controller = new AbortController();
    const cancelRun = vi.fn(async () => ({ status: "cancelled" }));
    const result = await settleStreamCall({
      call: "client.streamRun()",
      runtime: { ...runtime, cancelRun },
      handlers: { onEvent: () => undefined },
      streamOptions: { signal: controller.signal },
      cancelOnAbort: true,
      stream: async (handlers) => {
        handlers.onEvent({ event: RUN_STREAM_EVENT_NAMES.MESSAGE_DELTA, runId: "run-abort", delta: "x" });
        controller.abort();
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.gap.reason).toBe("request-aborted");
    expect(result.gap.note).toContain("cancel requested for run run-abort");
    expect(cancelRun).toHaveBeenCalledWith("run-abort");
  });

  it("does not cancel when abort only stops local observation", async () => {
    const controller = new AbortController();
    const cancelRun = vi.fn(async () => ({ status: "cancelled" }));
    const result = await settleStreamCall({
      call: "client.attachRun()",
      runtime: { ...runtime, cancelRun },
      handlers: { onEvent: () => undefined },
      streamOptions: { signal: controller.signal },
      cancelOnAbort: false,
      initialRunId: "run-keep",
      stream: async () => {
        controller.abort();
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.gap.reason).toBe("request-aborted");
    expect(result.gap.note).toContain("local observation stopped");
    expect(cancelRun).not.toHaveBeenCalled();
  });
});
