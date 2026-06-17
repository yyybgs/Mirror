/**
 * Example tests for the Conversation_Engine's memory and history wiring.
 *
 * These are concrete, example-driven (not property) tests that exercise how
 * respond() threads retrieved memory and multi-turn history into the prompt
 * handed to the (mocked) LLM_Gateway, and how it behaves with no retrieval.
 *
 * Validates: Requirements 3.2, 3.3, 3.5
 *  - R3.2: retrieved memory is incorporated into the prompt and usedMemory is true.
 *  - R3.3: multi-turn history is carried forward across turns.
 *  - R3.5: with an empty Retrieval_Set, the engine still replies (no throw).
 */

import { describe, it, expect, vi } from "vitest";
import {
  createConversationEngine,
  type ConversationEngineDeps,
} from "@/conversation/conversation-engine";
import type {
  LlmGenerationOutcome,
  LlmGenerationRequest,
} from "@/llm/llm-gateway";
import type { MemoryRecord } from "@/retrieval/memory-retriever";

/**
 * A spy gateway that records every request it received and returns a fixed
 * successful outcome ({ ok: true, ... }). The reply text is configurable so a
 * test can assert it flows through to the response.
 */
function spyGateway(replyText = "I hear you, that sounds heavy."): {
  gateway: ConversationEngineDeps["gateway"];
  calls: LlmGenerationRequest[];
} {
  const calls: LlmGenerationRequest[] = [];
  const gateway: ConversationEngineDeps["gateway"] = {
    generate: vi.fn(
      async (request: LlmGenerationRequest): Promise<LlmGenerationOutcome> => {
        calls.push(request);
        return {
          ok: true,
          text: replyText,
          raw: replyText,
          guardModified: false,
          stripped: [],
        };
      },
    ),
  };
  return { gateway, calls };
}

/** Build a MemoryRecord for the current user with the given id/content. */
function memoryRecord(
  id: string,
  content: string,
  overrides: Partial<MemoryRecord> = {},
): MemoryRecord {
  return {
    id,
    user_id: "user-1",
    content,
    timestamp: 1_000,
    ...overrides,
  };
}

describe("ConversationEngine memory and history wiring (R3.2, R3.3, R3.5)", () => {
  it("R3.2: incorporates retrieved memory content/ids into the prompt and sets usedMemory", async () => {
    const { gateway, calls } = spyGateway();
    const engine = createConversationEngine({ gateway });

    const retrieved: MemoryRecord[] = [
      memoryRecord("rec-42", "You felt proud after the marathon last spring.", {
        themes: ["pride", "running"],
      }),
    ];

    const result = await engine.respond({
      userId: "user-1",
      message: "I'm not sure I've ever accomplished anything.",
      retrieved,
    });

    // The mock gateway must have been called exactly once with a prompt that
    // carries the retrieved record's content AND its id (so the model can
    // ground/cite against it).
    expect(calls).toHaveLength(1);
    const prompt = calls[0]!.prompt;
    expect(prompt).toContain("You felt proud after the marathon last spring.");
    expect(prompt).toContain("rec-42");

    // And the response reports that retrieved memory was used (R3.2).
    expect(result.usedMemory).toBe(true);
  });

  it("R3.3: carries multi-turn history forward across turns", async () => {
    const firstReply = "It makes sense you'd feel torn about that.";
    const { gateway, calls } = spyGateway(firstReply);
    const engine = createConversationEngine({ gateway });

    const initialHistory = [
      { role: "user" as const, text: "We argued again last night." },
      { role: "assistant" as const, text: "That sounds exhausting." },
    ];
    const firstMessage = "I keep replaying the conversation.";

    // First turn: the returned history appends this turn's user message and the
    // assistant reply, in order, after the initial history.
    const first = await engine.respond({
      userId: "user-1",
      message: firstMessage,
      history: initialHistory,
    });

    expect(first.history).toEqual([
      ...initialHistory,
      { role: "user", text: firstMessage },
      { role: "assistant", text: firstReply },
    ]);

    // Second turn: feed the returned history back in; the new prompt must carry
    // the prior turns forward (R3.3).
    const secondMessage = "Maybe I overreacted.";
    await engine.respond({
      userId: "user-1",
      message: secondMessage,
      history: first.history,
    });

    expect(calls).toHaveLength(2);
    const secondPrompt = calls[1]!.prompt;
    expect(secondPrompt).toContain(initialHistory[0]!.text);
    expect(secondPrompt).toContain(initialHistory[1]!.text);
    expect(secondPrompt).toContain(firstMessage);
    expect(secondPrompt).toContain(firstReply);
    expect(secondPrompt).toContain(secondMessage);
  });

  it("R3.5: still replies with an empty Retrieval_Set and does not throw", async () => {
    const reply = "I'm here with you.";
    const { gateway } = spyGateway(reply);
    const engine = createConversationEngine({ gateway });

    const result = await engine.respond({
      userId: "user-1",
      message: "I just feel lost today.",
      retrieved: [],
    });

    expect(result.text.length).toBeGreaterThan(0);
    expect(result.text).toBe(reply);
    expect(result.usedMemory).toBe(false);
    expect(result.generationFailed).toBe(false);
  });
});
