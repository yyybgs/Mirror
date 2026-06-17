// Feature: life-emotion-companion, Property 54: Below-threshold inputs yield an insufficient-history result, never a fabricated leaning
//
// Property 54 covers Deliberation_Support's grounding gate (R16.13):
//   (a) hasSufficientGrounding is exactly the `count >= threshold` predicate for
//       any non-negative integer count/threshold.
//   (b) When the number of RESOLVABLE candidate supporting records is strictly
//       below settings.minimum_grounding_threshold, reflect returns
//       {kind:"insufficient_history", groundingCount, threshold} — with
//       groundingCount equal to the count of resolvable ids and threshold equal
//       to the configured minimum — and produces NO Reflection /
//       Reflective_Suggestion (never a fabricated leaning).
//   (c) Control: once the resolvable count meets the threshold (and the input is
//       a non-crisis deliberation/guidance request under budget), a reflective
//       output IS produced.
//
// Validates: Requirements 16.13

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  hasSufficientGrounding,
  reflect,
  type ReflectInput,
  type RequestClassifier,
} from "./deliberation-support";
import { createState } from "@/cost/cost-governor";
import type {
  Entry,
  MemorySnapshot,
  PersonaModel,
  Settings,
  SupportingRecordId,
} from "@/types/index";

// ---------------------------------------------------------------------------
// Minimal valid fixtures
// ---------------------------------------------------------------------------

const USER_ID = "u1";

/** A benign, non-crisis input; classification is forced via an injected classifier. */
const BENIGN_INPUT = "i'm weighing a couple of options";

