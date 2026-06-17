// Feature: life-emotion-companion, Property 52: A Guidance_Request yields exactly one Reflective_Suggestion with exactly one Outcome_Projection
//
// Property 52: For a Guidance_Request (classifier => "guidance") that is not a
// crisis, is sufficiently grounded (the resolvable cited records meet the
// Minimum_Grounding_Threshold), and is within budget, `reflect` produces exactly
// one Reflective_Suggestion carrying exactly one Outcome_Projection (R16.4,
// R16.5). Concretely, across arbitrary inputs and grounded citation sets:
//   - result.kind === "suggestion" (exactly one Reflective_Suggestion);
//   - suggestion.request_type === "guidance" (produced only for guidance, R16.4);
//   - suggestion.outcome_projection is a SINGLE OutcomeProjection object (not an
//     array) whose marked_as_possibility === true (exactly one possibility, R16.5);
//   - suggestion.supporting_record_ids is non-empty and every id resolves in the
//     snapshot (cited grounding is real, R16.8);
//   - inclination_text is a non-empty string (the user's own inclination, R16.4).
// "Exactly one" outcome projection is enforced structurally: the
// ReflectiveSuggestion type carries a single OutcomeProjection field, not an
// array, so a value of that type cannot carry zero or many projections.
//
// Validates: Requirements 16.4, 16.5

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  reflect,
  type ReflectDeps,
  type ReflectInput,
  type RequestClassifier,
} from "./deliberation-support";
import { buildIdResolver } from "@/citation/citation-verifier";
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

/** A text Entry whose entry_id is a citable Supporting_Record_Id in the snapshot. */
function makeEntry(id: SupportingRecordId): Entry {
  return {
    entry_id: id,
    user_id: USER_ID,
    text: "an own record",
    char_count: 13,
    created_at: 0,
    image_attachment_ids: [],
  };
}

/**
 * A valid MemorySnapshot whose `entries` carry exactly `groundedIds` as their
 * primary ids, so each of those ids resolves via the Citation_Verifier (R16.8).
 */
function makeSnapshot(settings: Settings, groundedIds: readonly SupportingRecordId[]): MemorySnapshot {
  return {
    profile: null,
    entries: groundedIds.map(makeEntry),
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

/** A classifier that always routes to the Guidance_Request branch (R16.4). */
const guidanceClassifier: RequestClassifier = () => "guidance";

/** Distinct, resolvable Supporting_Record_Ids (a "g"-prefixed namespace). */
const groundedId: fc.Arbitrary<SupportingRecordId> = fc
  .integer({ min: 0, max: 50 })
  .map((n) => `g${n}`);

// ---------------------------------------------------------------------------
// Property 52
// ---------------------------------------------------------------------------

describe("Property 52: a Guidance_Request yields exactly one Reflective_Suggestion with exactly one Outcome_Projection", () => {
  it("produces one suggestion carrying one possibility-marked projection, grounded in resolvable records (R16.4, R16.5, R16.8)", () => {
    fc.assert(
      fc.property(
        // Arbitrary user input — the guidance classifier forces the branch.
        fc.string(),
        // A non-empty set of distinct resolvable citation ids.
        fc.uniqueArray(groundedId, { minLength: 1, maxLength: 8 }),
        // Threshold at or below the number of resolvable records, so grounding holds.
        fc.integer({ min: 0, max: 8 }),
        fc.context(),
        (input, groundedIds, thresholdSeed, ctx) => {
          // Keep the threshold satisfiable: never demand more than we ground.
          const threshold = Math.min(thresholdSeed, groundedIds.length);
          const settings = makeSettings(threshold);
          const snapshot = makeSnapshot(settings, groundedIds);

          const reflectInput: ReflectInput = {
            input,
            persona: makePersona(),
            candidateSupportingIds: groundedIds,
            snapshot,
            // Generous, non-crisis budget so the cost gate never blocks.
            cost: createState({ windowMs: 60_000, maxCalls: 1_000 }),
            now: 1_000,
          };
          const deps: ReflectDeps = {
            settings,
            newId: () => "sugg-1",
            classifier: guidanceClassifier,
          };

          const result = reflect(reflectInput, deps);

          ctx.log(`kind=${result.kind} grounded=${groundedIds.length} threshold=${threshold}`);

          // Exactly one Reflective_Suggestion is produced (R16.4).
          expect(result.kind).toBe("suggestion");
          if (result.kind !== "suggestion") {
            return;
          }
          const suggestion = result.suggestion;

          // Produced only for a Guidance_Request (R16.4).
          expect(suggestion.request_type).toBe("guidance");

          // Exactly one Outcome_Projection: a single object (not an array),
          // explicitly marked as one possibility (R16.5).
          expect(Array.isArray(suggestion.outcome_projection)).toBe(false);
          expect(typeof suggestion.outcome_projection).toBe("object");
          expect(suggestion.outcome_projection).not.toBeNull();
          expect(suggestion.outcome_projection.marked_as_possibility).toBe(true);
          expect(typeof suggestion.outcome_projection.description).toBe("string");

          // The inclination is a non-empty observation of the user's own tendency.
          expect(typeof suggestion.inclination_text).toBe("string");
          expect(suggestion.inclination_text.length).toBeGreaterThan(0);

          // Citations are non-empty and every id resolves in the snapshot (R16.8).
          const known = buildIdResolver(snapshot);
          expect(suggestion.supporting_record_ids.length).toBeGreaterThan(0);
          for (const id of suggestion.supporting_record_ids) {
            expect(known.has(id)).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // --- Concrete example (documenting representative behavior) ---

  it("returns a single guidance suggestion with one possibility-marked projection (R16.4, R16.5)", () => {
    const settings = makeSettings(1);
    const snapshot = makeSnapshot(settings, ["g1", "g2"]);

    const result = reflect(
      {
        input: "what should i do about the new role?",
        persona: makePersona(),
        candidateSupportingIds: ["g1", "g2"],
        snapshot,
        cost: createState(),
        now: 5_000,
      },
      { settings, newId: () => "sugg-1", classifier: guidanceClassifier },
    );

    expect(result.kind).toBe("suggestion");
    if (result.kind !== "suggestion") {
      return;
    }
    expect(result.suggestion.request_type).toBe("guidance");
    expect(result.suggestion.outcome_projection.marked_as_possibility).toBe(true);
    expect(result.suggestion.supporting_record_ids).toEqual(["g1", "g2"]);
    expect(result.suggestion.inclination_text.length).toBeGreaterThan(0);
  });
});
