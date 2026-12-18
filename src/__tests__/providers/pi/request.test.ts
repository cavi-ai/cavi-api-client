import { describe, expect, it } from "vitest";
import { ApiClientErrorCode, ApiClientErrorType } from "../../../core/errors.js";
import type { RuntimeRunStartBody } from "../../../core/runtime/run.js";
import { PI_RESERVED_ARGS } from "../../../providers/pi/protocol.js";
import { buildPiProcessArgs, buildPiRunRequest, validatePiArgs } from "../../../providers/pi/request.js";

describe("buildPiRunRequest", () => {
  it("maps input, model, and instructions", () => {
    expect(buildPiRunRequest({ input: "Review", model: " anthropic/claude:high ", instructions: "Be brief." })).toEqual({
      message: "Review",
      model: "anthropic/claude:high",
      instructions: "Be brief.",
    });
    expect(buildPiRunRequest({ input: "x" }, "openai/gpt-5")).toEqual({ message: "x", model: "openai/gpt-5" });
    expect(buildPiRunRequest({ input: "x", model: "a/b" }, "openai/gpt-5")).toEqual({ message: "x", model: "a/b" });
    expect(buildPiRunRequest({ input: "x", instructions: "  ", tools: [], metadata: {} })).toEqual({ message: "x" });
  });

  it("preserves the prompt text exactly", () => {
    expect(buildPiRunRequest({ input: "  keep spacing  " }).message).toBe("  keep spacing  ");
  });

  it("rejects unsupported or malformed requests as validation errors", () => {
    const invalid: unknown[] = [
      null,
      [],
      { input: "" },
      { input: "   " },
      { input: [{ role: "user", content: "x" }] },
      { input: "x", tools: [{ name: "t" }] },
      { input: "x", tools: "t" },
      { input: "x", metadata: { a: 1 } },
      { input: "x", metadata: [] },
      { input: "x", instructions: 1 },
      { input: "x", model: "" },
      { input: "x", model: 1 },
    ];
    for (const request of invalid) {
      expect(() => buildPiRunRequest(request as RuntimeRunStartBody), JSON.stringify(request)).toThrow(
        expect.objectContaining({ type: ApiClientErrorType.Validation, code: ApiClientErrorCode.ValidationFailed }),
      );
    }
    expect(() => buildPiRunRequest({ input: "x" }, " ")).toThrow(/defaultModel/);
  });
});

describe("Pi process arguments", () => {
  it("places caller arguments before client-owned flags", () => {
    expect(buildPiProcessArgs({ args: ["@earendil-works/pi-coding-agent"] }, {})).toEqual([
      "@earendil-works/pi-coding-agent",
      "--mode",
      "rpc",
      "--no-session",
    ]);
    expect(buildPiProcessArgs(
      { args: [], sessionDir: "/sessions" },
      { model: "-weird", instructions: "- bullet" },
    )).toEqual(["--mode", "rpc", "--session-dir", "/sessions", "--model", "-weird", "--append-system-prompt", "- bullet"]);
  });

  it("rejects reserved flags in both spellings", () => {
    expect(PI_RESERVED_ARGS).toEqual(["--mode", "--print", "-p", "--model", "--no-session", "--session-dir"]);
    for (const flag of PI_RESERVED_ARGS) {
      expect(() => validatePiArgs([flag])).toThrow(/is set by the client/);
      expect(() => validatePiArgs([`${flag}=x`])).toThrow(/is set by the client/);
    }
    expect(validatePiArgs(["--tools", "read", "--provider", "openai", "-e", "./ext.ts"])).toEqual([
      "--tools", "read", "--provider", "openai", "-e", "./ext.ts",
    ]);
    expect(validatePiArgs(undefined)).toEqual([]);
    expect(Object.isFrozen(validatePiArgs(["--offline"]))).toBe(true);
  });
});
