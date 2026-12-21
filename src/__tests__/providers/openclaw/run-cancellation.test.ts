import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { createApiClient } from "../../../providers/create-api-client.js";
import { createRuntimeProviderRegistry } from "../../../core/runtime/providers/registry.js";
import type { GatewayRunStartBody } from "../../../core/gateway/client/client.js";
import {
  OPENCLAW_PROVIDER_MODULE,
  OPENCLAW_RPC_METHODS,
  OpenClawApiClient,
  type OpenClawRpcTransport,
} from "../../../providers/openclaw/index.js";

function createClient(rpcClient: OpenClawRpcTransport) {
  return createApiClient("openclaw", {
    registry: createRuntimeProviderRegistry({
      modules: [{
        ...OPENCLAW_PROVIDER_MODULE,
        createClient: () => new OpenClawApiClient({ baseUrl: "http://127.0.0.1", rpcClient, normalizeRunStatus: true }),
      }],
    }),
  });
}

it("forwards the owning session for recovered runs and preserves unscoped requests", async () => {
  const request = vi.fn(async () => ({ status: "aborted" }));
  const client = createClient({ request: request as OpenClawRpcTransport["request"] });
  try {
    await expect(client.cancelRun("recovered", { sessionKey: "agent:writer:job" })).resolves
      .toMatchObject({ ok: true, data: { status: "aborted" } });
    await expect(client.cancelRun("unscoped")).resolves.toMatchObject({ ok: true });
    expect(request.mock.calls).toEqual([
      [OPENCLAW_RPC_METHODS.sessionsAbort, { runId: "recovered", key: "agent:writer:job" }],
      [OPENCLAW_RPC_METHODS.sessionsAbort, { runId: "unscoped" }],
    ]);
  } finally {
    await client.dispose();
  }
});

const gatewayUrl = process.env.CAVI_TEST_OPENCLAW_GATEWAY;
const execFileAsync = promisify(execFile);

// Use the installed OpenClaw CLI's authenticated profile to send the SDK's
// actual RPC methods and parameters. The test never reads or exports credentials.
it.skipIf(!gatewayUrl)("cancels a run through the facade on a live OpenClaw Gateway", async () => {
  const rpcClient: OpenClawRpcTransport = {
    async request<T>(method: string, params = {}): Promise<T> {
      const { stdout } = await execFileAsync("openclaw", [
        "gateway", "call", method, "--expect-url", gatewayUrl!, "--json",
        "--timeout", "10000", "--params", JSON.stringify(params),
      ], {
        timeout: 12_000,
        env: {
          ...process.env,
          NODE_ENV: "production",
          VITEST: undefined,
          VITEST_WORKER_ID: undefined,
          VITEST_POOL_ID: undefined,
        },
      });
      return JSON.parse(stdout) as T;
    },
  };
  const agents = await rpcClient.request<{ defaultId: string; agents: unknown[] }>(OPENCLAW_RPC_METHODS.agentsList);
  expect(agents.defaultId).toBeTruthy();
  expect(agents.agents.length).toBeGreaterThan(1);

  const client = createClient(rpcClient);
  try {
    const body: GatewayRunStartBody = {
      input: "Write 80 words about a garden during rain. Do not use tools.",
      sessionKey: `agent:${agents.defaultId}:api-client-cancel-${randomUUID()}`,
      metadata: { deliver: false, thinking: "low", timeoutMs: 30_000 },
    };
    const started = await client.startRun(body);
    if (!started.ok) throw new Error(started.gap.reason);

    await expect(client.cancelRun(started.data.run_id)).resolves
      .toMatchObject({ ok: true, data: { status: "aborted" } });
    await expect(client.getRun(started.data.run_id)).resolves
      .toMatchObject({ ok: true, data: { run_id: started.data.run_id, status: "cancelled" } });
  } finally {
    await client.dispose();
  }
}, 35_000);
