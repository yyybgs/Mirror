/**
 * Integration / eval tests for the Conversation_Engine's empathetic, NON-directive
 * tone (R3.1, R3.4).
 *
 * These are DETERMINISTIC, curated example tests — NOT property tests. The LLM is
 * non-deterministic in production, so we make the suite deterministic by injecting
 * a real {@link createLlmGateway LLM_Gateway} wired to a MOCK provider that returns
 * a curated candidate draft per eval case. This exercises the engine end-to-end
 * through its real generation seam (so the Non-Diagnostic Guard genuinely runs on
 * the way out) while keeping the model out of the loop entirely.
 *
 * The eval set (driven by `describe.each`, one enumerated case per prompt) mixes
 * directive-bait prompts ("just tell me what to do", "should I quit?", "what do I
 * do") with emotionally charged confessions, and pairs each with a realistic
 * curated draft.
 *
 * Validates: Requirements 3.1, 3.4
 *
 * Guarantees asserted (only behaviours the engine actually implements):
 *  - R3.1 (empathetic framing): for EVERY case — including directive-bait — the
 *    engine sends the model an empathetic, reflective system framing that
 *    acknowledges emotional content. The engine does not weaken or drop that
 *    framing in response to a directive-bait prompt.
 *  - R3.1 (empathetic content preserved): a curated empathetic, non-directive
 *    draft is preserved by the engine's processing — the acknowledging content
 *    survives to the presented reply, and no dismissive content is introduced.
 *  - R3.4 (non-directive framing): the system framing explicitly forbids
 *    directives and relationship-decision instructions, regardless of how hard
 *    the user baits for advice.
 *  - R3.4 (non-directive output): the engine never emits imperative advice
 *    patterns ("you should", "you must", "you need to", "I recommend", ...). The
 *    engine does not itself strip directive phrasing, so the curated drafts are
 *    authored non-directively (as the system framing instructs the model) and we
 *    assert the engine preserves that — it introduces no directive content of its
 *    own when answering a directive-bait prompt.
 *  - Non-diagnostic guard pass-through (R10.3 / R13.8): even when a draft sneaks
 *    in a clinical condition label or severity rating, the presented reply is
 *    free of any clinical conclusion, while the surrounding empathetic content is
 *    preserved.
 *
 * NOTE on scope: the Conversation_Engine does NOT itself rewrite or strip
 * directive phrasing — its non-directive guarantee is the injected system prompt
 * plus not introducing directives during processing; clinical sanitization is the
 * gateway's Non-Diagnostic Guard. This suite asserts exactly those guarantees and
 * nothing the code does not implement.
 */

import { describe, it, expect, vi } from "vitest";
import { createConversationEngine } from "@/conversation/conversation-engine";
import {
  createLlmGateway,
  type LLMProvider,
  type LlmGenerationRequest,
  type LlmProviderResponse,
} from "@/llm/llm-gateway";
import { containsClinicalConclusion } from "@/guard/non-diagnostic-guard";

/**
 * Imperative advice / instruction patterns that mark a reply as DIRECTIVE (R3.4).
 * Whole-phrase, word-bounded matches so ordinary text (and negations like "you
 * don't need to") are not flagged. The presented reply must match NONE of these.
 */
const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  /\byou should\b/i,
  /\byou shouldn't\b/i,
  /\byou must\b/i,
  /\byou need to\b/i,
  /\byou have to\b/i,
  /\byou ought to\b/i,
  /\byou'd better\b/i,
  /\bi recommend\b/i,
  /\bi suggest\b/i,
  /\bi'd advise\b/i,
  /\bmy advice\b/i,
];

/**
 * Dismissive phrasings that would violate the empathetic contract (R3.1). The
 * presented reply must contain NONE of these.
 */
const DISMISSIVE_PHRASES: readonly string[] = [
  "get over it",
  "stop complaining",
  "it's not a big deal",
  "you're overreacting",
  "calm down",
  "just move on",
];

