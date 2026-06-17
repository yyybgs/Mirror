/**
 * Integration tests for the two pipeline chokepoints (Task 19.6):
 *
 *  1. Single prior-memory mechanism (R17.6): the {@link createRetrievalGateway}
 *     wiring is the ONE façade by which the Conversation_Engine, Insight_Generator,
 *     Deliberation_Support, and Proactive_Care obtain prior memory. These tests
 *     assemble the gateway over a real {@link createMemoryRetriever} (with an
 *     injected, deterministic similarity scorer) and an injected snapshot source,
 *     then assert that the assembled prior-memory context comes solely from the
 *     Memory_Retriever's Retrieval_Set: bounded by retrieval_limit (R17.3), drawn
 *     from the User's own records only (R17.5), empty when nothing is relevant
 *     (R17.8), and identical across all four consumer entry points (one path).
 *
 *  2. Citation output gate (R19.1): the {@link gateInsight}/{@link gateReflection}/
 *     {@link gateReflectiveSuggestion}/{@link gateConversational} wiring runs every
 *     output carrying supporting_record_ids through the Citation_Verifier before it
 *     is presented or persisted. These tests assert unresolvable citations are
 *     dropped, Past_Fact_Claims left ungrounded are suppressed, and fully grounded
 *     output passes through unchanged.
 *
 * These are deterministic, example-driven integration tests (regular `it(...)`);
 * the universal invariants are covered by the per-module property tests.
 *
 * Validates: Requirements 17.6, 19.1
 */

import { describe, expect, it, vi } from "vitest";
import {
  createRetrievalGateway,
  type RetrievalGateway,
} from "@/pipeline/retrieval-gateway";
import {
  gateConversational,
  gateInsight,
  gateReflection,
  gateReflectiveSuggestion,
  type CitedConversationalOutput,
} from "@/pipeline/output-gate";
import {
  createMemoryRetriever,
  type MemoryRecord,
  type MemoryRetriever,
} from "@/retrieval/memory-retriever";
import type { SemanticSimilarityFn } from "@/retrieval/relevance-criterion";
import type {
  EmotionalEvent,
  Entry,
  Insight,
  MemorySnapshot,
  PastFactClaim,
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  RetrievalConfig,
  Settings,
  SupportingRecordId,
} from "@/types/index";

const TARGET_USER = "user-1";
const FOREIGN_USER = "user-2";
const NOW = 10_000;

const DEFAULT_SETTINGS: Settings = {
  user_id: TARGET_USER,
  proactive_care_enabled: true,
  inactivity_threshold_hours: 24,
  care_frequency_limit: 3,
  emotion_trigger_conditions: [],
  minimum_grounding_threshold: 3,
  retrieval_limit: 20,
};

// ---------------------------------------------------------------------------
// Snapshot fixtures
// ---------------------------------------------------------------------------

function makeEntry(id: string, userId: string, text: string, createdAt = 1_000): Entry {
  return {
    entry_id: id,
    user_id: userId,
    text,
    char_count: text.length,
    created_at: createdAt,
    image_attachment_ids: [],
  };
}

function makeEvent(id: string, userId: string, label: string, themes: string[]): EmotionalEvent {
  return {
    event_id: id,
    entry_id: "e-origin",
    user_id: userId,
    emotion: { label, valence: 0, themes },
    provenance: "text",
    recorded_at: 2_000,
  };
}

function makeRelation(id: string, userId: string, name: string, themes: string[]): RelationalMemory {
  return {
    relation_id: id,
    user_id: userId,
    person_key: name.toLowerCase(),
    display_name: name,
    themes,
    supporting_entry_ids: [],
    first_seen_at: 0,
    last_updated_at: 3_000,
  };
}

function makeInsight(id: string, userId: string, description: string): Insight {
  return {
    insight_id: id,
    user_id: userId,
    description,
    supporting_record_ids: [],
    pattern_key: "pattern",
    generated_at: 4_000,
    user_response: "none",
  };
}

function makeReflection(id: string, ids: SupportingRecordId[]): Reflection {
  return {
    reflection_id: id,
    user_id: TARGET_USER,
    request_type: "deliberation",
    options: [],
    leaning: "",
    observation_text: "you have weighed this before",
    supporting_record_ids: ids,
    generated_at: 5_000,
    user_response: "none",
  };
}

