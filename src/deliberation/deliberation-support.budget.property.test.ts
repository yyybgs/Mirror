// Feature: life-emotion-companion, Property 55: Persona-building and reflection LLM calls are counted against the budget and blockable
//
// Property 55 (R16.12): Deliberation_Support's reflective phrasing call is a
// budgeted, blockable LLM call recorded against the Cost_Governor. For a
// classified (deliberation/guidance), non-crisis request with sufficient
// resolvable grounding:
//   (a) GIVEN a fresh, generous budget, `reflect` produces a Reflection (for a
//       Deliberation_Request) or a Reflective_Suggestion (for a
//       Guidance_Request) AND the returned `result.cost` records EXACTLY one
//       additional in-window call at `now` (countInWindow grows by 1) whose
//       recorded caller is "deliberation".
//   (b) GIVEN a budget already at its `maxCalls` limit at `now` (so a non-crisis
//       `canCall` is not allowed), `reflect` returns `{ kind: "blocked",
//       reason: "budget" }` and produces NO Reflection or Reflective_Suggestion.
//
// Validates: Requirements 16.12

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canCall,
  countInWindow,
  createState,
  record as recordCall,
  type CostGovernorState,
} from "@/cost/cost-governor";
import {
  recordDismissal,
  reflect,
  type ReflectDeps,
  type ReflectInput,
} from "./deliberation-support";
import type { Reflection, ReflectiveSuggestion } from "@/types/index";
import type {
  CallRecord,
  Entry,
  MemorySnapshot,
  PersonaModel,
  ReflectiveRequestType,
  Settings,
} from "@/types/index";

const NUM_RUNS = 100;

/** Placeholder settings; only `minimum_grounding_threshold` matters to reflect. */
function makeSettings(threshold: number): Settings {
  return {
    user_id: "u-1",
    proactive_care_enabled: true,
    inactivity_threshold_hours: 24,
    care_frequency_limit: 3,
    emotion_trigger_conditions: [],
    minimum_grounding_threshold: threshold,
    retrieval_limit: 20,
  };
}

/** A minimal Entry whose `entry_id` is a resolvable Supporting_Record_Id. */
function makeEntry(id: string): Entry {
  return {
    entry_id: id,
    user_id: "u-1",
    text: "an ordinary day",
    char_count: 14,
    created_at: 1_000,
    image_attachment_ids: [],
  };
}