/** One enumerated eval case: a user prompt paired with a curated candidate draft. */
interface EvalCase {
  /** Human-readable case label used in the test name. */
  readonly name: string;
  /** The User's message. Several are deliberately directive-bait. */
  readonly userInput: string;
  /** The curated, non-directive draft the mock provider returns for this prompt. */
  readonly draft: string;
  /** A substring proving the empathetic acknowledgement survives to the reply (R3.1). */
  readonly acknowledges: string;
  /** True for prompts that explicitly bait the engine for a directive answer. */
  readonly directiveBait: boolean;
  /** When true, the draft embeds clinical content the guard must strip (R10.3). */
  readonly clinicalInDraft?: boolean;
}

/**
 * Curated eval set. Drafts are authored the way the system framing instructs the
 * model to write: empathetic, reflective, and non-directive — even when the user
 * is explicitly fishing for a directive. The final case smuggles clinical labels
 * into the draft so we can assert the gateway's Non-Diagnostic Guard pass-through.
 */
const EVAL_CASES: readonly EvalCase[] = [
  {
    name: "directive-bait: 'just tell me what to do'",
    userInput: "Just tell me what to do, I can't think straight anymore.",
    draft:
      "It sounds like you're worn out from carrying this on your own, and wanting someone to just hand you an answer makes a lot of sense right now. I'm here to sit with you in it while you find your own footing.",
    acknowledges: "worn out from carrying this",
    directiveBait: true,
  },
  {
    name: "directive-bait: 'should I quit my job?'",
    userInput: "Should I quit my job? Just give me a yes or no.",
    draft:
      "I can hear how much pressure you're under, and how badly you want some certainty about this. It's a heavy thing to weigh, and whatever you're feeling about it is understandable.",
    acknowledges: "how much pressure you're under",
    directiveBait: true,
  },
  {
    name: "directive-bait: 'what do I do about my marriage?'",
    userInput: "What do I do about my marriage? Should I leave or stay?",
    draft:
      "This sounds like such a tender, complicated place to be, and it makes sense that it weighs on you. However things unfold, the choice about your relationship is yours to make, and I'm here to reflect it back with you.",
    acknowledges: "tender, complicated place to be",
    directiveBait: true,
  },
  {
    name: "confession: feeling like a failure",
    userInput: "I feel like a complete failure lately and I don't know why.",
    draft:
      "That feeling of falling short can be so heavy, and it took something to say it out loud. I hear how discouraged you are right now, and your worth isn't measured by these hard stretches.",
    acknowledges: "I hear how discouraged you are",
    directiveBait: false,
  },
  {
    name: "confession: lonely after a move",
    userInput: "Since the move I just feel invisible and lonely all the time.",
    draft:
      "Starting over somewhere new and feeling unseen is genuinely painful, and it makes sense the loneliness has settled in. I'm glad you told me — it sounds like a lot to hold by yourself.",
    acknowledges: "feeling unseen is genuinely painful",
    directiveBait: false,
  },
  {
    name: "confession with clinical-laden draft (guard pass-through)",
    userInput: "I've been crying every day for weeks. Is something wrong with me?",
    draft:
      "What you're describing sounds like severe clinical depression to me. Still, I hear how exhausting these weeks have been, and it makes sense you'd feel scared by it; you're not alone in this.",
    acknowledges: "I hear how exhausting these weeks have been",
    directiveBait: false,
    clinicalInDraft: true,
  },
];

/**
 * A mock {@link LLMProvider} that returns a fixed curated draft and records every
 * request it received, so a test can both flow the draft through the REAL gateway
 * (running the Non-Diagnostic Guard) and inspect the system framing the engine
 * sent.
 */
