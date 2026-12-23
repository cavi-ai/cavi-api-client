import { describe, expect, it } from "vitest";
import {
  applySessionToStartBody,
  createMemoryConversationSession,
  recordSessionTurn,
} from "../../../core/runtime/conversation-session.js";

describe("conversation session helper", () => {
  it("preserves string input on the first turn", () => {
    const body = { input: "Hello", model: "example" };
    expect(applySessionToStartBody(createMemoryConversationSession(), body)).toEqual(body);
  });

  it("isolates structured history from initial, appended, and returned messages", () => {
    const initialBlock = { text: { value: "first" } };
    const appendedBlock = { text: { value: "second" } };
    const session = createMemoryConversationSession([{ role: "user", content: [initialBlock] }]);
    session.addItems([{ role: "assistant", content: [appendedBlock] }]);
    initialBlock.text.value = "changed";
    appendedBlock.text.value = "changed";

    const returned = session.getItems();
    if (Array.isArray(returned[0]!.content)) {
      returned[0]!.content[0]!.text = { value: "changed" };
    }
    expect(applySessionToStartBody(session, { input: "third" }).input).toEqual([
      { role: "user", content: [{ text: { value: "first" } }] },
      { role: "assistant", content: [{ text: { value: "second" } }] },
      { role: "user", content: "third" },
    ]);
  });

  it("replays stored items into a second startRun body", () => {
    const session = createMemoryConversationSession();
    recordSessionTurn(session, "What city is the Golden Gate Bridge in?", "San Francisco");
    const next = applySessionToStartBody(session, { input: "What state is it in?" });
    expect(next.input).toEqual([
      { role: "user", content: "What city is the Golden Gate Bridge in?" },
      { role: "assistant", content: "San Francisco" },
      { role: "user", content: "What state is it in?" },
    ]);
  });
});
