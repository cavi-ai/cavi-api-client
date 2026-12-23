import { describe, expect, it, vi } from "vitest";
import { ApiClientError } from "../../core/errors.js";
import { createCapabilitySnapshot } from "../../contracts/capability-snapshot.js";
import { normalizeTeamManifest } from "../../contracts/team-manifest.js";
import type { ResolvedProviderCapabilities } from "../../contracts/capability-source.js";

const manifest = normalizeTeamManifest(null);

describe("createCapabilitySnapshot", () => {
  it("resolves once per generation and reports merged supports", async () => {
    const resolver = vi.fn(async () => ({
      providerKind: "test",
      supports: { runs: true },
      manifest,
    }));
    const snapshot = createCapabilitySnapshot({
      providerKind: "test",
      fallbackSupports: { runs: false, streaming: true },
      resolver,
    });
    await snapshot.ensureResolved();
    await snapshot.ensureResolved();
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(snapshot.currentSupports()).toEqual({ runs: true, streaming: true });
    expect(snapshot.getManifest()).toBe(manifest);
  });

  it("ignores a superseded resolver after refresh", async () => {
    let resolveOld!: (value: ResolvedProviderCapabilities) => void;
    const old = new Promise<ResolvedProviderCapabilities>((resolve) => {
      resolveOld = resolve;
    });
    const resolver = vi.fn()
      .mockImplementationOnce(() => old)
      .mockResolvedValueOnce({ providerKind: "test", supports: { runs: true }, manifest });
    const snapshot = createCapabilitySnapshot({
      providerKind: "test",
      fallbackSupports: { runs: false },
      resolver,
    });
    const first = snapshot.ensureResolved();
    await snapshot.refresh();
    resolveOld({ providerKind: "test", supports: { runs: false }, manifest });
    await first;
    expect(snapshot.currentSupports()).toEqual({ runs: true });
  });

  it("rethrows auth failures from the resolver", async () => {
    const snapshot = createCapabilitySnapshot({
      providerKind: "test",
      resolver: async () => {
        throw new ApiClientError("denied", { type: "auth", code: "auth_required" });
      },
    });
    await expect(snapshot.ensureResolved()).rejects.toMatchObject({ type: "auth" });
  });
});
