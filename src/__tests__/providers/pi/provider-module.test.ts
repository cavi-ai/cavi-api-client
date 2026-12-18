import { describe, expect, it } from "vitest";
import { createRuntimeClient } from "../../../core/runtime/providers/factory.js";
import { createRuntimeProviderRegistry } from "../../../core/runtime/providers/registry.js";
import type { RunStreamEvent } from "../../../core/runtime/run-stream.js";
import { createApiClient } from "../../../providers/create-api-client.js";
import { PiRpcClient } from "../../../providers/pi/client.js";
import { PI_RUNTIME_SUPPORT } from "../../../providers/pi/capabilities.js";
import { createPiProviderModule } from "../../../providers/pi/provider-module.js";
import { createFakePi } from "./fake-pi.js";

describe("createPiProviderModule", () => {
  it("declares the pi kind, alias, and derived capabilities", () => {
    const module = createPiProviderModule({ cwd: "/repo" });
    expect(module.kind).toBe("pi");
    expect(module.aliases).toEqual(["pi-coding-agent"]);
    expect(module.capabilities).toBe(PI_RUNTIME_SUPPORT);
    expect(module.createApiClient).toBe(module.createClient);
    expect(module.createClient()).toBeInstanceOf(PiRpcClient);
  });

  it("resolves through a registry by kind or alias and honors only the timeout option", async () => {
    const pi = createFakePi({ onGetState: () => undefined });
    const registry = createRuntimeProviderRegistry({
      modules: [createPiProviderModule({ cwd: "/repo", spawnImpl: pi.spawnImpl })],
    });
    expect(registry.resolveProvider("pi-coding-agent")?.kind).toBe("pi");
    const client = createRuntimeClient("pi", {
      registry,
      clientOptions: { baseUrl: "https://ignored.example", defaultTimeoutMs: 15 },
    });
    await expect(client.startRun({ input: "x" })).rejects.toThrow("pi: get_state response timed out after 15ms");
    expect(pi.spawns[0]?.cwd).toBe("/repo");
  });

  it("serves runs and streams through the createApiClient front door", async () => {
    const pi = createFakePi({ sessionIds: ["run-a", "run-b"] });
    const client = createApiClient("pi", {
      registry: createRuntimeProviderRegistry({
        modules: [createPiProviderModule({ cwd: "/repo", spawnImpl: pi.spawnImpl })],
      }),
    });
    try {
      await expect(client.startRun({ input: "x" })).resolves.toMatchObject({
        ok: true,
        data: { run_id: "run-a", status: "completed", output: "done" },
      });
      const events: RunStreamEvent[] = [];
      const streamed = await client.streamRun({ input: "y" }, { onEvent: (event) => events.push(event) });
      expect(streamed).toMatchObject({ ok: true, data: { runId: "run-b", outcome: "completed" } });
      expect(events.map((event) => event.event)).toEqual(["message.delta", "run.completed"]);
      await expect(client.getRun("run-a")).resolves.toMatchObject({ ok: true, data: { status: "completed" } });
    } finally {
      await client.dispose();
    }
  });
});
