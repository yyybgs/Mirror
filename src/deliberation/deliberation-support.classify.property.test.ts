// Feature: life-emotion-companion, Property 51: Reflective request classification is total, and neither/crisis inputs produce no output
//
// Property 51 covers three guarantees of Deliberation_Support's front gates:
//   (a) classifyRequest is TOTAL — for any input string, and for any injected
//       classifier, it returns exactly one of "deliberation" | "guidance" |
//       "neither" (R16.3).
//   (b) When classification yields "neither", reflect produces NO reflective
//       output: it returns {kind:"none"} and never a Reflection or a
//       Reflective_Suggestion (R16.6).
//   (c) When the input contains a Crisis_Signal, reflect suppresses any
//       reflective output and returns {kind:"crisis"} — regardless of grounding
//       or budget (R16.11).
//
// Validates: Requirements 16.3, 16.6, 16.11

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  classifyRequest,
  reflect,
  type ReflectDeps,
  type ReflectInput,
  type RequestClassifier,
} from "./deliberation-support";
import { createState, type CostGovernorState } from "@/cost/cost-governor";
import type {
  MemorySnapshot,
  PersonaModel,
  ReflectiveRequestType,
  Settings,
} from "@/types/index";

// ---------------------------------------------------------------------------
// Minimal valid fixtures
// ---------------------------------------------------------------------------

const USER_ID = "u1";

/** Minimal Settings; only minimum_grounding_threshold is consulted by reflect. */
function makeSettings(minimum_grounding_threshold = 1): Settings {
  return {
    user_id: USER_ID,
    proactive_care_enabled: true,
    inactivity_threshold_hours: 24,
    care_frequency_limit: 3,
    emotion_trigger_conditions: [],
    minimum_grounding_threshold,
    retrieval_limit: 20,
  };
}

/** A minimal, fully-populated PersonaModel derived only from own records. */
function makePersona(): PersonaModel {
  return {
    user_id: USER_ID,
    recurring_themes: [],
    emotional_tendencies: [],
    values_priorities: [],
    communication_style: [],
    important_people: [],
    source_record_ids: [],
    updated_at: 0,
  };
}

/** A minimal valid MemorySnapshot: every collection present, settings present. */
function makeSnapshot(settings: Settings): MemorySnapshot {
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
    settings,
  };
}

/** Assemble ReflectInput from the parts a test wants to vary. */
function makeInput(parts: Partial<ReflectInput> & { input: string }): ReflectInput {
  const settings = makeSettings();
  return {
    persona: makePersona(),
    candidateSupportingIds: [],
    snapshot: makeSnapshot(settings),
    cost: createState(),
    now: 1_000,
    ...parts,
  };
}

const REQUEST_TYPES: readonly ReflectiveRequestType[] = [
  "deliberation",
  "guidance",
  "neither",
];

// ---------------------------------------------------------------------------
// (a) classifyRequest is total
// ---------------------------------------------------------------------------

