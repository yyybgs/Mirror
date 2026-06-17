// Feature: life-emotion-companion, Property 22: Single-Entry deletion cascades only to solely-derived events
//
// Property 22: For a user with several persisted Entries and several persisted
// Emotional_Events — each event derived from (linked to) exactly one of those
// Entries via its `entry_id` — deleting a single Entry E with
// `deleteEntry(user, E)` removes:
//   (a) the Entry E itself, and
//   (b) every Emotional_Event whose origin `entry_id` is E (events derived
//       SOLELY from E),
// while leaving entirely intact:
//   (c) every Emotional_Event derived from any OTHER Entry, and
//   (d) every other Entry.
// This is precisely "remove that Entry and the Emotional_Event records derived
// solely from that Entry" (R8.5).
//
// Validates: Requirements 8.5

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MemoryStore, createInMemoryRawStore } from "./memory-store";
import type { EmotionalEvent, Entry } from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so the store preserves them verbatim.
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });
const themesArb: fc.Arbitrary<string[]> = fc.array(fc.string(), { maxLength: 4 });

/** Build an Entry generator with a fixed entry_id (user_id bound on put). */
function entryWithId(entryId: string): fc.Arbitrary<Entry> {
  return fc.record({
    entry_id: fc.constant(entryId),
    user_id: fc.constant(""),
    text: fc.string(),
    char_count: fc.nat(),
    created_at: tsArb,
    image_attachment_ids: fc.array(fc.string(), { maxLength: 4 }),
  });
}

/** Build an Emotional_Event generator linked to one of `entryIds`. */
function eventWithId(
  eventId: string,
  entryIds: string[],
): fc.Arbitrary<EmotionalEvent> {
  return fc.record({
    event_id: fc.constant(eventId),
    entry_id: fc.constantFrom(...entryIds),
    user_id: fc.constant(""),
    emotion: fc.record({
      label: fc.string(),
      valence: fc.double({ min: -1, max: 1, noNaN: true }),
      themes: themesArb,
    }),
    provenance: fc.constantFrom("text", "image", "import") as fc.Arbitrary<
      EmotionalEvent["provenance"]
    >,
    recorded_at: tsArb,
  });
}

/**
 * A coherent scenario: several uniquely-keyed Entries, several uniquely-keyed
 * Emotional_Events each linked to one of those Entries (event.entry_id is one
 * of the entries' ids), and a chosen Entry id E to delete.
 */
interface Scenario {
  entries: Entry[];
  events: EmotionalEvent[];
  deleteId: string;
}

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 10 }), {
    minLength: 1,
    maxLength: 5,
  })
  .chain((entryIds) =>
    fc.record({
      entries: fc.tuple(...entryIds.map((id) => entryWithId(id))),
      // Unique event ids, then map each to an event linked to some entry id.
      events: fc
        .uniqueArray(fc.string({ minLength: 1, maxLength: 10 }), {
          maxLength: 6,
        })
        .chain((eventIds) =>
          eventIds.length === 0
            ? fc.constant([] as EmotionalEvent[])
            : fc.tuple(...eventIds.map((eid) => eventWithId(eid, entryIds))),
        ),
      deleteId: fc.constantFrom(...entryIds),
    }),
  );

describe("Property 22: Single-Entry deletion cascades only to solely-derived events", () => {
  it("deleteEntry removes the Entry and exactly the events derived solely from it, leaving others intact", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 20 }),
        scenarioArb,
        async (userId, { entries, events, deleteId }) => {
          const raw = createInMemoryRawStore();
          const store = new MemoryStore({ raw });

          for (const e of entries) await store.putEntry(userId, e);
          for (const ev of events) await store.putEmotionalEvent(userId, ev);

          // The events we expect to survive: those whose origin is NOT deleteId.
          const survivingEventIds = new Set(
            events
              .filter((ev) => ev.entry_id !== deleteId)
              .map((ev) => ev.event_id),
          );
          // The entries we expect to survive: every entry but deleteId.
          const survivingEntryIds = new Set(
            entries
              .filter((e) => e.entry_id !== deleteId)
              .map((e) => e.entry_id),
          );

          // Capture the pre-deletion events keyed by id to verify survivors are
          // left UNCHANGED (not merely present).
          const beforeEventsById = new Map(
            (await store.loadAll(userId)).emotionalEvents.map((ev) => [
              ev.event_id,
              ev,
            ]),
          );

          await store.deleteEntry(userId, deleteId);

          const after = await store.loadAll(userId);
          const afterEntryIds = new Set(after.entries.map((e) => e.entry_id));
          const afterEventIds = new Set(
            after.emotionalEvents.map((ev) => ev.event_id),
          );

          // (a) The deleted Entry is gone.
          expect(afterEntryIds.has(deleteId)).toBe(false);

          // (d) Every other Entry remains.
          for (const id of survivingEntryIds) {
            expect(afterEntryIds.has(id)).toBe(true);
          }
          expect(after.entries.length).toBe(survivingEntryIds.size);

          // (b) Every Emotional_Event derived solely from E is gone, and
          // (c) every event derived from another Entry survives unchanged.
          expect(afterEventIds).toEqual(survivingEventIds);
          for (const ev of after.emotionalEvents) {
            expect(ev.entry_id).not.toBe(deleteId);
            expect(ev).toEqual(beforeEventsById.get(ev.event_id));
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
