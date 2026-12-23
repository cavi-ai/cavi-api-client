import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { ClaudeApiClient } from "../../providers/claude/client.js";
import { CodexApiClient } from "../../providers/codex/client.js";

const claudeRow = JSON.stringify({ custom_id: "first", result: { type: "canceled" } });
const codexRow = JSON.stringify({ custom_id: "first", error: { message: "failed" } });

async function withBatchServer(
  row: string,
  run: (baseUrl: string, closed: Promise<void>, started: Promise<void>) => Promise<void>,
  options: { extraRows?: string; stallMetadata?: boolean } = {},
): Promise<void> {
  let markClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const server = createServer((request, response) => {
    if (request.url === "/v1/batches/b") {
      if (options.stallMetadata) {
        response.once("close", markClosed);
        response.writeHead(200, { "content-type": "application/json" });
        response.write("{");
        markStarted();
      } else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ output_file_id: "output" }));
      }
      return;
    }
    if (request.url !== "/v1/files/output/content" && request.url !== "/v1/messages/batches/b/results") {
      response.writeHead(404).end();
      return;
    }
    response.once("close", markClosed);
    response.writeHead(200, { "content-type": "application/jsonl" });
    response.write(`${row}\n${options.extraRows ?? ""}`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`, closed, started);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe.each([
  { name: "Claude", Client: ClaudeApiClient, row: claudeRow },
  { name: "Codex", Client: CodexApiClient, row: codexRow },
])("$name batch result download", ({ Client, row }) => {
  it("aborts a pending read after receiving a result", async () => {
    await withBatchServer(row, async (baseUrl, closed) => {
      const controller = new AbortController();
      const client = new Client({ apiKey: "test", baseUrl });
      const results = await client.iterateBatchResults("b", { signal: controller.signal });
      const iterator = results[Symbol.asyncIterator]();
      expect((await iterator.next()).value).toMatchObject({ customId: "first" });
      const next = iterator.next();
      await setImmediate();
      const reason = new Error("Stopped reading results");
      controller.abort(reason);
      await expect(next).rejects.toBe(reason);
      await closed;
    });
  });

  it("closes the connection when the consumer breaks out of iteration", async () => {
    await withBatchServer(row, async (baseUrl, closed) => {
      const client = new Client({ apiKey: "test", baseUrl });
      for await (const result of await client.iterateBatchResults("b")) {
        expect(result.customId).toBe("first");
        break;
      }
      await closed;
    });
  });

  it("reports the physical line of malformed JSONL and closes the connection", async () => {
    await withBatchServer(row, async (baseUrl, closed) => {
      const client = new Client({ apiKey: "test", baseUrl });
      const results = await client.iterateBatchResults("b");
      const iterator = results[Symbol.asyncIterator]();
      expect((await iterator.next()).value).toMatchObject({ customId: "first" });
      await expect(iterator.next()).rejects.toThrow(/invalid batch JSONL at line 3$/);
      await closed;
    }, { extraRows: "\n{\n" });
  });
});

it("keeps the download timeout active while waiting for another row", async () => {
  await withBatchServer(claudeRow, async (baseUrl, closed) => {
    const client = new ClaudeApiClient({ apiKey: "test", baseUrl, defaultTimeoutMs: 500 });
    const results = await client.iterateBatchResults("b");
    const iterator = results[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ customId: "first" });
    await expect(iterator.next()).rejects.toHaveProperty("name", "AbortError");
    await closed;
  });
});

it("allows Codex batch metadata reads to be aborted", async () => {
  await withBatchServer(codexRow, async (baseUrl, closed, started) => {
    const controller = new AbortController();
    const client = new CodexApiClient({ apiKey: "test", baseUrl });
    const results = client.iterateBatchResults("b", { signal: controller.signal });
    const reason = new Error("Stopped reading metadata");
    const rejection = expect(results).rejects.toBe(reason);
    // Let the request reach the server so this exercises cancellation in flight.
    await started;
    controller.abort(reason);
    await rejection;
    await closed;
  }, { stallMetadata: true });
});
