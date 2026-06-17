// Feature: life-emotion-companion, Property 53: Reflections and Reflective_Suggestions cite only resolvable supporting records
//
// Property 53 (R16.8): Whenever `reflect` PRODUCES a reflective output — a
// Reflection (Deliberation_Request) or a ReflectiveSuggestion (Guidance_Request)
// — every id in its `supporting_record_ids` resolves to a record actually
// present in the User's persisted-memory snapshot. `reflect` runs the candidate
// citations through the Citation_Verifier (`verifyCitations`) and keeps ONLY the
// resolved ids, so any `candidateSupportingIds` that are NOT present in the
// snapshot are dropped and never appear in the produced output's citations.
//
// The scenario forces production: the request classifier is injected to return
// "deliberation" (and, separately, "guidance"); the crisis lexicon is emptied so
// no Crisis_Signal suppresses output; the budget is generous (default config,
// empty ledger) so the cost gate never blocks; and the candidate ids always
// include enough PRESENT ids to clear the Minimum_Grounding_Threshold. The
// candidates additionally mix in ABSENT ids and duplicates.
//
// Assertion: the produced output's `supporting_record_ids` are all members of
// the snapshot's present-id set, contain NO absent id, and each id resolves to a
// record placed in one of the snapshot's citable collections.
//
// Validates: Requirements 16.8

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type {
  AuditRecord,
  EmotionalEvent,
  Entry,
  ImageAttachment,
  ImportBatch,
  Insight,
  MemorySnapshot,
  PersonaModel,
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  Settings,
  SupportingRecordId,
  TaskPlan,
} from "@/types/index";
import { createState, DEFAULT_COST_CONFIG } from "@/cost/cost-governor";
import { reflect, type ReflectDeps, type ReflectInput } from "./deliberation-support";

const NUM_RUNS = 100;
const THRESHOLD = 3;

/** Required default Settings; only the grounding threshold is read by `reflect`. */
const DEFAULT_SETTINGS: Settings = {
  user_id: "u1",
  proactive_care_enabled: true,
  inactivity_threshold_hours: 24,
  care_frequency_limit: 3,
  emotion_trigger_conditions: [],
  minimum_grounding_threshold: THRESHOLD,
  retrieval_limit: 20,
};

/** A minimal, type-correct Persona_Model; its contents do not affect citations. */
const PERSONA: PersonaModel = {
  user_id: "u1",
  recurring_themes: [],
  emotional_tendencies: [],
  values_priorities: [],
  communication_style: [],
  important_people: [],
  source_record_ids: [],
  updated_at: 0,
};

/**
 * The ten citable record collections, each tagged by the primary-id field the
 * Citation_Verifier keys on (mirrors `buildIdResolver`). A present id is routed
 * into exactly one of these collections so it resolves to exactly one record.
 */
const KINDS = [
  "entry",
  "imageAttachment",
  "emotionalEvent",
  "relationalMemory",
  "insight",
  "importBatch",
  "taskPlan",
  "auditRecord",
  "reflection",
  "reflectiveSuggestion",
] as const;
type Kind = (typeof KINDS)[number];

