// Feature: life-emotion-companion, Property 4: Memory persistence round-trip and load completeness
//
// Property 4: For any set of records persisted for a user through a Memory_Store
// (Entries, Emotional_Events, Relational_Memories, Insights, and the
// User_Profile), loading every record for that user from a FRESH Memory_Store
// instance built over the SAME underlying raw store — simulating a new session,
// app reopen, or sign-in from another device (R12.3) — reconstitutes a complete
// MemorySnapshot in which:
//   - every persisted record is present, with no record omitted (R2.2), and
//   - each record's field values round-trip exactly (R1.1, R2.1, R4.5).
// Records are compared order-insensitively by their primary id.
//
// Validates: Requirements 1.1, 2.1, 2.2, 4.5, 12.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MemoryStore,
  createInMemoryRawStore,
  createMemoryStore,
} from "./memory-store";
import type {
  EmotionalEvent,
  Entry,
  Insight,
  RelationalMemory,
  UserProfile,
} from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so the store preserves them verbatim (a
// missing/invalid timestamp would be re-stamped from the clock, which we
// deliberately avoid here so the round-trip is an exact equality).
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });

// Account ids. encodeURIComponent in the key scheme makes any string safe,
// including ones containing ":" or unicode; we keep them non-empty.
const userIdArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 24 });

const idArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 16 });
const themesArb: fc.Arbitrary<string[]> = fc.array(fc.string(), { maxLength: 5 });

// user_id is set to a placeholder in the generators; the put* surface binds it
// to the real account id, so the expected record is `{ ...generated, user_id }`.
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: idArb,
  user_id: fc.constant(""),
  text: fc.string(),
  char_count: fc.nat(),
  created_at: tsArb,
  image_attachment_ids: fc.array(fc.string(), { maxLength: 9 }),
});

const emotionalEventArb: fc.Arbitrary<EmotionalEvent> = fc.record({
  event_id: idArb,
  entry_id: idArb,
  user_id: fc.constant(""),
  emotion: fc.record({
    label: fc.string(),
    valence: fc.double({ min: -1, max: 1, noNaN: true }),
    themes: themesArb,
  }),
  scene: fc.option(fc.string(), { nil: undefined }),
  provenance: fc.constantFrom("text", "image", "import") as fc.Arbitrary<
    EmotionalEvent["provenance"]
  >,
  source_attachment_id: fc.option(fc.string(), { nil: undefined }),
  source_message_id: fc.option(fc.string(), { nil: undefined }),
  recorded_at: tsArb,
});

const relationalMemoryArb: fc.Arbitrary<RelationalMemory> = fc.record({
  relation_id: idArb,
  user_id: fc.constant(""),
  person_key: fc.string(),
  display_name: fc.string(),
  themes: themesArb,
  supporting_entry_ids: fc.array(fc.string(), { maxLength: 5 }),
  first_seen_at: tsArb,
  last_updated_at: tsArb,
});

const insightArb: fc.Arbitrary<Insight> = fc.record({
  insight_id: idArb,
  user_id: fc.constant(""),
  description: fc.string(),
  supporting_record_ids: fc.array(fc.string(), { minLength: 3, maxLength: 6 }),
  pattern_key: fc.string(),
  generated_at: tsArb,
  user_response: fc.constantFrom("none", "acknowledged", "dismissed") as fc.Arbitrary<
    Insight["user_response"]
  >,
  dismissal_fingerprint: fc.option(fc.string(), { nil: undefined }),
});

const profileArb: fc.Arbitrary<UserProfile> = fc.record({
  user_id: fc.constant(""),
  recurring_themes: themesArb,
  emotional_tendencies: fc.array(fc.string(), { maxLength: 5 }),
  named_people: fc.array(fc.string(), { maxLength: 5 }),
  updated_at: tsArb,
});