/** Minimal Settings; only minimum_grounding_threshold is consulted by reflect. */
function makeSettings(minimum_grounding_threshold: number): Settings {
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

/** A minimal Entry whose entry_id makes the given id resolvable in the snapshot. */
function makeEntry(id: SupportingRecordId): Entry {
  return {
    entry_id: id,
    user_id: USER_ID,
    text: "x",
    char_count: 1,
    created_at: 0,
    image_attachment_ids: [],
  };
}

/**
 * A minimal valid MemorySnapshot. The provided ids are seeded as Entries so they
 * RESOLVE through the Citation_Verifier; every other collection is empty.
 */
function makeSnapshot(settings: Settings, resolvableIds: readonly SupportingRecordId[]): MemorySnapshot {
  return {
    profile: null,
    entries: resolvableIds.map(makeEntry),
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

/** Distinct ids that WILL be seeded into the snapshot (resolvable namespace). */
const resolvableId: fc.Arbitrary<SupportingRecordId> = fc
  .integer({ min: 0, max: 50 })
  .map((n) => `r${n}`);

/** Distinct ids that are NEVER seeded — a disjoint namespace, so unresolvable. */
const unresolvableId: fc.Arbitrary<SupportingRecordId> = fc
  .integer({ min: 0, max: 50 })
  .map((n) => `x${n}`);

const FORCED_TYPES = ["deliberation", "guidance"] as const;

// ---------------------------------------------------------------------------
// (a) hasSufficientGrounding is the (count >= threshold) predicate
// ---------------------------------------------------------------------------

describe("Property 54 (a): hasSufficientGrounding === (count >= threshold) (R16.13)", () => {
  it("matches the >= predicate for arbitrary non-negative integers", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 1000 }),
        fc.nat({ max: 1000 }),
        (count, threshold) => {
          expect(hasSufficientGrounding(count, threshold)).toBe(count >= threshold);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// (b) Below-threshold => insufficient_history, never a fabricated leaning
// ---------------------------------------------------------------------------

describe("Property 54 (b): below-threshold inputs yield insufficient_history (R16.13)", () => {
  it("returns insufficient_history with the resolvable count and configured threshold, and no leaning", () => {
    fc.assert(
      fc.property(
        // Forced classification past the "neither" gate.
        fc.constantFrom(...FORCED_TYPES),
        // Distinct resolvable ids (these get seeded into the snapshot).
        fc.uniqueArray(resolvableId, { maxLength: 6 }),
        // Distinct unresolvable ids (decoys; never seeded).
        fc.uniqueArray(unresolvableId, { maxLength: 6 }),
        // Strictly-positive gap so threshold > resolvable count guarantees below.
        fc.integer({ min: 1, max: 5 }),
        (forced, resolvableIds, unresolvableIds, gap) => {
          const groundingCount = resolvableIds.length; // distinct => resolvable count
          const threshold = groundingCount + gap; // strictly greater => below threshold
          const settings = makeSettings(threshold);

          // Candidates mix resolvable + decoys; resolvable count stays below threshold.
          const candidateSupportingIds = [...resolvableIds, ...unresolvableIds];

          const classifier: RequestClassifier = () => forced;
          const input: ReflectInput = {
            input: BENIGN_INPUT,
            persona: makePersona(),
            candidateSupportingIds,
            snapshot: makeSnapshot(settings, resolvableIds),
            cost: createState(), // generous default budget (100/hr)
            now: 1_000,
          };

          const result = reflect(input, {
            settings,
            newId: () => "id",
            classifier,
            crisisLexicon: [], // guarantee non-crisis
          });

          expect(result.kind).toBe("insufficient_history");
          if (result.kind === "insufficient_history") {
            expect(result.groundingCount).toBe(groundingCount);
            expect(result.threshold).toBe(threshold);
          }
          // Never a fabricated leaning: no Reflection / Reflective_Suggestion.
          expect(result).not.toHaveProperty("reflection");
          expect(result).not.toHaveProperty("suggestion");
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// (c) Control: at/above threshold a reflective output is produced
// ---------------------------------------------------------------------------

describe("Property 54 (c): at/above threshold a reflective output is produced", () => {
  it("produces a reflection (deliberation) or suggestion (guidance) when resolvable count >= threshold", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FORCED_TYPES),
        // At least one resolvable id so a non-trivial grounding exists.
        fc.uniqueArray(resolvableId, { minLength: 1, maxLength: 6 }),
        fc.uniqueArray(unresolvableId, { maxLength: 4 }),
        (forced, resolvableIds, unresolvableIds) => {
          const groundingCount = resolvableIds.length;
          // Threshold at or below the resolvable count => grounding sufficient.
          const threshold = Math.max(0, groundingCount - 1);
          const settings = makeSettings(threshold);

          const classifier: RequestClassifier = () => forced;
          const input: ReflectInput = {
            input: BENIGN_INPUT,
            persona: makePersona(),
            candidateSupportingIds: [...resolvableIds, ...unresolvableIds],
            snapshot: makeSnapshot(settings, resolvableIds),
            cost: createState(),
            now: 1_000,
          };

          const result = reflect(input, {
            settings,
            newId: () => "id",
            classifier,
            crisisLexicon: [],
          });

          const expectedKind = forced === "deliberation" ? "reflection" : "suggestion";
          expect(result.kind).toBe(expectedKind);
          if (result.kind === "reflection") {
            expect(result.reflection.supporting_record_ids).toEqual(resolvableIds);
          } else if (result.kind === "suggestion") {
            expect(result.suggestion.supporting_record_ids).toEqual(resolvableIds);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // --- Concrete examples (documenting representative behavior) ---

  it("below threshold: one resolvable record, threshold 2 => insufficient_history (R16.13)", () => {
    const settings = makeSettings(2);
    const result = reflect(
      {
        input: BENIGN_INPUT,
        persona: makePersona(),
        candidateSupportingIds: ["r1", "x9"],
        snapshot: makeSnapshot(settings, ["r1"]),
        cost: createState(),
        now: 1_000,
      },
      { settings, newId: () => "id", classifier: () => "deliberation", crisisLexicon: [] },
    );
    expect(result.kind).toBe("insufficient_history");
    if (result.kind === "insufficient_history") {
      expect(result.groundingCount).toBe(1);
      expect(result.threshold).toBe(2);
    }
    expect(result).not.toHaveProperty("reflection");
  });

  it("at threshold: two resolvable records, threshold 2 => a reflection is produced", () => {
    const settings = makeSettings(2);
    const result = reflect(
      {
        input: BENIGN_INPUT,
        persona: makePersona(),
        candidateSupportingIds: ["r1", "r2"],
        snapshot: makeSnapshot(settings, ["r1", "r2"]),
        cost: createState(),
        now: 1_000,
      },
      { settings, newId: () => "id", classifier: () => "deliberation", crisisLexicon: [] },
    );
    expect(result.kind).toBe("reflection");
  });
});
