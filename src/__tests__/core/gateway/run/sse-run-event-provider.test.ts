import { getEventListeners, once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { ApiClientErrorCode } from "../../../../core/errors";
import { GatewaySseRunEventProvider } from "../../../../core/gateway/run/sse-run-event-provider";
import { RUN_STREAM_EVENT_NAMES, type RunStreamEvent } from "../../../../core/runtime/run-stream";

describe("GatewaySseRunEventProvider — usage normalization (F6)", () => {
  it("releases the caller abort listener after streaming completes", async () => {
    const caller = new AbortController();
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      clientId: "client-1",
      fetchImpl: async () => new Response("data: {}\n\n", {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    });

    await new Promise<void>((resolve, reject) => {
      void provider.subscribe(
        { runId: "run_1", signal: caller.signal },
        { onEvent: () => undefined, onError: reject, onComplete: resolve },
      );
    });

    expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
  });

  it("preserves the exact run ID and populates normalized tokens on a live SSE completion", async () => {
    const runId = "run_1 ";
    const fetchImpl = vi.fn(async () =>
      new Response(
        `data: ${JSON.stringify({
          event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED,
          run_id: runId,
          output: "done",
          usage: { input_tokens: 70, output_tokens: 30 },
        })}\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      authToken: "token",
      clientId: "client-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const events: RunStreamEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      void provider.subscribe(
        { runId },
        { onEvent: (e) => events.push(e), onError: reject, onComplete: resolve },
      );
    });

    expect(events).toEqual([
      {
        event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED,
        runId,
        output: "done",
        usage: { inputTokens: 70, outputTokens: 30, totalTokens: 100, raw: { input_tokens: 70, output_tokens: 30 } },
        at: undefined,
      },
    ]);
  });

  it("populates normalized tokens on the poll-fallback run.completed event", async () => {
    const fetchImpl = vi.fn(async (url: unknown) => {
      if (String(url).endsWith("/events")) return new Response("not found", { status: 404 });
      return new Response(
        JSON.stringify({ run_id: "run_2", status: "completed", output: "done", usage: { input_tokens: 5, output_tokens: 7 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      authToken: "token",
      clientId: "client-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const events: RunStreamEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      void provider.subscribe(
        { runId: "run_2" },
        { onEvent: (e) => events.push(e), onError: reject, onComplete: resolve },
      );
    });

    expect(events).toEqual([
      {
        event: RUN_STREAM_EVENT_NAMES.RUN_COMPLETED,
        runId: "run_2",
        output: "done",
        usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12, raw: { input_tokens: 5, output_tokens: 7 } },
        at: undefined,
      },
    ]);
  });
});

describe("GatewaySseRunEventProvider — HTTP failure carries status (F4)", () => {
  it("attaches the numeric HTTP status to a failed SSE-request error", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 }));
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      authToken: "token",
      clientId: "client-1",
      fallbackToPoll: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const error = await new Promise<unknown>((resolve) => {
      void provider.subscribe(
        { runId: "run_1" },
        { onEvent: () => undefined, onError: resolve },
      );
    });
    expect(error).toBeInstanceOf(Error);
    expect((error as { status?: number }).status).toBe(503);
  });

  it("attaches the numeric HTTP status to a poll-fallback failure error", async () => {
    const fetchImpl = vi.fn(async (url: unknown) => {
      if (String(url).endsWith("/events")) return new Response("gone", { status: 404 });
      return new Response("boom", { status: 500 });
    });
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      authToken: "token",
      clientId: "client-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const error = await new Promise<unknown>((resolve) => {
      void provider.subscribe(
        { runId: "run_2" },
        { onEvent: () => undefined, onError: resolve },
      );
    });
    expect((error as { status?: number }).status).toBe(500);
  });

  it.each(["run_9", "run_2 ", " "])("rejects a poll payload for run ID %j when subscribed to run_2", async (runId) => {
    const fetchImpl = vi.fn(async (url: unknown) => {
      if (String(url).endsWith("/events")) return new Response("not found", { status: 404 });
      return new Response(
        JSON.stringify({ run_id: runId, status: "completed", output: "other" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      authToken: "token",
      clientId: "client-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const events: RunStreamEvent[] = [];
    const error = await new Promise<unknown>((resolve) => {
      void provider.subscribe(
        { runId: "run_2" },
        { onEvent: (event) => events.push(event), onError: resolve, onComplete: () => resolve(undefined) },
      );
    });
    expect(error).toMatchObject({
      code: "protocol_mismatch",
      message: "run status polling returned a different run ID than requested",
    });
    expect(events).toEqual([]);
  });

  it("preserves a 401 status so the facade classifier can rethrow it as auth (F4)", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 401 }));
    const provider = new GatewaySseRunEventProvider({
      httpBase: "https://gateway.example",
      authToken: "token",
      clientId: "client-1",
      fallbackToPoll: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const error = await new Promise<unknown>((resolve) => {
      void provider.subscribe(
        { runId: "run_3" },
        { onEvent: () => undefined, onError: resolve },
      );
    });
    expect((error as { status?: number }).status).toBe(401);
  });
});

describe("GatewaySseRunEventProvider poll deadline", () => {
  it.each(["headers", "body"])("aborts a poll stalled during %s", async (phase) => {
    let markClosed!: () => void;
    const closed = new Promise<void>((resolve) => { markClosed = resolve; });
    const server = createServer((request, response) => {
      if (request.url?.endsWith("/events")) {
        response.writeHead(404).end();
        return;
      }
      response.once("close", markClosed);
      if (phase === "body") {
        response.writeHead(200, { "content-type": "application/json" });
        response.write('{"status":');
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const caller = new AbortController();
    const stop = setTimeout(() => caller.abort(), 2_000);
    try {
      const { port } = server.address() as AddressInfo;
      const provider = new GatewaySseRunEventProvider({
        httpBase: `http://127.0.0.1:${port}`,
        authToken: null,
        clientId: "client-1",
        pollTimeoutMs: 250,
      });
      let errors = 0;
      const failure = await new Promise<unknown>((resolve, reject) => {
        void provider.subscribe(
          { runId: "run_1", signal: caller.signal },
          {
            onEvent: () => reject(new Error("Stalled poll emitted an event")),
            onComplete: () => reject(new Error("Stalled poll completed")),
            onError: (error) => {
              errors += 1;
              resolve(error);
            },
          },
        );
      });
      expect(failure).toMatchObject({ code: ApiClientErrorCode.Timeout });
      await closed;
      expect(errors).toBe(1);
      expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
    } finally {
      clearTimeout(stop);
      caller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
