import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityResult, RuntimeBatchStatus } from "../../index.js";
import * as contracts from "../../contracts/index.js";
import * as root from "../../index.js";

const initial = Object.freeze({ batch_id: "batch-1", status: "in_progress" });
const live = (batch: RuntimeBatchStatus): CapabilityResult<RuntimeBatchStatus> => ({
  ok: true, source: "live", data: batch,
});

describe("waitForBatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(["completed", "failed"])("returns ready for a %s batch with results", async (status) => {
    const batch = Object.freeze({ batch_id: "batch-1", status, resultsAvailable: true });
    const getBatch = vi.fn();
    expect(await contracts.waitForBatch({ getBatch }, batch)).toEqual({
      reason: "ready", batch, polls: 0,
    });
    expect(getBatch).not.toHaveBeenCalled();
  });

  it("returns immediately for an initially failed batch without results", async () => {
    const batch = Object.freeze({ batch_id: "batch-1", status: "failed", resultsAvailable: false });
    const getBatch = vi.fn();
    expect(await contracts.waitForBatch({ getBatch }, batch, { maxPolls: 0 })).toEqual({
      reason: "failed", batch, polls: 0,
    });
    expect(getBatch).not.toHaveBeenCalled();
  });

  it("stops polling when a batch fails without results", async () => {
    const failed = Object.freeze({ batch_id: "batch-1", status: "failed", resultsAvailable: false });
    const getBatch = vi.fn().mockResolvedValue(live(failed));
    const pending = contracts.waitForBatch({ getBatch }, initial, { maxPolls: 2, pollIntervalMs: 10 });
    await vi.advanceTimersByTimeAsync(20);
    expect(await pending).toEqual({ reason: "failed", batch: failed, polls: 1 });
    expect(getBatch.mock.calls).toEqual([["batch-1"]]);
  });

  it("polls an in-progress batch until results are available", async () => {
    const ready = Object.freeze({
      batch_id: "batch-1", status: "completed", resultsAvailable: true,
    });
    const getBatch = vi.fn()
      .mockResolvedValueOnce(live({ batch_id: "batch-1", status: "in_progress" }))
      .mockResolvedValueOnce(live(ready));
    const pending = contracts.waitForBatch({ getBatch }, initial, { pollIntervalMs: 10 });
    await vi.advanceTimersByTimeAsync(20);
    expect(await pending).toEqual({ reason: "ready", batch: ready, polls: 2 });
    expect(getBatch.mock.calls).toEqual([["batch-1"], ["batch-1"]]);
  });

  it("keeps a terminal batch without results pending until the poll limit", async () => {
    const ended = Object.freeze({
      batch_id: "batch-1", status: "completed", resultsAvailable: false,
    });
    const getBatch = vi.fn().mockResolvedValue(live(ended));
    const pending = contracts.waitForBatch({ getBatch }, initial, { maxPolls: 2, pollIntervalMs: 10 });
    await vi.advanceTimersByTimeAsync(20);
    expect(await pending).toEqual({ reason: "poll-limit", batch: ended, polls: 2 });
  });

  it("rejects a status for a different batch id", async () => {
    const getBatch = vi.fn().mockResolvedValue(live({
      batch_id: "batch-9", status: "completed", resultsAvailable: true,
    }));
    const pending = contracts.waitForBatch({ getBatch }, initial, { pollIntervalMs: 1 });
    const assertion = expect(pending).rejects.toMatchObject({
      code: "protocol_mismatch",
      message: "getBatch returned a different batch ID than requested",
    });
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
  });

  it("exports the same helper from the root and contracts subpath", () => {
    expect(root.waitForBatch).toBe(contracts.waitForBatch);
  });
});
