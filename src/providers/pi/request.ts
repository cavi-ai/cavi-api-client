import type { RuntimeRunStartBody } from "../../core/runtime/run.js";
import { PI_RESERVED_ARGS, piConfigError, piValidationError } from "./protocol.js";

/** A universal run request reduced to what one Pi RPC run accepts. */
export type PiRunRequest = {
  /** Sent as the `prompt` command's `message`. */
  message: string;
  /** Passed as `--model`; Pi accepts `provider/id`, a fuzzy ID, and an optional `:<thinking>` suffix. */
  model?: string;
  /** Passed as `--append-system-prompt`, keeping Pi's coding-agent system prompt. */
  instructions?: string;
};

function optionalModel(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw piValidationError(`${field} must be a nonblank string when supplied`);
  }
  return value.trim();
}

/** Build a Pi run request from a universal run request. */
export function buildPiRunRequest(
  request: RuntimeRunStartBody,
  defaultModel?: string,
): PiRunRequest {
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    throw piValidationError("request must be an object");
  }

  const candidate = request as unknown as Record<string, unknown>;
  if (Array.isArray(candidate.input)) {
    throw piValidationError("message-array input is not supported");
  }
  if (typeof candidate.input !== "string" || !candidate.input.trim()) {
    throw piValidationError("input must be a nonblank string");
  }
  if (candidate.tools !== undefined) {
    if (!Array.isArray(candidate.tools) || candidate.tools.length > 0) {
      throw piValidationError("tools are not supported; configure Pi tools through args");
    }
  }
  if (candidate.metadata !== undefined) {
    if (
      typeof candidate.metadata !== "object" ||
      candidate.metadata === null ||
      Array.isArray(candidate.metadata) ||
      Object.keys(candidate.metadata as Record<string, unknown>).length > 0
    ) {
      throw piValidationError("metadata is not supported");
    }
  }
  if (candidate.instructions !== undefined && typeof candidate.instructions !== "string") {
    throw piValidationError("instructions must be a string when supplied");
  }

  const result: PiRunRequest = { message: candidate.input };
  const model = optionalModel(candidate.model, "model") ?? optionalModel(defaultModel, "defaultModel");
  if (model !== undefined) result.model = model;
  if (typeof candidate.instructions === "string" && candidate.instructions.trim()) {
    result.instructions = candidate.instructions;
  }
  return result;
}

/** Reject caller arguments that would conflict with flags the adapter owns. */
export function validatePiArgs(args: unknown): readonly string[] {
  if (args === undefined) return [];
  if (!Array.isArray(args)) throw piConfigError("args must be an array of strings");
  for (const arg of args) {
    if (typeof arg !== "string" || arg.length === 0) {
      throw piConfigError("args must contain nonempty strings");
    }
    const flag = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if ((PI_RESERVED_ARGS as readonly string[]).includes(flag)) {
      throw piConfigError(`args must not include ${flag}; it is set by the client`);
    }
  }
  return Object.freeze([...args]);
}

/**
 * Build the argument vector for one RPC process: caller arguments first (so
 * wrappers such as `npx <package>` work), then the adapter-owned flags.
 */
export function buildPiProcessArgs(
  config: { args: readonly string[]; sessionDir?: string },
  request: Pick<PiRunRequest, "model" | "instructions">,
): string[] {
  return [
    ...config.args,
    "--mode",
    "rpc",
    ...(config.sessionDir === undefined ? ["--no-session"] : ["--session-dir", config.sessionDir]),
    ...(request.model === undefined ? [] : ["--model", request.model]),
    ...(request.instructions === undefined ? [] : ["--append-system-prompt", request.instructions]),
  ];
}
