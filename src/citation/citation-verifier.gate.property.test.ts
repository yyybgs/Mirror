// Feature: life-emotion-companion, Property 65: Unresolved citations are dropped and now-ungrounded claims are suppressed
//
// Property 65 (R19.2, R19.3): For ANY output carrying cited Supporting_Record_Ids,
// any set of Past_Fact_Claims (each optionally grounded by a supporting id), and
// any persisted-memory snapshot, `CitationVerifier.gate` (and the free function
// `gateOutput`) returns `{ retainedCitations, suppressedClaims }` such that:
//   (a) Drop unresolved citations (R19.2): `retainedCitations` is exactly the
//       cited ids that resolve to a record present in the snapshot — unresolved
//       cited ids are dropped — deduplicated to first-seen order. No retained id
//       is unresolved; no resolved cited id is missing.
//   (b) Suppress now-ungrounded claims (R19.3): a Past_Fact_Claim is suppressed
//       iff, after dropping unresolved citations, it is left ungrounded — i.e. it
//       carries no supporting_record_id, OR its supporting_record_id is not among
//       `retainedCitations`. Equivalently every suppressed claim is ungrounded and
//       every NON-suppressed (retained) claim is grounded by a retained citation.
//   (c) Determinism (R19.4 carried through): repeated calls with identical inputs
//       yield equal results, the verifier facade agrees with the free function,
//       and inputs are not mutated.
//
// Validates: Requirements 19.2, 19.3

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
  PastFactClaim,
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  Settings,
  SupportingRecordId,
  TaskPlan,
} from "@/types/index";
import { createCitationVerifier, gateOutput } from "./citation-verifier";

const NUM_RUNS = 100;

/** The required default Settings; gating never reads it but the snapshot demands it. */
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
 * exactly one record. `settings` is the required default; the singletons are null.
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

/** First-seen-order deduplication, mirroring the gate's retained-citation semantics. */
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
 * A scenario: present ids (each assigned a collection), disjoint absent ids, a
 * cited-ids list mixing present + absent (with duplicates), and a list of
 * Past_Fact_Claims whose `supporting_record_id` is drawn from present ids,
 * absent ids, OR left undefined.
 *
 * Present ids are namespaced `P{n}` and absent ids `A{n}`, so the pools never
 * collide regardless of shrinking. Claim grounding ids draw only from these two
 * pools (or undefined) so the oracle fully knows each claim's resolution status.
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

    const cited: fc.Arbitrary<SupportingRecordId[]> =
      pool.length === 0 ? fc.constant([]) : fc.array(fc.constantFrom(...pool), { maxLength: 40 });

    // A claim's grounding id is undefined, a present id, or an absent id.
    const groundingArb: fc.Arbitrary<SupportingRecordId | undefined> =
      pool.length === 0
        ? fc.constant(undefined)
        : fc.oneof(fc.constant(undefined), fc.constantFrom(...pool));

    const claims: fc.Arbitrary<PastFactClaim[]> = fc.array(
      groundingArb.chain((gid) =>
        fc.string({ maxLength: 12 }).map((text) =>
          gid === undefined
            ? ({ text } as PastFactClaim)
            : ({ text, supporting_record_id: gid } as PastFactClaim),
        ),
      ),
      { maxLength: 30 },
    );

    return fc.record({
      present,
      presentIds: fc.constant(presentIds),
      citedIds: cited,
      claims,
    });
  });

describe("Property 65: Unresolved citations are dropped and now-ungrounded claims are suppressed", () => {
  it("(a) retainedCitations = exactly the resolved cited ids (unresolved dropped, deduped)", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, presentIds, citedIds, claims }) => {
        const snapshot = buildSnapshot(present);
        const { retainedCitations } = gateOutput({
          supportingRecordIds: citedIds,
          claims,
          snapshot,
        });

        const presentSet = new Set(presentIds);
        // Oracle: deduped cited ids, keeping only those that resolve (are present).
        const expectedRetained = dedupeFirstSeen(citedIds).filter((id) => presentSet.has(id));

        expect(retainedCitations).toEqual(expectedRetained);

        // Every retained id is resolved; none are unresolved (R19.2 drop).
        for (const id of retainedCitations) {
          expect(presentSet.has(id)).toBe(true);
        }
        // No resolved cited id was dropped.
        for (const id of new Set(citedIds)) {
          if (presentSet.has(id)) {
            expect(retainedCitations).toContain(id);
          }
        }
        // Deduplicated.
        expect(new Set(retainedCitations).size).toBe(retainedCitations.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) a claim is suppressed iff ungrounded after dropping (no/absent retained support)", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, citedIds, claims }) => {
        const snapshot = buildSnapshot(present);
        const { retainedCitations, suppressedClaims } = gateOutput({
          supportingRecordIds: citedIds,
          claims,
          snapshot,
        });

        const retainedSet = new Set(retainedCitations);
        const isGrounded = (c: PastFactClaim) =>
          c.supporting_record_id !== undefined && retainedSet.has(c.supporting_record_id);

        // Every suppressed claim is ungrounded: no supporting id, or its id is not retained (R19.3).
        for (const claim of suppressedClaims) {
          expect(isGrounded(claim)).toBe(false);
        }

        // Oracle: suppressed claims are exactly the ungrounded ones, in input order.
        const expectedSuppressed = claims.filter((c) => !isGrounded(c));
        expect(suppressedClaims).toEqual(expectedSuppressed);

        // Every NON-suppressed (retained) claim is grounded by a retained citation.
        const suppressedRef = new Set(suppressedClaims);
        for (const claim of claims) {
          if (!suppressedRef.has(claim)) {
            expect(isGrounded(claim)).toBe(true);
          }
        }

        // Partition: suppressed + retained claims cover the input exactly once.
        expect(suppressedClaims.length + claims.filter(isGrounded).length).toBe(claims.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) deterministic: identical inputs yield equal results; facade agrees; inputs unmutated", () => {
    fc.assert(
      fc.property(scenarioArb, ({ present, citedIds, claims }) => {
        const snapshot = buildSnapshot(present);
        const input = { supportingRecordIds: citedIds, claims, snapshot };

        const first = gateOutput(input);
        const second = gateOutput(input);
        expect(second).toEqual(first);

        const verifier = createCitationVerifier();
        const viaFacade = verifier.gate(input);
        expect(viaFacade).toEqual(first);
        expect(verifier.gate(input)).toEqual(first);

        // Purity: inputs are not mutated.
        const citedBefore = [...citedIds];
        const claimsBefore = [...claims];
        verifier.gate(input);
        expect(citedIds).toEqual(citedBefore);
        expect(claims).toEqual(claimsBefore);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