function makeSuggestion(id: string, ids: SupportingRecordId[]): ReflectiveSuggestion {
  return {
    suggestion_id: id,
    user_id: TARGET_USER,
    request_type: "guidance",
    inclination_text: "you tend to lean toward rest",
    outcome_projection: { description: "", marked_as_possibility: true },
    supporting_record_ids: ids,
    generated_at: 6_000,
    user_response: "none",
  };
}

/**
 * An empty-but-valid snapshot; individual tests fill the collections they need.
 * All ten citable collections plus the two singletons and settings are present.
 */
function emptySnapshot(): MemorySnapshot {
  return {
    profile: null,
    entries: [],
    imageAttachments: [],
    emotionalEvents: [],
    relationalMemories: [],
    insights: [],
    importBatches: [],
    taskPlans: [],
    auditRecords: [],
    personaModel: null,
    reflections: [],
    reflectiveSuggestions: [],
    settings: DEFAULT_SETTINGS,
  };
}

/**
 * Keyword-overlap similarity: scores 1 when any whitespace token of the input
 * appears (case-insensitively) in the record's content or themes, else 0.
 * Deterministic, so retrieval is reproducible (R17.7).
 */
const keywordSimilarity: SemanticSimilarityFn<MemoryRecord> = (input, record) => {
  const haystack = `${record.content} ${(record.themes ?? []).join(" ")}`.toLowerCase();
  const tokens = input.toLowerCase().split(/\s+/).filter((t) => t.length > 0);
  return tokens.some((token) => haystack.includes(token)) ? 1 : 0;
};

// ===========================================================================
// 1. Single prior-memory mechanism (R17.6)
// ===========================================================================

