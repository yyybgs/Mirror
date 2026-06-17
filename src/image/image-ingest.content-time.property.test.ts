// Feature: life-emotion-companion, Property 31: Image-derived events carry analyzer output and use the Entry's recorded time
//
// Property 31: For any persisted Entry with one or more processable
// Image_Attachments (a valid attachment set: <=9 images, each <=10MB, each in an
// accepted format) and a Vision_Analyzer stubbed to return SUCCESS emotional and
// scene content for every image, `ingestImageEntry` succeeds and produces, for
// each attachment, at least one image-provenance Emotional_Event. Every produced
// image event has:
//   - provenance === "image",
//   - recorded_at === entry.created_at (R13.4),
//   - source_attachment_id pointing at a real attachment in the set, and
//   - emotion + scene derived from THAT attachment's analyzer output (R13.3).
//
// Validates: Requirements 13.3, 13.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ingestImageEntry } from "./image-ingest";
import type { Entry, EmotionalEvent, ImageAttachment } from "../types/index";
import { MAX_IMAGE_BYTES, ACCEPTED_IMAGE_FORMATS } from "./image-validator";
import type { ImageFormat } from "../types/index";
import type { VisionResult, VisionSuccess } from "../vision/vision-analyzer";

/** An accepted image format (jpeg/png/gif/webp), drawn from the module constant. */
const acceptedFormat: fc.Arbitrary<ImageFormat> = fc.constantFrom(
  ...(ACCEPTED_IMAGE_FORMATS as readonly ImageFormat[]),
);

/** A byte size within the inclusive 10MB limit, with the boundary represented. */
const validBytes: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 0, max: MAX_IMAGE_BYTES }),
  fc.constantFrom(0, 1, MAX_IMAGE_BYTES - 1, MAX_IMAGE_BYTES),
);

/**
 * A "canonical" success analysis: a non-empty label, a finite valence already in
 * [-1, 1], and themes that are all non-empty. Keeping the generated content in
 * canonical form means the ingest's sanitization is a no-op, so the folded
 * event's emotion must equal this exact analyzer output — letting the property
 * assert derivation faithfully (R13.3) without re-implementing sanitization.
 */
const canonicalEmotion: fc.Arbitrary<VisionSuccess["emotion"]> = fc.record({
  label: fc
    .string({ minLength: 1, maxLength: 20 })
    .filter((s) => s.trim().length > 0),
  valence: fc
    .float({ min: -1, max: 1, noNaN: true })
    .map((v) => (Object.is(v, -0) ? 0 : v)),
  themes: fc.array(
    fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s.length > 0),
    { maxLength: 4 },
  ),
});

/** A SUCCESS VisionResult carrying canonical emotion + an arbitrary scene. */
const successResult: fc.Arbitrary<VisionSuccess> = fc.record({
  ok: fc.constant<true>(true),
  emotion: canonicalEmotion,
  scene: fc.string({ maxLength: 40 }),
});

/**
 * A complete, internally consistent scenario: an Entry, a VALID set of 1..9
 * Image_Attachments belonging to it, and a success VisionResult per attachment.
 * Attachment ids are unique (suffixed by index) so the results map is unambiguous
 * and `source_attachment_id` resolution is exact.
 */
const scenario = fc
  .record({
    entryId: fc.uuid(),
    userId: fc.uuid(),
    createdAt: fc.integer({ min: 0, max: 4_102_444_800_000 }),
    images: fc.array(
      fc.record({ format: acceptedFormat, bytes: validBytes, result: successResult }),
      { minLength: 1, maxLength: 9 },
    ),
  })
  .map(({ entryId, userId, createdAt, images }) => {
    const attachments: ImageAttachment[] = images.map((img, i) => ({
      attachment_id: `${entryId}:att:${i}`,
      entry_id: entryId,
      user_id: userId,
      format: img.format,
      bytes: img.bytes,
      storage_ref: `ref:${i}`,
      processed: false,
      created_at: createdAt,
    }));

    const results = new Map<string, VisionResult>();
    attachments.forEach((att, i) => {
      results.set(att.attachment_id, images[i].result);
    });

    const entry: Entry = {
      entry_id: entryId,
      user_id: userId,
      text: "an entry with images",
      char_count: 20,
      created_at: createdAt,
      image_attachment_ids: attachments.map((a) => a.attachment_id),
    };

    return { entry, attachments, results };
  });

describe("Property 31: Image-derived events carry analyzer output and use the Entry's recorded time", () => {
  it("produces image events with provenance 'image', the Entry's recorded_at, and analyzer-derived emotion/scene", () => {
    fc.assert(
      fc.property(scenario, ({ entry, attachments, results }) => {
        const textEvents: EmotionalEvent[] = [];

        const out = ingestImageEntry({ entry, attachments, textEvents, results });

        // A valid set with success results must succeed (R13.2 does not reject).
        expect(out.ok).toBe(true);
        if (!out.ok) return; // narrows the union for TypeScript

        // At least one image-provenance event is produced for the Entry, and in
        // fact exactly one per processable attachment.
        expect(out.imageEvents.length).toBeGreaterThanOrEqual(1);
        expect(out.imageEvents).toHaveLength(attachments.length);

        const byId = new Map(attachments.map((a) => [a.attachment_id, a]));

        for (const event of out.imageEvents) {
          // provenance is always "image" (R13.3).
          expect(event.provenance).toBe("image");

          // recorded_at equals the Entry's recorded time (R13.4).
          expect(event.recorded_at).toBe(entry.created_at);

          // source_attachment_id points at a real attachment in the set (R13.3).
          expect(event.source_attachment_id).toBeDefined();
          const att = byId.get(event.source_attachment_id as string);
          expect(att).toBeDefined();

          // The event's emotion + scene are derived from THAT attachment's
          // analyzer output (R13.3). Canonical inputs survive sanitization
          // unchanged, so equality is exact.
          const result = results.get(event.source_attachment_id as string);
          expect(result?.ok).toBe(true);
          if (!result || !result.ok) return;
          expect(event.emotion).toEqual(result.emotion);
          expect(event.scene).toBe(result.scene);

          // Event is bound to the Entry's account/origin.
          expect(event.entry_id).toBe(entry.entry_id);
          expect(event.user_id).toBe(entry.user_id);
        }

        // Every attachment is represented exactly once across the produced
        // image events (no attachment dropped, none invented).
        const eventAttachmentIds = out.imageEvents
          .map((e) => e.source_attachment_id)
          .sort();
        const attachmentIds = attachments.map((a) => a.attachment_id).sort();
        expect(eventAttachmentIds).toEqual(attachmentIds);
      }),
      { numRuns: 100 },
    );
  });
});