// Unique-by-primary-id collections so puts never overwrite one another.
const entriesArb = fc.uniqueArray(entryArb, {
  selector: (e) => e.entry_id,
  maxLength: 8,
});
const eventsArb = fc.uniqueArray(emotionalEventArb, {
  selector: (e) => e.event_id,
  maxLength: 8,
});
const relsArb = fc.uniqueArray(relationalMemoryArb, {
  selector: (r) => r.relation_id,
  maxLength: 8,
});
const insightsArb = fc.uniqueArray(insightArb, {
  selector: (i) => i.insight_id,
  maxLength: 8,
});

/** Order-insensitive comparison helper: sort a copy by a string primary id. */
function sortById<T>(records: readonly T[], idField: keyof T): T[] {
  return [...records].sort((a, b) => {
    const aId = String(a[idField]);
    const bId = String(b[idField]);
    if (aId < bId) return -1;
    if (aId > bId) return 1;
    return 0;
  });
}

/**
 * Normalize a value through JSON exactly as the Memory_Store does on persist
 * (serialize) → load (parse). This drops `undefined`-valued optional fields and
 * collapses `-0` to `0`, so the comparison asserts the store's true round-trip
 * contract rather than penalizing values that JSON legitimately does not
 * preserve verbatim.
 */
function jsonNormalize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("Property 4: Memory persistence round-trip and load completeness", () => {
  it("loadAll on a fresh store over the same raw layer recovers every persisted record with exact field values", async () => {
    await fc.assert(
      fc.asyncProperty(
        userIdArb,
        entriesArb,
        eventsArb,
        relsArb,
        insightsArb,
        profileArb,
        async (userId, entries, events, rels, insights, profile) => {
          // One shared raw store stands in for the persistent backend.
          const raw = createInMemoryRawStore();

          // Session A: write through one Memory_Store instance.
          const writer = createMemoryStore({ raw });
          for (const e of entries) await writer.putEntry(userId, e);
          for (const ev of events) await writer.putEmotionalEvent(userId, ev);
          for (const rm of rels) await writer.putRelationalMemory(userId, rm);
          for (const ins of insights) await writer.putInsight(userId, ins);
          await writer.putProfile(userId, profile);

          // Session B (new session / different device, R12.3): a FRESH instance
          // over the SAME raw store reconstitutes the snapshot.
          const reader = new MemoryStore({ raw });
          const snap = await reader.loadAll(userId);

          // The put* surface binds every record to the account id; timestamps
          // are finite so they are preserved verbatim.
          const expectedEntries = entries.map((e) => ({ ...e, user_id: userId }));
          const expectedEvents = events.map((e) => ({ ...e, user_id: userId }));
          const expectedRels = rels.map((r) => ({ ...r, user_id: userId }));
          const expectedInsights = insights.map((i) => ({ ...i, user_id: userId }));
          const expectedProfile = { ...profile, user_id: userId };

          // No record omitted (R2.2): counts match exactly.
          expect(snap.entries).toHaveLength(expectedEntries.length);
          expect(snap.emotionalEvents).toHaveLength(expectedEvents.length);
          expect(snap.relationalMemories).toHaveLength(expectedRels.length);
          expect(snap.insights).toHaveLength(expectedInsights.length);

          // Every record present with field values round-tripped (R1.1, R2.1,
          // R4.5), compared order-insensitively by primary id. Expected values
          // are JSON-normalized to match the store's serialize→load contract
          // (undefined optionals dropped, -0 collapsed to 0).
          expect(sortById(snap.entries, "entry_id")).toEqual(
            jsonNormalize(sortById(expectedEntries, "entry_id")),
          );
          expect(sortById(snap.emotionalEvents, "event_id")).toEqual(
            jsonNormalize(sortById(expectedEvents, "event_id")),
          );
          expect(sortById(snap.relationalMemories, "relation_id")).toEqual(
            jsonNormalize(sortById(expectedRels, "relation_id")),
          );
          expect(sortById(snap.insights, "insight_id")).toEqual(
            jsonNormalize(sortById(expectedInsights, "insight_id")),
          );

          // The User_Profile singleton round-trips (R2.1).
          expect(snap.profile).toEqual(jsonNormalize(expectedProfile));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
