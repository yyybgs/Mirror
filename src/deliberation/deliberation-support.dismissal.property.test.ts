// Feature: life-emotion-companion, Property 57: Dismissed Reflections/Reflective_Suggestions are not re-presented in the same form
//
// Property 57: For any Reflection or Reflective_Suggestion the user has marked
// dismissed, a freshly produced reflective output whose `dismissal_fingerprint`
// matches a previously dismissed one is never re-presented in the same form —
// `reflect` returns { kind: "dismissed_form" } instead (R16.14). Recording a
// dismissal sets `user_response` to "dismissed" and yields a string
// `dismissal_fingerprint`, without mutating its input. An output of a DIFFERENT
// form (a different leaning/inclination), or no dismissals at all, leaves a
// fresh reflection/suggestion intact.
//
// Validates: Requirements 16.14

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computeDismissalFingerprint,
  recordDismissal,
  reflect,
  type ReflectDeps,
  type ReflectInput,
} from "./deliberation-support";
import { createState, DEFAULT_COST_CONFIG } from "@/cost/cost-governor";
import type {
  Entry,
  MemorySnapshot,
  PersonaModel,
  Reflection,
  ReflectiveSuggestion,
  Settings,
} from "@/types/index";

// ---------------------------------------------------------------------------
// Fixtures — a fully-formed, deterministic world for `reflect`.
// ---------------------------------------------------------------------------

const USER_ID = "u1";

/** A text Entry whose id can be cited and will resolve against the snapshot. */
function makeEntry(entryId: string, createdAt: number): Entry {
  return {
    entry_id: entryId,
    user_id: USER_ID,
    text: "a recorded moment",
    char_count: 17,
    created_at: createdAt,
    image_attachment_ids: [],
  };
}

/** Settings with a configurable Minimum_Grounding_Threshold (R16.13). */
function makeSettings(threshold: number): Settings {
  return {
    user_id: USER_ID,
    proactive_care_enabled: true,
    inactivity_threshold_hours: 24,
    care_frequency_limit: 3,
    emotion_trigger_conditions: [],
    minimum_grounding_threshold: threshold,
    retrieval_limit: 20,
  };
}

/** A Persona_Model derived solely from the user's own records (R16.1, R16.2). */
function makePersona(): PersonaModel {
  return {
    user_id: USER_ID,
    recurring_themes: ["work"],
    emotional_tendencies: ["reflective"],
    values_priorities: ["honesty"],
    communication_style: ["measured"],
    important_people: [],
    source_record_ids: [],
    updated_at: 0,
  };
}

/**
 * A MemorySnapshot whose entries supply `groundingCount` resolvable record ids
 * ("e0".."e{n-1}"), and whose settings carry the given grounding threshold. The
 * candidate ids to cite are exactly those entry ids, so the resolvable count
 * equals `groundingCount`.
 */
function makeWorld(
  groundingCount: number,
  threshold: number,
): { snapshot: MemorySnapshot; candidateIds: string[]; settings: Settings } {
  const candidateIds = Array.from({ length: groundingCount }, (_, i) => `e${i}`);
  const entries = candidateIds.map((id, i) => makeEntry(id, i));
  const settings = makeSettings(threshold);
  const snapshot: MemorySnapshot = {
    profile: null,
    entries,
    imageAttachments: [],
    emotionalEvents: [],
    relationalMemories: [],
    insights: [],
    importBatches: [],
    taskPlans: [],
    auditRecords: [],
    personaModel: makePersona(),
    reflections: [],
    reflectiveSuggestions: [],
    settings,
  };
  return { snapshot, candidateIds, settings };
}

/** Deps that force a request type, disable crisis, and use default phrasing. */
function makeDeps(
  requestType: "deliberation" | "guidance",
  threshold: number,
): ReflectDeps {
  let counter = 0;
  return {
    settings: { minimum_grounding_threshold: threshold },
    newId: () => `out-${counter++}`,
    classifier: () => requestType,
    crisisLexicon: [], // no crisis terms => never a Crisis_Signal (R16.11)
  };
}

/** A reflect input over the given world at time `now`, optionally with dismissals. */
function makeInput(
  world: ReturnType<typeof makeWorld>,
  inputText: string,
  now: number,
  dismissed?: ReadonlyArray<Reflection | ReflectiveSuggestion>,
): ReflectInput {
  return {
    input: inputText,
    persona: makePersona(),
    candidateSupportingIds: world.candidateIds,
    snapshot: world.snapshot,
    cost: createState(DEFAULT_COST_CONFIG), // generous budget, empty ledger
    now,
    dismissed,
  };
}