// --- Minimal record builders: only the primary id matters for resolution. ---
function makeEntry(id: string): Entry {
  return { entry_id: id, user_id: "u1", text: "x", char_count: 1, created_at: 0, image_attachment_ids: [] };
}
function makeAttachment(id: string): ImageAttachment {
  return {
    attachment_id: id,
    entry_id: "e0",
    user_id: "u1",
    format: "png",
    bytes: 1,
    storage_ref: "ref",
    processed: true,
    created_at: 0,
  };
}
function makeEvent(id: string): EmotionalEvent {
  return {
    event_id: id,
    entry_id: "e0",
    user_id: "u1",
    emotion: { label: "calm", valence: 0, themes: [] },
    provenance: "text",
    recorded_at: 0,
  };
}
function makeRelation(id: string): RelationalMemory {
  return {
    relation_id: id,
    user_id: "u1",
    person_key: "k",
    display_name: "n",
    themes: [],
    supporting_entry_ids: [],
    first_seen_at: 0,
    last_updated_at: 0,
  };
}
function makeInsight(id: string): Insight {
  return {
    insight_id: id,
    user_id: "u1",
    description: "d",
    supporting_record_ids: [],
    pattern_key: "p",
    generated_at: 0,
    user_response: "none",
  };
}
function makeBatch(id: string): ImportBatch {
  return {
    batch_id: id,
    user_id: "u1",
    format: "txt",
    imported_count: 0,
    skipped_count: 0,
    derived_event_ids: [],
    derived_relation_ids: [],
    created_at: 0,
  };
}
function makePlan(id: string): TaskPlan {
  return {
    plan_id: id,
    user_id: "u1",
    goal_id: "g0",
    steps: [],
    status: "planning",
    cursor: 0,
    created_at: 0,
    updated_at: 0,
  };
}
function makeAudit(id: string): AuditRecord {
  return {
    audit_id: id,
    user_id: "u1",
    plan_id: "p0",
    step_id: "s0",
    action: {
      type: "t",
      outbound: false,
      external_facing: false,
      reversible: true,
      cost_incurring: false,
      emotional_decision: false,
    },
    executed_at: 0,
    authorization: "auto",
    outcome: "success",
    reversible: true,
    undone: false,
  };
}
function makeReflection(id: string): Reflection {
  return {
    reflection_id: id,
    user_id: "u1",
    request_type: "deliberation",
    options: [],
    leaning: "",
    observation_text: "",
    supporting_record_ids: [],
    generated_at: 0,
    user_response: "none",
  };
}
function makeSuggestion(id: string): ReflectiveSuggestion {
  return {
    suggestion_id: id,
    user_id: "u1",
    request_type: "guidance",
    inclination_text: "",
    outcome_projection: { description: "", marked_as_possibility: true },
    supporting_record_ids: [],
    generated_at: 0,
    user_response: "none",
  };
}

/**
 * Build a complete MemorySnapshot in which exactly the given `present` records
 * exist, each routed into the collection named by its kind so its id resolves to
 * exactly one record. Singletons (`profile`, `personaModel`) are intentionally
 * null — they are not citable memory records.
 */
function buildSnapshot(present: ReadonlyArray<{ id: string; kind: Kind }>): MemorySnapshot {
  const ofKind = (k: Kind) => present.filter((r) => r.kind === k).map((r) => r.id);
  return {
    profile: null,
    entries: ofKind("entry").map(makeEntry),
    imageAttachments: ofKind("imageAttachment").map(makeAttachment),
    emotionalEvents: ofKind("emotionalEvent").map(makeEvent),
    relationalMemories: ofKind("relationalMemory").map(makeRelation),
    insights: ofKind("insight").map(makeInsight),
    importBatches: ofKind("importBatch").map(makeBatch),
    taskPlans: ofKind("taskPlan").map(makePlan),
    auditRecords: ofKind("auditRecord").map(makeAudit),
    personaModel: null,
    reflections: ofKind("reflection").map(makeReflection),
    reflectiveSuggestions: ofKind("reflectiveSuggestion").map(makeSuggestion),
    settings: DEFAULT_SETTINGS,
  };
}

/**
 * A scenario:
 *  - PRESENT ids `P0..P{n-1}` (n >= THRESHOLD), each assigned a citable kind, so
 *    enough resolve to clear the Minimum_Grounding_Threshold;
 *  - ABSENT ids `A0..A{m-1}`, namespaced so they never collide with present ids
 *    and never appear in the snapshot;
 *  - candidateSupportingIds: ALL present ids (guaranteeing grounding) plus an
 *    arbitrary interleaving of extra ids drawn from the present+absent pool with
 *    duplicates, so the verifier must drop the absent ones.
 */
