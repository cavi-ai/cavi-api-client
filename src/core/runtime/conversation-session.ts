import type { RuntimeRunInput, RuntimeRunMessage, RuntimeRunStartBody } from "./run.js";

/**
 * Caller-owned conversation memory. Persistence backends implement this seam;
 * the package ships an in-memory adapter only.
 */
export type ConversationSession = {
  getItems(): RuntimeRunMessage[];
  addItems(items: readonly RuntimeRunMessage[]): void;
};

export function createMemoryConversationSession(
  initialItems: readonly RuntimeRunMessage[] = [],
): ConversationSession {
  const items = initialItems.map((item) => ({ ...item }));
  return {
    getItems() {
      return items.map((item) => ({ ...item }));
    },
    addItems(next) {
      for (const item of next) items.push({ ...item });
    },
  };
}

function inputItems(input: RuntimeRunInput): RuntimeRunMessage[] {
  if (typeof input === "string") return [{ role: "user", content: input }];
  return input.map((item) => ({ ...item }));
}

/** Replay stored items ahead of the next turn's input. */
export function replaySessionInput(
  session: ConversationSession,
  input: RuntimeRunInput,
): RuntimeRunMessage[] {
  return [...session.getItems(), ...inputItems(input)];
}

/** Copy a start body with prior session items prepended to `input`. */
export function applySessionToStartBody(
  session: ConversationSession,
  body: RuntimeRunStartBody,
): RuntimeRunStartBody {
  return { ...body, input: replaySessionInput(session, body.input) };
}

/** Store the user turn and assistant text after a completed run. */
export function recordSessionTurn(
  session: ConversationSession,
  input: RuntimeRunInput,
  output: string,
): void {
  session.addItems([...inputItems(input), { role: "assistant", content: output }]);
}