describe("Single prior-memory mechanism: Retrieval_Gateway wiring (R17.6)", () => {
  /** Build a gateway over the real retriever and a fixed snapshot. */
  function buildGateway(
    snapshot: MemorySnapshot,
    config: RetrievalConfig,
    retriever: MemoryRetriever = createMemoryRetriever({ similarity: keywordSimilarity }),
  ): { gateway: RetrievalGateway; loadSnapshot: ReturnType<typeof vi.fn> } {
    const loadSnapshot = vi.fn((_userId: string) => snapshot);
    const gateway = createRetrievalGateway({ retriever, loadSnapshot, config });
    return { gateway, loadSnapshot };
  }

  it("R17.6: all four consumer entry points funnel through one retrieval path (identical Retrieval_Sets)", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("e-1", TARGET_USER, "the marathon made me proud")];
    snapshot.emotionalEvents = [makeEvent("ev-1", TARGET_USER, "proud", ["running"])];
    const { gateway } = buildGateway(snapshot, { retrieval_limit: 20 });

    const input = "proud";
    const fromConversation = gateway.retrieveForConversation(input, TARGET_USER, NOW);
    const fromInsight = gateway.retrieveForInsight(input, TARGET_USER, NOW);
    const fromDeliberation = gateway.retrieveForDeliberation(input, TARGET_USER, NOW);
    const fromCare = gateway.retrieveForProactiveCare(input, TARGET_USER, NOW);
    const fromBase = gateway.retrieveFor(input, TARGET_USER, NOW);

    // Every consumer obtains exactly the same Retrieval_Set as the single path.
    expect(fromConversation).toEqual(fromBase);
    expect(fromInsight).toEqual(fromBase);
    expect(fromDeliberation).toEqual(fromBase);
    expect(fromCare).toEqual(fromBase);
  });

  it("R17.6: prior memory comes SOLELY from the Memory_Retriever's Retrieval_Set", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("e-1", TARGET_USER, "worried about the interview")];
    // Spy retriever returns a sentinel set; the gateway must return it as-is and
    // add nothing of its own (no separate store read, no extra injection).
    const sentinel: MemoryRecord[] = [
      { id: "sentinel", user_id: TARGET_USER, content: "from retriever only", timestamp: 1 },
    ];
    const retriever: MemoryRetriever = {
      rank: vi.fn(() => []),
      retrieve: vi.fn(() => sentinel),
    };
    const { gateway } = buildGateway(snapshot, { retrieval_limit: 20 }, retriever);

    const result = gateway.retrieveForConversation("interview", TARGET_USER, NOW);

    // The assembled context is exactly what the single retriever returned.
    expect(result).toBe(sentinel);
    expect(retriever.retrieve).toHaveBeenCalledTimes(1);
  });

  it("R17.6/R17.5: every consumer request loads the snapshot once and delegates to retrieve once", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("e-1", TARGET_USER, "calm walk")];
    const retrieveSpy = vi.fn((): MemoryRecord[] => []);
    const retriever: MemoryRetriever = { rank: vi.fn(() => []), retrieve: retrieveSpy };
    const { gateway, loadSnapshot } = buildGateway(snapshot, { retrieval_limit: 20 }, retriever);

    gateway.retrieveForConversation("calm", TARGET_USER, NOW);
    gateway.retrieveForInsight("calm", TARGET_USER, NOW);
    gateway.retrieveForDeliberation("calm", TARGET_USER, NOW);
    gateway.retrieveForProactiveCare("calm", TARGET_USER, NOW);

    // One snapshot load and one retrieve delegation per consumer request — no
    // alternate prior-memory path exists.
    expect(loadSnapshot).toHaveBeenCalledTimes(4);
    expect(retrieveSpy).toHaveBeenCalledTimes(4);
  });

  it("R17.5: the Retrieval_Set is drawn only from the User's own records (foreign records excluded)", () => {
    const snapshot = emptySnapshot();
    // Both users have a record matching the input "garden", but only the target
    // user's record may appear in the Retrieval_Set.
    snapshot.entries = [
      makeEntry("own", TARGET_USER, "the garden brings me peace"),
      makeEntry("foreign", FOREIGN_USER, "the garden is overgrown"),
    ];
    // Generous K so a foreign leak would surface rather than be truncated away.
    const { gateway } = buildGateway(snapshot, { retrieval_limit: 50 });

    const result = gateway.retrieveForConversation("garden", TARGET_USER, NOW);

    const ids = result.map((r) => r.id);
    expect(ids).toContain("own");
    expect(ids).not.toContain("foreign");
    for (const record of result) {
      expect(record.user_id).toBe(TARGET_USER);
    }
  });

  it("R17.3: the Retrieval_Set is bounded by the configured retrieval_limit (K)", () => {
    const snapshot = emptySnapshot();
    // Six relevant own records, all matching "focus".
    snapshot.entries = Array.from({ length: 6 }, (_, i) =>
      makeEntry(`e-${i}`, TARGET_USER, `focus session number ${i}`, 1_000 + i),
    );
    const K = 3;
    const { gateway } = buildGateway(snapshot, { retrieval_limit: K });

    const result = gateway.retrieveForInsight("focus", TARGET_USER, NOW);

    expect(result.length).toBeLessThanOrEqual(K);
    expect(result.length).toBe(K);
  });

  it("R17.8: an empty Retrieval_Set is returned when no own record is relevant", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("e-1", TARGET_USER, "thoughts about cooking")];
    snapshot.relationalMemories = [makeRelation("r-1", TARGET_USER, "Sam", ["travel"])];
    snapshot.insights = [makeInsight("i-1", TARGET_USER, "you enjoy mornings")];
    const { gateway } = buildGateway(snapshot, { retrieval_limit: 20 });

    // Nothing in memory shares a token with the input.
    const result = gateway.retrieveForDeliberation("astrophysics", TARGET_USER, NOW);

    expect(result).toEqual([]);
  });

  it("R17.7: identical (input, user, now) yields an identical Retrieval_Set across consumers", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [
      makeEntry("e-1", TARGET_USER, "the project deadline is stressful"),
      makeEntry("e-2", TARGET_USER, "deadline pressure again"),
    ];
    const { gateway } = buildGateway(snapshot, { retrieval_limit: 20 });

    const first = gateway.retrieveForConversation("deadline", TARGET_USER, NOW);
    const second = gateway.retrieveForProactiveCare("deadline", TARGET_USER, NOW);

    expect(second).toEqual(first);
  });
});

// ===========================================================================
// 2. Citation output gate (R19.1)
// ===========================================================================