const scenarioArb = fc
  .record({
    presentCount: fc.integer({ min: THRESHOLD, max: 12 }),
    absentCount: fc.nat({ max: 12 }),
  })
  .chain(({ presentCount, absentCount }) => {
    const presentIds = Array.from({ length: presentCount }, (_, i) => `P${i}`);
    const absentIds = Array.from({ length: absentCount }, (_, i) => `A${i}`);
    const pool = [...presentIds, ...absentIds];

    const present: fc.Arbitrary<ReadonlyArray<{ id: string; kind: Kind }>> = fc
      .tuple(...presentIds.map((id) => fc.constantFrom(...KINDS).map((kind) => ({ id, kind }))))
      .map((arr) => arr as ReadonlyArray<{ id: string; kind: Kind }>);

    // candidate ids = all present ids + arbitrary extras (present and/or absent,
    // with repeats), then interleaved so present ids are not all at the front.
    const candidateIds: fc.Arbitrary<SupportingRecordId[]> = fc
      .array(fc.constantFrom(...pool), { maxLength: 30 })
      .chain((extras) =>
        fc
          .shuffledSubarray([...presentIds, ...extras], {
            minLength: presentIds.length + extras.length,
            maxLength: presentIds.length + extras.length,
          })
          .map((shuffled) => shuffled as SupportingRecordId[]),
      );

    return fc.record({
      present,
      presentIds: fc.constant(presentIds),
      absentIds: fc.constant(absentIds),
      candidateIds,
    });
  });

/** Generous, non-crisis deps that force a producing branch for `requestType`. */
function makeDeps(requestType: "deliberation" | "guidance"): ReflectDeps {
  let counter = 0;
  return {
    settings: { minimum_grounding_threshold: THRESHOLD },
    newId: () => `out-${(counter += 1)}`,
    classifier: () => requestType,
    crisisLexicon: [], // no Crisis_Signal can match -> never suppressed (R16.11)
  };
}

/** Generous budget: default config, empty ledger -> cost gate never blocks. */
function makeInput(
  candidateIds: SupportingRecordId[],
  snapshot: MemorySnapshot,
): ReflectInput {
  return {
    input: "I keep going back and forth on this and want to think it through.",
    persona: PERSONA,
    candidateSupportingIds: candidateIds,
    snapshot,
    cost: createState(DEFAULT_COST_CONFIG),
    now: 1_000_000,
  };
}

describe("Property 53: Reflections and Reflective_Suggestions cite only resolvable supporting records", () => {
  it("a produced Reflection (deliberation) cites only ids present in the snapshot; absent candidates are dropped", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, presentIds, absentIds, candidateIds }) => {
        const snapshot = buildSnapshot(present);
        const presentSet = new Set(presentIds);
        const absentSet = new Set(absentIds);

        const result = reflect(makeInput(candidateIds, snapshot), makeDeps("deliberation"));

        // The scenario guarantees grounding/budget/no-crisis, so an output is produced.
        expect(result.kind).toBe("reflection");
        if (result.kind !== "reflection") return;

        const cited = result.reflection.supporting_record_ids;
        for (const id of cited) {
          // Every cited id resolves to a record present in the snapshot (R16.8)...
          expect(presentSet.has(id)).toBe(true);
          // ...and no absent candidate id leaked into the citations.
          expect(absentSet.has(id)).toBe(false);
        }
        // Sanity: at least THRESHOLD resolvable records were cited.
        expect(new Set(cited).size).toBeGreaterThanOrEqual(THRESHOLD);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("a produced ReflectiveSuggestion (guidance) cites only ids present in the snapshot; absent candidates are dropped", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, presentIds, absentIds, candidateIds }) => {
        const snapshot = buildSnapshot(present);
        const presentSet = new Set(presentIds);
        const absentSet = new Set(absentIds);

        const result = reflect(makeInput(candidateIds, snapshot), makeDeps("guidance"));

        expect(result.kind).toBe("suggestion");
        if (result.kind !== "suggestion") return;

        const cited = result.suggestion.supporting_record_ids;
        for (const id of cited) {
          expect(presentSet.has(id)).toBe(true);
          expect(absentSet.has(id)).toBe(false);
        }
        expect(new Set(cited).size).toBeGreaterThanOrEqual(THRESHOLD);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
