import { describe, expect, it } from "vitest";
import {
  applySessionToStartBody,
  createMemoryConversationSession,
  recordSessionTurn,
} from "../../../core/runtime/conversation-session.js";

describe("conversation session helper", () => {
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
