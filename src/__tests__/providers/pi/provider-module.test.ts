import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRuntimeClient } from "../../../core/runtime/providers/factory.js";
import { createRuntimeProviderRegistry } from "../../../core/runtime/providers/registry.js";
import type { RunStreamEvent } from "../../../core/runtime/run-stream.js";
import type { StdioChildLike } from "../../../core/transport/node/stdio.js";
import { createApiClient } from "../../../providers/create-api-client.js";
import { PiRpcClient } from "../../../providers/pi/client.js";
import { PI_RUNTIME_SUPPORT } from "../../../providers/pi/capabilities.js";
import { createPiProviderModule } from "../../../providers/pi/provider-module.js";
import { createFakePi } from "./fake-pi.js";

const livePiCommand = process.env.CAVI_TEST_PI_COMMAND;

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

  it("disposes an active Pi run once through the facade and refuses new runs", async () => {
    let onPrompt!: () => void;
    const prompted = new Promise<void>((resolve) => { onPrompt = resolve; });
    const pi = createFakePi({
      onPrompt(child, command) {
        child.respond(command, { disposition: "started" });
        onPrompt();
      },
    });
    const client = createApiClient("pi", {
      registry: createRuntimeProviderRegistry({
        modules: [createPiProviderModule({ cwd: "/repo", spawnImpl: pi.spawnImpl })],
      }),
    });

    const running = client.startRun({ input: "hello" });
    await prompted;
    await Promise.all([client.dispose(), client.dispose()]);
    expect(pi.children[0]?.exited).toBe(true);
    await expect(running).resolves.toMatchObject({ ok: true, data: { status: "cancelled" } });
    expect(pi.children[0]?.commands.filter(({ type }) => type === "abort")).toHaveLength(1);
    await expect(client.startRun({ input: "hello again" })).rejects.toThrow("pi: client is disposed");
    expect(pi.spawns).toHaveLength(1);
  });

  it.skipIf(!livePiCommand)("awaits a real Pi child's exit during facade shutdown", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "api-client-pi-"));
    let markSpawned!: () => void;
    let rejectSpawn!: (error: Error) => void;
    const spawned = new Promise<void>((resolve, reject) => {
      markSpawned = resolve;
      rejectSpawn = reject;
    });
    let child: ReturnType<typeof spawn> | undefined;
    const client = createApiClient("pi", {
      registry: createRuntimeProviderRegistry({
        modules: [createPiProviderModule({
          cwd,
          command: livePiCommand,
          args: ["--offline", "--no-tools", "--no-extensions", "--no-mcp", "--no-context-files"],
          defaultTimeoutMs: 2_000,
          spawnImpl(command, args, options) {
            child = spawn(command, [...args], {
              cwd: options.cwd,
              env: { PATH: process.env.PATH, PI_CODING_AGENT_DIR: cwd },
              stdio: "pipe",
            });
            child.once("spawn", markSpawned);
            child.once("error", rejectSpawn);
            return child as unknown as StdioChildLike;
          },
        })],
      }),
    });

    const running = client.startRun({ input: "Shutdown check" }).catch((error: unknown) => error);
    try {
      await spawned;
      await client.dispose();
      expect(child && (child.exitCode !== null || child.signalCode !== null)).toBe(true);
      await running;
      await expect(client.startRun({ input: "After shutdown" })).rejects.toThrow("pi: client is disposed");
    } finally {
      child?.kill();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 8_000);
});