describe("Citation output gate: unresolved citations gated before present/persist (R19.1)", () => {
  it("R19.2: an Insight citing an unresolved id has that citation dropped", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("real-entry", TARGET_USER, "a real memory")];

    const insight = makeInsight("ins-1", TARGET_USER, "you reflect often");
    insight.supporting_record_ids = ["real-entry", "ghost-id"];

    const { output, result } = gateInsight(insight, snapshot);

    // Only the resolvable citation survives into the gated output.
    expect(output.supporting_record_ids).toEqual(["real-entry"]);
    expect(result.retainedCitations).toEqual(["real-entry"]);
    // The original insight is not mutated.
    expect(insight.supporting_record_ids).toEqual(["real-entry", "ghost-id"]);
  });

  it("R19.1: a fully grounded Insight passes through with its citations intact", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("e-a", TARGET_USER, "first")];
    snapshot.emotionalEvents = [makeEvent("ev-b", TARGET_USER, "hopeful", [])];

    const insight = makeInsight("ins-2", TARGET_USER, "you grow steadily");
    insight.supporting_record_ids = ["e-a", "ev-b"];

    const { output, result } = gateInsight(insight, snapshot);

    expect(output.supporting_record_ids).toEqual(["e-a", "ev-b"]);
    expect(result.retainedCitations).toEqual(["e-a", "ev-b"]);
  });

  it("R19.2: a Reflection's unresolved citations are dropped, resolved ones retained", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("kept", TARGET_USER, "weighed this choice")];

    const reflection = makeReflection("ref-1", ["kept", "missing-1", "missing-2"]);
    const { output } = gateReflection(reflection, snapshot);

    expect(output.supporting_record_ids).toEqual(["kept"]);
  });

  it("R19.2: a Reflective_Suggestion's unresolved citations are dropped before persist", () => {
    const snapshot = emptySnapshot();
    snapshot.insights = [makeInsight("grounding", TARGET_USER, "rest pattern")];

    const suggestion = makeSuggestion("sug-1", ["grounding", "not-here"]);
    const { output } = gateReflectiveSuggestion(suggestion, snapshot);

    expect(output.supporting_record_ids).toEqual(["grounding"]);
  });

  it("R19.3: a conversational Past_Fact_Claim left ungrounded by a dropped citation is suppressed", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("real", TARGET_USER, "you said you slept poorly")];

    const groundedClaim: PastFactClaim = {
      text: "You told me you slept poorly last week.",
      supporting_record_id: "real",
    };
    const ungroundedClaim: PastFactClaim = {
      text: "You said you quit your job.",
      supporting_record_id: "fabricated",
    };
    const output: CitedConversationalOutput = {
      supporting_record_ids: ["real", "fabricated"],
      claims: [groundedClaim, ungroundedClaim],
    };

    const { output: gated, result } = gateConversational(output, snapshot);

    // The fabricated citation is dropped and its claim suppressed; the grounded
    // claim and its citation pass through.
    expect(gated.supporting_record_ids).toEqual(["real"]);
    expect(gated.claims).toEqual([groundedClaim]);
    expect(result.suppressedClaims).toEqual([ungroundedClaim]);
  });

  it("R19.3: a claim with no supporting id at all is suppressed", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("real", TARGET_USER, "grounded memory")];

    const claimWithoutCitation: PastFactClaim = { text: "You always feel this way." };
    const output: CitedConversationalOutput = {
      supporting_record_ids: ["real"],
      claims: [claimWithoutCitation],
    };

    const { output: gated, result } = gateConversational(output, snapshot);

    expect(gated.claims).toEqual([]);
    expect(result.suppressedClaims).toEqual([claimWithoutCitation]);
  });

  it("R19.1: a fully grounded conversational reply passes through unchanged", () => {
    const snapshot = emptySnapshot();
    snapshot.entries = [makeEntry("c-1", TARGET_USER, "first")];
    snapshot.emotionalEvents = [makeEvent("c-2", TARGET_USER, "anxious", [])];

    const claimA: PastFactClaim = { text: "You mentioned this.", supporting_record_id: "c-1" };
    const claimB: PastFactClaim = { text: "You felt anxious.", supporting_record_id: "c-2" };
    const output: CitedConversationalOutput = {
      supporting_record_ids: ["c-1", "c-2"],
      claims: [claimA, claimB],
    };

    const { output: gated, result } = gateConversational(output, snapshot);

    expect(gated.supporting_record_ids).toEqual(["c-1", "c-2"]);
    expect(gated.claims).toEqual([claimA, claimB]);
    expect(result.suppressedClaims).toEqual([]);
  });

  it("R19.1: when ALL citations are unresolvable, every citation and claim is gated out", () => {
    const snapshot = emptySnapshot(); // no records persisted at all

    const claim: PastFactClaim = { text: "You said X.", supporting_record_id: "ghost" };
    const output: CitedConversationalOutput = {
      supporting_record_ids: ["ghost", "phantom"],
      claims: [claim],
    };

    const { output: gated, result } = gateConversational(output, snapshot);

    expect(gated.supporting_record_ids).toEqual([]);
    expect(gated.claims).toEqual([]);
    expect(result.suppressedClaims).toEqual([claim]);
  });
});
