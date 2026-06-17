// Feature: life-emotion-companion, Property 10: Supporting records are resolvable for any presented Insight
//
// Property 10: For any Insight presented to the User and the user's persisted
// memory, `supporting(insight, snapshot)` resolves the Insight's
// `supporting_record_ids` to the actual memory records they reference (R7.3,
// R5.2). Resolution is performed in code against the snapshot's id-bearing
// records (Entries, Emotional_Events, Relational_Memories, Insights):
//   - every returned record's id is present in the snapshot AND is one of the
//     cited ids (no fabrication — the same drop-unresolved discipline as the
//     Citation_Verifier, R19.2);
//   - resolved records appear in citation order (first occurrence wins);
//   - duplicate cited ids collapse to a single returned record; and
//   - cited ids that do not resolve to any persisted record are omitted.
//
// Validates: Requirements 5.2, 7.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { supporting, type SupportingRecord } from "./review-view";
import type {
  EmotionalEvent,
  Entry,
  Insight,
  MemorySnapshot,
  RelationalMemory,
  Settings,
} from "@/types/index";

/** The four id-bearing memory record kinds that a citation can resolve to. */
type Kind = "entry" | "emotional_event" | "relational_memory" | "insight";

const kindArb: fc.Arbitrary<Kind> = fc.constantFrom(
  "entry",
  "emotional_event",
  "relational_memory",
  "insight",
);

// --- Record builders: minimal, valid placeholder records keyed by id ---------

function makeEntry(id: string): Entry {
  return {
    entry_id: id,
    user_id: "u1",
    text: `entry ${id}`,
    char_count: 1,
    created_at: 0,
    image_attachment_ids: [],
  };
}

function makeEvent(id: string): EmotionalEvent {
  return {
    event_id: id,
    entry_id: `origin-${id}`,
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
    person_key: `key-${id}`,
    display_name: `name-${id}`,
    themes: [],
    supporting_entry_ids: [],
    first_seen_at: 0,
    last_updated_at: 0,
  };
}

function makeInsightRecord(id: string): Insight {
  return {
    insight_id: id,
    user_id: "u1",
    description: `insight ${id}`,
    supporting_record_ids: [],
    pattern_key: "pattern",
    generated_at: 0,
    user_response: "none",
  };
}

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
 * Build a complete MemorySnapshot from a list of present records (id + kind).
 * Present ids are namespaced `p{index}` and are GUARANTEED UNIQUE across all
 * kinds, so each id resolves to exactly one record. All non-citation-relevant
 * collections are empty; `settings` is the required default. The snapshot's
 * `insights` holds only the present "insight"-kind records, never the Insight
 * being presented as the argument to `supporting`.
 */
function buildSnapshot(present: ReadonlyArray<{ id: string; kind: Kind }>): MemorySnapshot {
  return {
    profile: null,
    entries: present.filter((r) => r.kind === "entry").map((r) => makeEntry(r.id)),
    imageAttachments: [],
    emotionalEvents: present
      .filter((r) => r.kind === "emotional_event")
      .map((r) => makeEvent(r.id)),
    relationalMemories: present
      .filter((r) => r.kind === "relational_memory")
      .map((r) => makeRelation(r.id)),
    insights: present.filter((r) => r.kind === "insight").map((r) => makeInsightRecord(r.id)),
    importBatches: [],
    taskPlans: [],
    auditRecords: [],
    personaModel: null,
    reflections: [],
    reflectiveSuggestions: [],
    settings: DEFAULT_SETTINGS,
  };
}

/** Map a present record's kind to the SupportingRecord discriminant `supporting` returns. */
function expectedKind(kind: Kind): SupportingRecord["kind"] {
  return kind;
}

/**
 * Generates a snapshot of present records plus a citation list mixing ids that
 * are present and ids that are absent.
 *
 * - `present`: 0..12 records, ids `p0..p{n-1}`, each a single kind.
 * - `supporting_record_ids`: 0..20 ids, each either `p{k}` (k in 0..20, so some
 *   resolve and some don't) or `a{k}` (always absent). Drawing from small index
 *   ranges makes both duplicates and unresolved-but-cited ids common, exercising
 *   dedup and the omit-absent discipline together.
 */
const scenario = fc
  .record({
    presentKinds: fc.array(kindArb, { minLength: 0, maxLength: 12 }),
    citationTokens: fc.array(
      fc.oneof(
        fc.nat({ max: 20 }).map((k) => `p${k}`),
        fc.nat({ max: 20 }).map((k) => `a${k}`),
      ),
      { minLength: 0, maxLength: 20 },
    ),
  })
  .map(({ presentKinds, citationTokens }) => {
    const present = presentKinds.map((kind, index) => ({ id: `p${index}`, kind }));
    const snapshot = buildSnapshot(present);
    const insight: Insight = {
      ...makeInsightRecord("presented-insight"),
      supporting_record_ids: citationTokens,
    };
    const presentById = new Map(present.map((r) => [r.id, r] as const));
    return { snapshot, insight, presentById };
  });

describe("Property 10: Supporting records are resolvable for any presented Insight", () => {
  it("resolves exactly the present cited ids, in citation order, deduped, omitting absent ids", () => {
    fc.assert(
      fc.property(scenario, ({ snapshot, insight, presentById }) => {
        // Independent reference: walk citations, dedup keeping first occurrence,
        // keep only ids that resolve to a present record.
        const seen = new Set<string>();
        const expectedIds: string[] = [];
        for (const id of insight.supporting_record_ids) {
          if (seen.has(id)) {
            continue;
          }
          seen.add(id);
          if (presentById.has(id)) {
            expectedIds.push(id);
          }
        }

        const resolved = supporting(insight, snapshot);

        // Exact id sequence: present-only, citation order, deduped.
        expect(resolved.map((r) => r.id)).toEqual(expectedIds);

        const citedSet = new Set(insight.supporting_record_ids);
        const resolvedIds = new Set<string>();
        for (const record of resolved) {
          // Every returned record's id is present in the snapshot...
          expect(presentById.has(record.id)).toBe(true);
          // ...and corresponds to a cited id.
          expect(citedSet.has(record.id)).toBe(true);
          // The discriminant matches the kind actually stored in the snapshot.
          const presentRecord = presentById.get(record.id);
          expect(record.kind).toBe(expectedKind(presentRecord!.kind));
          // No id is returned twice (dedup).
          expect(resolvedIds.has(record.id)).toBe(false);
          resolvedIds.add(record.id);
        }

        // No cited id that is absent from the snapshot ever appears.
        for (const record of resolved) {
          expect(record.id.startsWith("a")).toBe(false);
        }
      }),
      { numRuns: 100 },
    );
  });
});
