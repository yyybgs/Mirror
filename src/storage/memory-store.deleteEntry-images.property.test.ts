// Feature: life-emotion-companion, Property 33: Single-Entry deletion cascades to solely-attached images
//
// Property 33: For any set of Entries persisted through a Memory_Store, with a
// collection of Image_Attachments each attached to exactly one of those Entries
// (`attachment.entry_id` names its owning Entry), deleting a single Entry `E`
// via `deleteEntry(userId, E)` cascades precisely to the images attached solely
// to `E`. After the delete, `loadAll`:
//   (a) no longer contains Entry `E`;
//   (b) contains no Image_Attachment whose `entry_id === E`;
//   (c) leaves every Image_Attachment attached to a *different* Entry unchanged;
//   (d) leaves every other Entry intact.
//
// Validates: Requirements 13.12

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MemoryStore,
  createInMemoryRawStore,
} from "./memory-store";
import type { Entry, ImageAttachment } from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so the store preserves them verbatim.
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });

/** Build an Entry from a chosen id; user_id is rebound by putEntry. */
function entryFrom(entryId: string, ts: number): Entry {
  return {
    entry_id: entryId,
    user_id: "",
    text: "",
    char_count: 0,
    created_at: ts,
    image_attachment_ids: [],
  };
}

/**
 * Generate a scenario: several Entries (unique ids, >= 2 so a non-deleted Entry
 * always remains), a set of Image_Attachments each linked to one of those
 * Entries, and the index of the Entry to delete.
 */
const scenarioArb = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 12 }), {
    minLength: 2,
    maxLength: 5,
  })
  .chain((entryIds) => {
    const entries = entryIds.map((id) => fc.tuple(fc.constant(id), tsArb));
    return fc.record({
      entries: fc.tuple(...entries).map((pairs) =>
        pairs.map(([id, ts]) => entryFrom(id, ts)),
      ),
      // Each attachment is linked to one of the existing entries' ids.
      attachments: fc.uniqueArray(
        fc.record({
          attachment_id: fc.string({ minLength: 1, maxLength: 12 }),
          entry_id: fc.constantFrom(...entryIds),
          user_id: fc.constant(""),
          format: fc.constantFrom("jpeg", "png", "gif", "webp") as fc.Arbitrary<
            ImageAttachment["format"]
          >,
          bytes: fc.nat(),
          storage_ref: fc.string(),
          processed: fc.boolean(),
          created_at: tsArb,
        }),
        { selector: (a) => a.attachment_id, maxLength: 8 },
      ),
      // Which entry to delete.
      deleteIndex: fc.integer({ min: 0, max: entryIds.length - 1 }),
    });
  });

describe("Property 33: Single-Entry deletion cascades to solely-attached images", () => {
  it("deleteEntry removes the entry and its solely-attached images, leaving others intact", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 20 }),
        scenarioArb,
        async (userId, { entries, attachments, deleteIndex }) => {
          const raw = createInMemoryRawStore();
          const store = new MemoryStore({ raw });

          for (const e of entries) await store.putEntry(userId, e);
          for (const a of attachments) await store.putImageAttachment(userId, a);

          const targetId = entries[deleteIndex].entry_id;

          // Snapshot before deletion to compare survivors verbatim.
          const before = await store.loadAll(userId);

          await store.deleteEntry(userId, targetId);

          const after = await store.loadAll(userId);

          // (a) The deleted Entry is gone.
          expect(
            after.entries.some((e) => e.entry_id === targetId),
          ).toBe(false);

          // (d) Every other Entry remains, byte-for-byte unchanged.
          const expectedEntries = before.entries.filter(
            (e) => e.entry_id !== targetId,
          );
          expect(after.entries).toEqual(expectedEntries);

          // (b) No Image_Attachment attached to the deleted Entry survives.
          expect(
            after.imageAttachments.some((a) => a.entry_id === targetId),
          ).toBe(false);

          // (c) Attachments of other Entries remain, byte-for-byte unchanged.
          const expectedAttachments = before.imageAttachments.filter(
            (a) => a.entry_id !== targetId,
          );
          expect(after.imageAttachments).toEqual(expectedAttachments);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