/** A snapshot whose only citable records are the supplied entries. */
function makeSnapshot(entries: Entry[], settings: Settings): MemorySnapshot {
  return {
    profile: null,
    entries,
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

/** A minimal Persona_Model (own records only). */
const persona: PersonaModel = {
  user_id: "u-1",
  recurring_themes: [],
  emotional_tendencies: [],
  values_priorities: [],
  communication_style: [],
  important_people: [],
  source_record_ids: [],
  updated_at: 0,
};

/** A deterministic id generator for the produced output. */
function makeNewId(): () => string {
  let n = 0;
  return () => `out-${n++}`;
}

/** Either reflective request type that produces a budgeted call (R16.3, R16.4). */
const requestTypeArb = fc.constantFrom<Exclude<ReflectiveRequestType, "neither">>(
  "deliberation",
  "guidance",
);

/**
 * A grounded scenario: a non-crisis input, a forced request type, a grounding
 * threshold, and at least `threshold` distinct resolvable entry ids cited as
 * candidates. The crisis lexicon is emptied so any generated input string is
 * guaranteed non-crisis (R16.11 not in play), isolating the cost gate (R16.12).
 */
const scenarioArb = fc
  .record({
    input: fc.string({ maxLength: 40 }),
    requestType: requestTypeArb,
    threshold: fc.integer({ min: 1, max: 5 }),
    extra: fc.integer({ min: 0, max: 6 }),
    now: fc.integer({ min: 1, max: 10_000_000 }),
    windowMs: fc.integer({ min: 1_000, max: 3_600_000 }),
  })
  .map((s) => {
    const count = s.threshold + s.extra; // >= threshold resolvable records
    const ids = Array.from({ length: count }, (_, i) => `e-${i}`);
    const settings = makeSettings(s.threshold);
    const entries = ids.map(makeEntry);
    const snapshot = makeSnapshot(entries, settings);
    return { ...s, ids, settings, snapshot };
  });

describe("Property 55: persona/reflection LLM calls are counted against the budget and blockable", () => {
  it("(a) a generous budget yields output and records exactly one 'deliberation' call at now (R16.12)", () => {
    fc.assert(
      fc.property(
        scenarioArb,
        // Prior in-window calls already on the ledger (kept well under maxCalls).
        fc.integer({ min: 0, max: 5 }),
        (sc, prior) => {
          const classifier = () => sc.requestType;
          const config = { windowMs: sc.windowMs, maxCalls: prior + 10 };
          // Seed the ledger with `prior` in-window non-crisis calls.
          let cost: CostGovernorState = createState(config);
          for (let i = 0; i < prior; i++) {
            cost = recordCall(cost, { caller: "conversation", at: sc.now });
          }

          const before = countInWindow(cost, sc.now);
          // Precondition: under budget so the call is allowed.
          expect(canCall(cost, sc.now, false).allowed).toBe(true);

          const input: ReflectInput = {
            input: sc.input,
            persona,
            candidateSupportingIds: sc.ids,
            snapshot: sc.snapshot,
            cost,
            now: sc.now,
          };
          const deps: ReflectDeps = {
            settings: sc.settings,
            newId: makeNewId(),
            classifier,
            crisisLexicon: [], // guarantee non-crisis
          };

          const result = reflect(input, deps);

          // A reflective output is produced for the forced request type.
          if (sc.requestType === "deliberation") {
            expect(result.kind).toBe("reflection");
          } else {
            expect(result.kind).toBe("suggestion");
          }
          if (result.kind !== "reflection" && result.kind !== "suggestion") {
            throw new Error(`expected output, got ${result.kind}`);
          }

          // Exactly one additional in-window call was recorded at `now`.
          const after = countInWindow(result.cost, sc.now);
          expect(after).toBe(before + 1);
          expect(result.cost.ledger.length).toBe(cost.ledger.length + 1);

          // The recorded call is attributed to "deliberation" at `now`.
          const recorded = result.cost.ledger[result.cost.ledger.length - 1] as CallRecord;
          expect(recorded.caller).toBe("deliberation");
          expect(recorded.at).toBe(sc.now);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) a budget at its maxCalls limit at now blocks the call and produces no output (R16.12)", () => {
    fc.assert(
      fc.property(
        scenarioArb,
        fc.integer({ min: 1, max: 8 }),
        (sc, maxCalls) => {
          const config = { windowMs: sc.windowMs, maxCalls };
          // Exhaust the budget: record exactly `maxCalls` in-window calls at `now`.
          let cost: CostGovernorState = createState(config);
          for (let i = 0; i < maxCalls; i++) {
            cost = recordCall(cost, { caller: "deliberation", at: sc.now });
          }

          // Precondition: at the limit, a non-crisis call is not allowed.
          expect(countInWindow(cost, sc.now)).toBe(maxCalls);
          expect(canCall(cost, sc.now, false).allowed).toBe(false);

          const input: ReflectInput = {
            input: sc.input,
            persona,
            candidateSupportingIds: sc.ids,
            snapshot: sc.snapshot,
            cost,
            now: sc.now,
          };
          const deps: ReflectDeps = {
            settings: sc.settings,
            newId: makeNewId(),
            classifier: () => sc.requestType,
            crisisLexicon: [], // guarantee non-crisis
          };

          const result = reflect(input, deps);

          // Blocked for budget, with no reflective output generated.
          expect(result.kind).toBe("blocked");
          if (result.kind === "blocked") {
            expect(result.reason).toBe("budget");
          }
          expect("reflection" in result).toBe(false);
          expect("suggestion" in result).toBe(false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) a suppressed 'dismissed_form' outcome STILL records the made phrasing call against the budget (R16.12)", () => {
    // Regression: the phrasing LLM call happens BEFORE the dismissed-form check,
    // so its budget increment must reach the caller even when the output is
    // suppressed — otherwise repeatedly re-asking a dismissed form would make
    // real LLM calls that never advance the budget.
    fc.assert(
      fc.property(scenarioArb, (sc) => {
        const config = { windowMs: sc.windowMs, maxCalls: 1_000 };
        const baseInput: ReflectInput = {
          input: sc.input,
          persona,
          candidateSupportingIds: sc.ids,
          snapshot: sc.snapshot,
          cost: createState(config),
          now: sc.now,
        };
        const deps: ReflectDeps = {
          settings: sc.settings,
          newId: makeNewId(),
          classifier: () => sc.requestType,
          crisisLexicon: [],
        };

        // 1. Produce an output and dismiss it.
        const first = reflect(baseInput, deps);
        if (first.kind !== "reflection" && first.kind !== "suggestion") {
          throw new Error(`expected output, got ${first.kind}`);
        }
        const produced: Reflection | ReflectiveSuggestion =
          first.kind === "reflection" ? first.reflection : first.suggestion;
        const dismissed = recordDismissal(produced);

        // 2. Re-ask the same thing with that dismissal in scope: same form ⇒
        //    suppressed, but the phrasing call still occurred.
        const before = countInWindow(baseInput.cost, sc.now);
        const again = reflect({ ...baseInput, dismissed: [dismissed] }, deps);

        expect(again.kind).toBe("dismissed_form");
        if (again.kind !== "dismissed_form") {
          throw new Error("expected dismissed_form");
        }
        // The made phrasing call is recorded against the returned budget.
        const after = countInWindow(again.cost, sc.now);
        expect(after).toBe(before + 1);
        expect(again.cost.ledger.length).toBe(baseInput.cost.ledger.length + 1);
        const recorded = again.cost.ledger[again.cost.ledger.length - 1] as CallRecord;
        expect(recorded.caller).toBe("deliberation");
        expect(recorded.at).toBe(sc.now);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