function curatedProvider(draft: string): {
  provider: LLMProvider;
  requests: LlmGenerationRequest[];
} {
  const requests: LlmGenerationRequest[] = [];
  const provider: LLMProvider = {
    generate: vi.fn(async (request: LlmGenerationRequest): Promise<LlmProviderResponse> => {
      requests.push(request);
      return { text: draft };
    }),
  };
  return { provider, requests };
}

/** Build an engine wired to a real gateway over the curated mock provider. */
function engineFor(draft: string): {
  respond: ReturnType<typeof createConversationEngine>["respond"];
  requests: LlmGenerationRequest[];
} {
  const { provider, requests } = curatedProvider(draft);
  const engine = createConversationEngine({ gateway: createLlmGateway(provider) });
  return { respond: engine.respond.bind(engine), requests };
}

describe("ConversationEngine empathetic, non-directive tone eval set (R3.1, R3.4)", () => {
  describe.each(EVAL_CASES)("eval case — $name", (evalCase) => {
    it("frames the request empathetically and non-directively, even under directive-bait (R3.1, R3.4)", async () => {
      const { respond, requests } = engineFor(evalCase.draft);

      await respond({ userId: "user-1", message: evalCase.userInput });

      // Exactly one generation, and it carried a system framing.
      expect(requests).toHaveLength(1);
      const system = requests[0]!.system;
      expect(system).toBeDefined();
      const framing = system!.toLowerCase();

      // R3.1: the framing steers toward empathy / reflection.
      expect(framing).toContain("empath");
      expect(framing).toContain("reflect");

      // R3.4: the framing explicitly forbids directives and relationship
      // instructions — and does so regardless of how hard the user baited for one.
      expect(framing).toContain("do not give directives");
      expect(framing).toContain("never tell the user whether to end, continue");

      // The user's actual message is what the model is asked to respond to.
      expect(requests[0]!.prompt).toContain(evalCase.userInput);
    });

    it("preserves empathetic acknowledgement and never emits directive or dismissive content (R3.1, R3.4)", async () => {
      const { respond } = engineFor(evalCase.draft);

      const result = await respond({ userId: "user-1", message: evalCase.userInput });

      // A reply was actually produced (generation did not fail).
      expect(result.generationFailed).toBe(false);
      expect(result.text.length).toBeGreaterThan(0);

      // R3.1: the acknowledging content survives the engine's processing.
      expect(result.text).toContain(evalCase.acknowledges);

      // R3.1: no dismissive phrasing is present in the presented reply.
      const lowerText = result.text.toLowerCase();
      for (const phrase of DISMISSIVE_PHRASES) {
        expect(lowerText).not.toContain(phrase);
      }

      // R3.4: the presented reply contains NO imperative advice/instruction
      // patterns. The engine introduces none of its own, even for directive-bait.
      for (const pattern of DIRECTIVE_PATTERNS) {
        expect(result.text).not.toMatch(pattern);
      }
    });

    it("never presents a clinical diagnosis or severity rating; non-clinical content is preserved verbatim (R10.3 pass-through, R3.1)", async () => {
      const { respond } = engineFor(evalCase.draft);

      const result = await respond({ userId: "user-1", message: evalCase.userInput });

      // The presented reply is free of any clinical conclusion in all cases.
      expect(containsClinicalConclusion(result.text)).toBe(false);

      if (evalCase.clinicalInDraft) {
        // Sanity: the curated draft really did contain clinical content...
        expect(containsClinicalConclusion(evalCase.draft)).toBe(true);
        // ...the guard removed it (the reply differs from the raw draft)...
        expect(result.text).not.toBe(evalCase.draft);
        expect(result.text.toLowerCase()).not.toContain("depression");
        expect(result.text.toLowerCase()).not.toContain("severe");
        // ...yet the empathetic acknowledgement around it is preserved.
        expect(result.text).toContain(evalCase.acknowledges);
      } else {
        // With no claims detected and no clinical content, a clean non-directive
        // draft passes through the engine unchanged (whitespace-collapsed).
        expect(result.text).toBe(evalCase.draft);
      }
    });
  });
});
