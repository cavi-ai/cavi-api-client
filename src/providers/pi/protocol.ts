import { ApiClientError, ApiClientErrorCode, ApiClientErrorType } from "../../core/errors.js";

/** The Pi coding-agent CLI release whose RPC contract this adapter was verified against. */
export const PI_CODING_AGENT_VERSION = "1.7.0" as const;

/** Pi RPC mode: strict JSON Lines commands on stdin, responses and events on stdout. */
export const PI_RPC_PROTOCOL = "rpc-jsonl" as const;

/** The executable started when no `command` is configured. */
export const PI_DEFAULT_COMMAND = "pi" as const;

/**
 * CLI flags the adapter owns. Supplying them through `args` would conflict with
 * the RPC mode and per-run model/session selection, so they are rejected.
 */
export const PI_RESERVED_ARGS = Object.freeze([
  "--mode",
  "--print",
  "-p",
  "--model",
  "--no-session",
  "--session-dir",
] as const);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function piValidationError(message: string): ApiClientError {
  return new ApiClientError(`pi: ${message}`, {
    type: ApiClientErrorType.Validation,
    code: ApiClientErrorCode.ValidationFailed,
  });
}

export function piConfigError(message: string): ApiClientError {
  return new ApiClientError(`pi: ${message}`, {
    type: ApiClientErrorType.Configuration,
    code: ApiClientErrorCode.InvalidConfig,
  });
}

export function piProtocolError(message: string): ApiClientError {
  return new ApiClientError(`pi: ${message}`, {
    type: ApiClientErrorType.Transport,
    code: ApiClientErrorCode.ProtocolMismatch,
  });
}

/** Validate a run identifier (a Pi session ID) without constraining its format. */
export function validatePiRunId(runId: unknown): string {
  if (typeof runId !== "string" || !runId.trim()) {
    throw piValidationError("run ID must be a nonblank string");
  }
  return runId;
}
