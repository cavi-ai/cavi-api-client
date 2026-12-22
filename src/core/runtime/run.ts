import type { RuntimeUsage } from "./usage.js";

/** A single conversation message. Structurally shared by every provider. */
export type RuntimeRunMessage = {
  role: string;
  content: string | Record<string, unknown>[];
  [key: string]: unknown;
};

export type RuntimeRunInput = string | RuntimeRunMessage[];

/**
 * The UNIVERSAL run-start body. Carries only fields every agent runtime
 * understands. Provider/gateway-only concepts (sessions, routing, target
 * profiles, tasks) are NOT here — they live on `GatewayRunStartBody`.
 */
export type RuntimeRunStartBody = {
  input: RuntimeRunInput;
  /** System / developer instructions (Anthropic `system`). */
  instructions?: string;
  model?: string;
  tools?: Record<string, unknown>[];
  metadata?: Record<string, unknown>;
  dryRun?: boolean;
};

export type RuntimeRunState =
  | "started"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "stopping"
  | "dry_run"
  | (string & {});

export type RuntimeRunCancelOptions = {
  /** Owning session key for a run recovered by ID. */
  sessionKey?: string;
};

/** Observed backend failure identifiers; values are provider-specific, not retry instructions. */
export type RuntimeRunErrorDetails = {
  /** Observed native error code, in the configured provider's vocabulary. */
  providerCode?: string;
  /** Observed native error type; distinct from ApiClientErrorType. */
  providerType?: string;
  /** Observed native failure/incompletion reason, without interpreting message text. */
  reason?: string;
};

/** The UNIVERSAL run status. Gateway-only fields live on `GatewayRunStatus`. */
export type RuntimeRunStatus = {
  run_id: string;
  status: RuntimeRunState;
  model?: string;
  output?: string;
  response?: string;
  error?: string;
  /** Optional observed failure identifiers. Absence means no structured details were supplied. */
  errorDetails?: RuntimeRunErrorDetails;
  /**
   * @deprecated Raw provider-native token counts. Use `tokens` for portable,
   * normalized usage. Still populated for backward compatibility.
   */
  usage?: Record<string, number>;
  /** Provider-agnostic normalized token usage. */
  tokens?: RuntimeUsage;
};

export function isRuntimeRunStartBody(value: unknown): value is RuntimeRunStartBody {
  if (typeof value !== "object" || value === null) return false;
  const input = (value as { input?: unknown }).input;
  return typeof input === "string" || Array.isArray(input);
}
