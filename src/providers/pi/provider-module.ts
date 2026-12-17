import type { RuntimeProviderModule } from "../../core/gateway/providers/types.js";
import type { RuntimeClientOptions } from "../../core/runtime/providers/types.js";
import { PiRpcClient, type PiRpcClientOptions } from "./client.js";
import { PI_RUNTIME_SUPPORT } from "./capabilities.js";

export type PiProviderModule = Omit<
  RuntimeProviderModule,
  "createClient" | "createApiClient"
> & {
  createClient: (clientOptions?: Partial<RuntimeClientOptions>) => PiRpcClient;
  /** @deprecated Use createClient for new provider modules. */
  createApiClient: (clientOptions?: Partial<RuntimeClientOptions>) => PiRpcClient;
};

/**
 * Provider module for the Pi coding agent. Pi runs as a local child process,
 * so HTTP-only registry options (`baseUrl`, `fetchImpl`, `cache`,
 * `credentials`, `onTrace`) do not apply; only `defaultTimeoutMs` is honored.
 */
export function createPiProviderModule(config: PiRpcClientOptions): PiProviderModule {
  const createClient = (clientOptions: Partial<RuntimeClientOptions> = {}): PiRpcClient =>
    new PiRpcClient({
      ...config,
      ...(clientOptions.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: clientOptions.defaultTimeoutMs }
        : {}),
    });

  return {
    kind: "pi",
    aliases: ["pi-coding-agent"],
    capabilities: PI_RUNTIME_SUPPORT,
    createClient,
    createApiClient: createClient,
  };
}