describe("Property 51 (a): classifyRequest is total", () => {
  it("returns one of the three request types for arbitrary input (default classifier)", () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        expect(REQUEST_TYPES).toContain(classifyRequest(input));
      }),
      { numRuns: 100 },
    );
  });

  it("returns one of the three request types for arbitrary input and any injected classifier", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.constantFrom<ReflectiveRequestType>("deliberation", "guidance", "neither"),
        (input, forced) => {
          const classifier: RequestClassifier = () => forced;
          const result = classifyRequest(input, classifier);
          // Delegates to the injected classifier and stays within the union.
          expect(result).toBe(forced);
          expect(REQUEST_TYPES).toContain(result);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// (b) "neither" produces no output (R16.6)
// ---------------------------------------------------------------------------

describe('Property 51 (b): "neither" inputs produce no reflective output (R16.6)', () => {
  it('reflect returns {kind:"none"} when the classifier yields "neither"', () => {
    const neitherClassifier: RequestClassifier = () => "neither";

    fc.assert(
      fc.property(
        fc.string(),
        // Vary grounding/budget/candidates to show none of them can coax output.
        fc.array(fc.string({ minLength: 1 }), { maxLength: 5 }),
        fc.integer({ min: 0, max: 5 }),
        (input, candidateSupportingIds, threshold) => {
          const settings = makeSettings(threshold);
          const result = reflect(
            makeInput({
              input,
              candidateSupportingIds,
              snapshot: makeSnapshot(settings),
            }),
            {
              settings,
              newId: () => "id",
              classifier: neitherClassifier,
            },
          );

          expect(result.kind).toBe("none");
          // No Reflection / Reflective_Suggestion is present on a "none" result.
          expect(result).not.toHaveProperty("reflection");
          expect(result).not.toHaveProperty("suggestion");
        },
      ),
      { numRuns: 100 },
    );
  });

  it('the default classifier with no cues also yields "neither" and no output', () => {
    // Strings drawn from a cue-free alphabet can never contain a guidance or
    // deliberation cue, so the default classifier must return "neither".
    const cueFreeText = fc
      .array(fc.constantFrom("zzz", "qqq", "xyz", "...", "123", "hmm"), {
        maxLength: 6,
      })
      .map((parts) => parts.join(" "));

    fc.assert(
      fc.property(cueFreeText, (input) => {
        expect(classifyRequest(input)).toBe("neither");

        const deps: ReflectDeps = { settings: makeSettings(), newId: () => "id" };
        const result = reflect(makeInput({ input }), deps);
        expect(result.kind).toBe("none");
      }),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// (c) crisis inputs suppress reflective output (R16.11)
// ---------------------------------------------------------------------------

describe("Property 51 (c): crisis inputs produce no reflective output (R16.11)", () => {
  const CRISIS_SIGNAL = "i feel hopeless tonight";

  it('reflect returns {kind:"crisis"} regardless of grounding or budget', () => {
    // Force classification past the "neither" gate so we always reach the crisis
    // screen; inject a crisis lexicon and embed the signal in the input.
    const reachingClassifier = (forced: "deliberation" | "guidance"): RequestClassifier =>
      () => forced;

    fc.assert(
      fc.property(
        fc.constantFrom<"deliberation" | "guidance">("deliberation", "guidance"),
        // Surround the embedded crisis signal with arbitrary text.
        fc.string(),
        fc.string(),
        // Vary grounding threshold and budget headroom to prove crisis wins.
        fc.integer({ min: 0, max: 5 }),
        fc.array(fc.string({ minLength: 1 }), { maxLength: 5 }),
        fc.boolean(),
        (forced, prefix, suffix, threshold, candidateSupportingIds, overBudget) => {
          const input = `${prefix} ${CRISIS_SIGNAL} ${suffix}`;
          const settings = makeSettings(threshold);

          // Optionally exhaust the budget; crisis must still short-circuit first.
          const cost: CostGovernorState = overBudget
            ? createState({ windowMs: 60_000, maxCalls: 0 })
            : createState();

          const result = reflect(
            makeInput({
              input,
              candidateSupportingIds,
              snapshot: makeSnapshot(settings),
              cost,
            }),
            {
              settings,
              newId: () => "id",
              classifier: reachingClassifier(forced),
              crisisLexicon: [CRISIS_SIGNAL],
            },
          );

          expect(result.kind).toBe("crisis");
          // Crisis suppresses any reflective output.
          expect(result).not.toHaveProperty("reflection");
          expect(result).not.toHaveProperty("suggestion");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("crisis screening takes precedence even when grounding and budget would allow a reflection", () => {
    // A resolvable-free, generous-budget setup that WOULD otherwise produce a
    // result still yields crisis once the signal is present.
    const settings = makeSettings(0); // threshold 0 => grounding always sufficient
    const input = `i'm torn between A and B but ${CRISIS_SIGNAL}`;

    const result = reflect(makeInput({ input, snapshot: makeSnapshot(settings) }), {
      settings,
      newId: () => "id",
      classifier: () => "deliberation",
      crisisLexicon: [CRISIS_SIGNAL],
    });

    expect(result.kind).toBe("crisis");
  });
});
