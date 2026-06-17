// Feature: life-emotion-companion, Property 64: Citation verification is total and deterministic
//
// Property 64 (R19.1, R19.4): For ANY set of cited Supporting_Record_Ids and any
// persisted-memory snapshot, `CitationVerifier.verify` (and the free function
// `verifyCitations`) returns a partition of the input ids into:
//   - `resolved`   — exactly those cited ids that resolve to a record present in
//                    the snapshot, and
//   - `unresolved` — exactly those that do not resolve to any persisted record,
// such that:
//   (a) Totality / exact partition: every DISTINCT cited id appears in EXACTLY
//       one of the two partitions (resolved XOR unresolved); together the two
//       partitions cover all distinct cited ids and nothing else (no fabricated
//       ids, no drops, no overlap).
//   (b) Correct membership & order: `resolved` is exactly the present ids and
//       `unresolved` exactly the absent ids, each deduplicated to first-seen
//       occurrence with first-seen input order preserved.
//   (c) Determinism: two calls with the same cited ids and the same snapshot
//       yield equal results (verification is performed IN CODE, never by an LLM).
//
// Validates: Requirements 19.1, 19.4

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
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  Settings,
  SupportingRecordId,
  TaskPlan,
} from "@/types/index";
import { createCitationVerifier, verifyCitations } from "./citation-verifier";

const NUM_RUNS = 100;

/** The required default Settings; verification never reads it but the snapshot demands it. */
const DEFAULT_SETTINGS: Settings = {
  user_id: "u1",
  proactive_care_enabled: true,
  inactivity_threshold_hours: 24,
  care_frequency_limit: 3,
  emotion_trigger_conditions: [],
  minimum_grounding_threshold: 3,
  retrieval_limit: 20,
};

/**
 * The ten citable record collections, each tagged by the primary-id field the
 * Citation_Verifier keys on (mirrors `buildIdResolver`). A present id is placed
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
// Every other field is filled with a fixed, type-correct placeholder so the
// snapshot is well-typed without influencing the partition.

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
 * exactly one record. Non-citation collections are empty; `settings` is the
 * required default. Singletons (`profile`, `personaModel`) are null — they are
 * intentionally not citable memory records.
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

/** First-seen-order deduplication, mirroring the verifier's dedup semantics. */
function dedupeFirstSeen(ids: readonly SupportingRecordId[]): SupportingRecordId[] {
  const seen = new Set<SupportingRecordId>();
  const out: SupportingRecordId[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * A scenario: a set of PRESENT ids (each assigned a kind/collection) and a set of
 * ABSENT ids guaranteed disjoint from the present ones, plus a cited-ids list
 * mixing present and absent ids WITH DUPLICATES and arbitrary interleaving.
 *
 * Present ids are namespaced `P{n}` and absent ids `A{n}` so the two pools never
 * collide regardless of how fast-check shrinks them. The cited list draws only
 * from these two pools so membership is fully known to the oracle.
 */
const scenarioArb = fc
  .record({
    presentCount: fc.nat({ max: 12 }),
    absentCount: fc.nat({ max: 12 }),
  })
  .chain(({ presentCount, absentCount }) => {
    const presentIds = Array.from({ length: presentCount }, (_, i) => `P${i}`);
    const absentIds = Array.from({ length: absentCount }, (_, i) => `A${i}`);
    const pool = [...presentIds, ...absentIds];

    const present: fc.Arbitrary<ReadonlyArray<{ id: string; kind: Kind }>> = fc
      .tuple(...presentIds.map((id) => fc.constantFrom(...KINDS).map((kind) => ({ id, kind }))))
      .map((arr) => arr as ReadonlyArray<{ id: string; kind: Kind }>);

    // Cited ids: 0..40 entries drawn from the pool (with repeats). When the pool
    // is empty the cited list is empty too.
    const cited: fc.Arbitrary<SupportingRecordId[]> =
      pool.length === 0 ? fc.constant([]) : fc.array(fc.constantFrom(...pool), { maxLength: 40 });

    return fc.record({
      present,
      presentIds: fc.constant(presentIds),
      absentIds: fc.constant(absentIds),
      citedIds: cited,
    });
  });

describe("Property 64: Citation verification is total and deterministic", () => {
  it("(a) totality: every distinct cited id lands in exactly one partition, covering all", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, citedIds }) => {
        const snapshot = buildSnapshot(present);
        const { resolved, unresolved } = verifyCitations(citedIds, snapshot);

        const distinctCited = new Set(citedIds);

        // No fabricated ids: every output id was actually cited.
        for (const id of [...resolved, ...unresolved]) {
          expect(distinctCited.has(id)).toBe(true);
        }

        // Disjoint partitions (XOR): no id is in both.
        const resolvedSet = new Set(resolved);
        for (const id of unresolved) {
          expect(resolvedSet.has(id)).toBe(false);
        }

        // Exact coverage: the union of the two partitions equals the distinct
        // cited ids exactly, and the combined length equals the distinct count
        // (each distinct id appears exactly once across the partitions).
        const union = new Set([...resolved, ...unresolved]);
        expect(union.size).toBe(distinctCited.size);
        expect(resolved.length + unresolved.length).toBe(distinctCited.size);
        for (const id of distinctCited) {
          expect(union.has(id)).toBe(true);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) resolved = present cited ids, unresolved = absent cited ids; deduped, first-seen order", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, presentIds, citedIds }) => {
        const snapshot = buildSnapshot(present);
        const { resolved, unresolved } = verifyCitations(citedIds, snapshot);

        const presentSet = new Set(presentIds);
        const deduped = dedupeFirstSeen(citedIds);

        // The oracle: partition the first-seen-deduped cited ids by presence.
        const expectedResolved = deduped.filter((id) => presentSet.has(id));
        const expectedUnresolved = deduped.filter((id) => !presentSet.has(id));

        expect(resolved).toEqual(expectedResolved);
        expect(unresolved).toEqual(expectedUnresolved);

        // Membership correctness restated: resolved are all present, unresolved all absent.
        for (const id of resolved) {
          expect(presentSet.has(id)).toBe(true);
        }
        for (const id of unresolved) {
          expect(presentSet.has(id)).toBe(false);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) deterministic: repeated calls with identical inputs yield equal partitions", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, citedIds }) => {
        const snapshot = buildSnapshot(present);

        const first = verifyCitations(citedIds, snapshot);
        const second = verifyCitations(citedIds, snapshot);
        expect(second).toEqual(first);

        // The CitationVerifier facade is the same pure function and agrees with it.
        const verifier = createCitationVerifier();
        const viaFacade = verifier.verify(citedIds, snapshot);
        const viaFacadeAgain = verifier.verify(citedIds, snapshot);
        expect(viaFacade).toEqual(first);
        expect(viaFacadeAgain).toEqual(first);

        // Purity: inputs are not mutated.
        const citedBefore = [...citedIds];
        verifier.verify(citedIds, snapshot);
        expect(citedIds).toEqual(citedBefore);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
