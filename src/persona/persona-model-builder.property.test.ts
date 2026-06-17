// Feature: life-emotion-companion, Property 50: Persona_Model is derived only from the user's own records
//
// Property 50: For any MemorySnapshot whose collections mix records owned by the
// snapshot's target user (`settings.user_id`) with records belonging to OTHER
// user_ids — across entries, emotional_events, relational_memories, insights, and
// imported chat batches, plus a profile that may belong to a different user —
// `build(snapshot)` derives the Persona_Model ONLY from the target user's own
// records. Concretely: `model.user_id` is the target, and
// `model.source_record_ids` contains exactly the ids of records whose
// `user_id === target` and NONE of the foreign record ids (R16.1, R16.2).
//
// Validates: Requirements 16.1, 16.2

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { build } from "./persona-model-builder";
import type {
  EmotionalEvent,
  Entry,
  ImportBatch,
  Insight,
  MemorySnapshot,
  RelationalMemory,
  Settings,
  UserProfile,
} from "@/types/index";

/** The account the snapshot is loaded for; the persona must model only this user. */
const TARGET = "user-target";

/**
 * A constrained pool of account ids. Drawing every record's `user_id` from this
 * small pool (which includes the target) makes ownership genuinely mixed: many
 * records belong to the target and many to other users, so the own-only
 * selection is actually exercised rather than trivially satisfied.
 */
const userIdArb: fc.Arbitrary<string> = fc.constantFrom(
  TARGET,
  "user-a",
  "user-b",
  "user-c",
);

/**
 * Build the five contributing collections from arrays of owner ids. Each record
 * gets a globally unique id (prefixed per collection by its index), so own and
 * foreign id sets are always disjoint and every id is traceable to its owner.
 */
function makeEntry(user_id: string, i: number): Entry {
  return {
    entry_id: `entry-${i}`,
    user_id,
    text: "t",
    char_count: 1,
    created_at: i,
    image_attachment_ids: [],
  };
}

function makeEvent(user_id: string, i: number): EmotionalEvent {
  return {
    event_id: `event-${i}`,
    entry_id: `entry-src-${i}`,
    user_id,
    emotion: { label: "anxious", valence: 0, themes: ["work-stress"] },
    provenance: "text",
    recorded_at: i,
  };
}

function makeRelation(user_id: string, i: number): RelationalMemory {
  return {
    relation_id: `relation-${i}`,
    user_id,
    person_key: `p${i}`,
    display_name: `Person ${i}`,
    themes: ["conflict"],
    supporting_entry_ids: [],
    first_seen_at: i,
    last_updated_at: i,
  };
}

function makeInsight(user_id: string, i: number): Insight {
  return {
    insight_id: `insight-${i}`,
    user_id,
    description: `observation ${i}`,
    supporting_record_ids: [],
    pattern_key: `theme:${i}`,
    generated_at: i,
    user_response: "none",
  };
}

function makeBatch(user_id: string, i: number): ImportBatch {
  return {
    batch_id: `batch-${i}`,
    user_id,
    format: "txt",
    imported_count: 1,
    skipped_count: 0,
    derived_event_ids: [],
    derived_relation_ids: [],
    created_at: i,
  };
}

/** Settings always pin the snapshot to the target user (R12.3). */
const settings: Settings = {
  user_id: TARGET,
  proactive_care_enabled: true,
  inactivity_threshold_hours: 24,
  care_frequency_limit: 3,
  emotion_trigger_conditions: [],
  minimum_grounding_threshold: 1,
  retrieval_limit: 20,
};

/** Arrays of owner ids — one entry per record — for each contributing collection. */
const ownersArb = fc.array(userIdArb, { minLength: 0, maxLength: 12 });

/**
 * A profile that may be absent, belong to the target, or belong to a foreign
 * user. A foreign profile must never contribute (its themes/people/timestamp are
 * ignored), but it carries no record id into `source_record_ids` either way.
 */
const profileArb: fc.Arbitrary<UserProfile | null> = fc.option(
  fc.record({
    user_id: userIdArb,
    recurring_themes: fc.constant<string[]>(["carried-theme"]),
    emotional_tendencies: fc.constant<string[]>(["carried-tendency"]),
    named_people: fc.constant<string[]>(["Carried Person"]),
    updated_at: fc.nat(),
  }),
  { nil: null },
);

describe("Property 50: Persona_Model is derived only from the user's own records", () => {
  it("source_record_ids contains exactly the target's own ids and no foreign id; user_id is the target", () => {
    fc.assert(
      fc.property(
        ownersArb,
        ownersArb,
        ownersArb,
        ownersArb,
        ownersArb,
        profileArb,
        (entryOwners, eventOwners, relationOwners, insightOwners, batchOwners, profile) => {
          const entries = entryOwners.map(makeEntry);
          const emotionalEvents = eventOwners.map(makeEvent);
          const relationalMemories = relationOwners.map(makeRelation);
          const insights = insightOwners.map(makeInsight);
          const importBatches = batchOwners.map(makeBatch);

          const snapshot: MemorySnapshot = {
            profile,
            entries,
            imageAttachments: [],
            emotionalEvents,
            relationalMemories,
            insights,
            importBatches,
            taskPlans: [],
            auditRecords: [],
            personaModel: null,
            reflections: [],
            reflectiveSuggestions: [],
            settings,
          };

          // Partition every contributing record id by ownership.
          const ownIds = new Set<string>();
          const foreignIds = new Set<string>();
          const sort = (r: { user_id: string }, id: string) =>
            (r.user_id === TARGET ? ownIds : foreignIds).add(id);
          for (const e of entries) sort(e, e.entry_id);
          for (const e of emotionalEvents) sort(e, e.event_id);
          for (const r of relationalMemories) sort(r, r.relation_id);
          for (const i of insights) sort(i, i.insight_id);
          for (const b of importBatches) sort(b, b.batch_id);

          const model = build(snapshot);

          // The model is the digital twin of the target user (R16.1).
          expect(model.user_id).toBe(TARGET);

          const produced = new Set(model.source_record_ids);

          // Only own ids appear — every produced id belongs to the target (R16.2).
          expect(produced).toEqual(ownIds);
          // No foreign id leaks in (R16.2).
          for (const foreign of foreignIds) {
            expect(produced.has(foreign)).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