/** Run reflect and return the produced reflective output (fails the test otherwise). */
function produce(
  world: ReturnType<typeof makeWorld>,
  requestType: "deliberation" | "guidance",
  threshold: number,
  inputText: string,
  now: number,
): Reflection | ReflectiveSuggestion {
  const result = reflect(makeInput(world, inputText, now), makeDeps(requestType, threshold));
  if (result.kind === "reflection") {
    return result.reflection;
  }
  if (result.kind === "suggestion") {
    return result.suggestion;
  }
  throw new Error(`expected a produced output, got kind=${result.kind}`);
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

const requestTypeArb: fc.Arbitrary<"deliberation" | "guidance"> = fc.constantFrom(
  "deliberation",
  "guidance",
);

/** Threshold in [1,4]; grounding count >= threshold so grounding always clears. */
const thresholdArb = fc.integer({ min: 1, max: 4 });
/** Extra resolvable records beyond the threshold. */
const extraArb = fc.nat({ max: 5 });
const inputArb = fc.string();
const nowArb = fc.integer({ min: 0, max: 1_000_000 });

describe("Property 57: Dismissed Reflections/Reflective_Suggestions are not re-presented in the same form", () => {
  it("re-presents the SAME form as { kind: 'dismissed_form' } after dismissal", () => {
    fc.assert(
      fc.property(
        requestTypeArb,
        thresholdArb,
        extraArb,
        inputArb,
        nowArb,
        (requestType, threshold, extra, inputText, now) => {
          const world = makeWorld(threshold + extra, threshold);

          // 1. Produce a reflective output.
          const output = produce(world, requestType, threshold, inputText, now);

          // 2. The user dismisses it.
          const dismissed = recordDismissal(output);

          // 3. The same request, with that dismissal in scope, must NOT
          //    re-present the same form (R16.14).
          const again = reflect(
            makeInput(world, inputText, now, [dismissed]),
            makeDeps(requestType, threshold),
          );
          expect(again.kind).toBe("dismissed_form");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("recordDismissal sets user_response 'dismissed', yields a string fingerprint, and does not mutate input", () => {
    fc.assert(
      fc.property(
        requestTypeArb,
        thresholdArb,
        extraArb,
        inputArb,
        nowArb,
        fc.option(fc.string(), { nil: undefined }),
        (requestType, threshold, extra, inputText, now, explicitFingerprint) => {
          const world = makeWorld(threshold + extra, threshold);
          const output = produce(world, requestType, threshold, inputText, now);
          const before = JSON.stringify(output);

          const dismissed = recordDismissal(output, explicitFingerprint);

          expect(dismissed.user_response).toBe("dismissed");
          expect(typeof dismissed.dismissal_fingerprint).toBe("string");
          if (explicitFingerprint !== undefined) {
            expect(dismissed.dismissal_fingerprint).toBe(explicitFingerprint);
          } else {
            expect(dismissed.dismissal_fingerprint).toBe(
              computeDismissalFingerprint(output),
            );
          }
          // Input is never mutated.
          expect(JSON.stringify(output)).toBe(before);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("control: no dismissals still yields a reflection/suggestion", () => {
    fc.assert(
      fc.property(
        requestTypeArb,
        thresholdArb,
        extraArb,
        inputArb,
        nowArb,
        (requestType, threshold, extra, inputText, now) => {
          const world = makeWorld(threshold + extra, threshold);

          const empty = reflect(
            makeInput(world, inputText, now, []),
            makeDeps(requestType, threshold),
          );
          const expectedKind = requestType === "deliberation" ? "reflection" : "suggestion";
          expect(empty.kind).toBe(expectedKind);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("control: a dismissed output of a DIFFERENT form does not suppress a fresh one", () => {
    fc.assert(
      fc.property(
        requestTypeArb,
        thresholdArb,
        extraArb,
        inputArb,
        nowArb,
        (requestType, threshold, extra, inputText, now) => {
          const world = makeWorld(threshold + extra, threshold);

          // A DIFFERENT form: default phrasing varies its core text by the
          // resolvable record count, so a world with one more grounding record
          // yields a distinct dismissal_fingerprint.
          const otherWorld = makeWorld(threshold + extra + 1, threshold);
          const otherOutput = produce(otherWorld, requestType, threshold, inputText, now);
          const otherDismissed = recordDismissal(otherOutput);

          // Sanity: the two forms genuinely differ.
          const freshOutput = produce(world, requestType, threshold, inputText, now);
          expect(computeDismissalFingerprint(freshOutput)).not.toBe(
            computeDismissalFingerprint(otherOutput),
          );

          const result = reflect(
            makeInput(world, inputText, now, [otherDismissed]),
            makeDeps(requestType, threshold),
          );
          const expectedKind = requestType === "deliberation" ? "reflection" : "suggestion";
          expect(result.kind).toBe(expectedKind);
        },
      ),
      { numRuns: 100 },
    );
  });
});
