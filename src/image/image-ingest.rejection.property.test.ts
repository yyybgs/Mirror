// Feature: life-emotion-companion, Property 30: Rejected image submissions leave the store unchanged and report the limits
//
// Property 30: For ANY invalid Image_Attachment set (more than 9 images, and/or
// an oversize image > 10MB, and/or a format outside {jpeg,png,gif,webp}),
// `ingestImageEntry` returns a store-unchanged rejection: `ok: false` whose
// `violations` enumerate EXACTLY the problems actually present (too_many /
// oversize / bad_format with the correct 0-based indices), whose `message`
// names the per-Entry count limit (9), the per-image size limit (10MB), and the
// accepted formats, and which folds NOTHING — the result carries no
// `imageEvents` and no `textEvents`, so the caller leaves the Memory_Store
// unchanged. Control: a valid set returns `ok: true`.
//
// Validates: Requirements 13.2

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ingestImageEntry,
  type ImageIngestInput,
  type VisionResultsByAttachment,
} from "./image-ingest";
import {
  MAX_IMAGES_PER_ENTRY,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_SIZE_LABEL,
  ACCEPTED_IMAGE_FORMATS,
} from "./image-validator";
import type { Entry, EmotionalEvent, ImageAttachment, ImageFormat } from "@/types/index";

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** An arbitrary Entry; only `entry_id`/`user_id`/`created_at` matter to ingest. */
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: fc.string({ minLength: 1, maxLength: 24 }),
  user_id: fc.string({ minLength: 1, maxLength: 24 }),
  text: fc.string({ minLength: 1, maxLength: 200 }),
  char_count: fc.integer({ min: 1, max: 5000 }),
  created_at: fc.integer({ min: 0, max: 4_102_444_800_000 }),
  image_attachment_ids: fc.array(fc.string({ minLength: 1, maxLength: 8 }), {
    maxLength: 9,
  }),
});

/** Text-derived events that MUST NOT appear in a rejection result. */
const textEventArb: fc.Arbitrary<EmotionalEvent> = fc.record({
  event_id: fc.string({ minLength: 1, maxLength: 16 }),
  entry_id: fc.string({ minLength: 1, maxLength: 16 }),
  user_id: fc.string({ minLength: 1, maxLength: 16 }),
  emotion: fc.record({
    label: fc.string({ minLength: 1, maxLength: 12 }),
    valence: fc.double({ min: -1, max: 1, noNaN: true }),
    themes: fc.array(fc.string({ minLength: 1, maxLength: 8 }), { maxLength: 3 }),
  }),
  provenance: fc.constant("text" as const),
  recorded_at: fc.integer({ min: 0, max: 4_102_444_800_000 }),
});

/** Accepted formats — the generator stays in lock-step with the validator. */
const acceptedFormat: fc.Arbitrary<string> = fc.constantFrom(...ACCEPTED_IMAGE_FORMATS);

/** Formats outside the accepted set (case variants, MIME-ish, aliases, junk). */
const rejectedFormat: fc.Arbitrary<string> = fc.constantFrom(
  "JPEG",
  "PNG",
  "jpg",
  "image/png",
  "bmp",
  "tiff",
  "svg",
  "heic",
  "",
);

/** Bytes that straddle the 10MB limit, including the inclusive boundary. */
const straddlingBytes: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 0, max: MAX_IMAGE_BYTES }), // accepted (inclusive boundary)
  fc.integer({ min: MAX_IMAGE_BYTES + 1, max: MAX_IMAGE_BYTES * 2 }), // oversize
);

/**
 * Build a full ImageAttachment from a (possibly invalid) `format`/`bytes`. The
 * `format` is cast to ImageFormat because the format is precisely the untrusted
 * value under test and may fall outside the accepted set (R13.2).
 */
function makeAttachment(
  index: number,
  format: string,
  bytes: number,
): ImageAttachment {
  return {
    attachment_id: `att-${index}`,
    entry_id: "entry-x",
    user_id: "user-x",
    format: format as ImageFormat,
    bytes,
    storage_ref: `ref-${index}`,
    processed: false,
    created_at: 0,
  };
}

/** A candidate attachment with a possibly-invalid format and possibly-oversize bytes. */
const richCandidate: fc.Arbitrary<{ format: string; bytes: number }> = fc.record({
  format: fc.oneof(acceptedFormat, rejectedFormat),
  bytes: straddlingBytes,
});

/** The accepted formats as a lookup set, recomputed independently. */
const acceptedFormatSet = new Set<string>(ACCEPTED_IMAGE_FORMATS);

/** 0-based indices of attachments strictly larger than the limit. */
function oversizeIndicesOf(set: readonly ImageAttachment[]): number[] {
  const indices: number[] = [];
  set.forEach((a, i) => {
    if (a.bytes > MAX_IMAGE_BYTES) indices.push(i);
  });
  return indices;
}

/** 0-based indices of attachments whose format is not accepted. */
function badFormatIndicesOf(set: readonly ImageAttachment[]): number[] {
  const indices: number[] = [];
  set.forEach((a, i) => {
    if (!acceptedFormatSet.has(a.format)) indices.push(i);
  });
  return indices;
}

/** True iff the set violates at least one of count/size/format. */
function isInvalid(set: readonly ImageAttachment[]): boolean {
  return (
    set.length > MAX_IMAGES_PER_ENTRY ||
    oversizeIndicesOf(set).length > 0 ||
    badFormatIndicesOf(set).length > 0
  );
}

/**
 * A guaranteed-INVALID attachment set: counts span 1..15 (so the >9 path is
 * exercised) and items mix good/bad formats and in-/out-of-bounds sizes. If a
 * freely generated set happens to be valid, the first item is forced oversize
 * so the set always violates at least one constraint (R13.2).
 */
const invalidAttachmentSet: fc.Arbitrary<ImageAttachment[]> = fc
  .array(richCandidate, { minLength: 1, maxLength: 15 })
  .map((candidates) => {
    const set = candidates.map((c, i) => makeAttachment(i, c.format, c.bytes));
    if (!isInvalid(set)) {
      // Force a single, predictable violation so the set is never valid.
      set[0] = makeAttachment(0, set[0].format, MAX_IMAGE_BYTES + 1);
    }
    return set;
  });

/** A VALID attachment set: 0..9 items, every format accepted, every size in-bounds. */
const validAttachmentSet: fc.Arbitrary<ImageAttachment[]> = fc
  .array(
    fc.record({
      format: acceptedFormat,
      bytes: fc.integer({ min: 0, max: MAX_IMAGE_BYTES }),
    }),
    { minLength: 0, maxLength: MAX_IMAGES_PER_ENTRY },
  )
  .map((candidates) =>
    candidates.map((c, i) => makeAttachment(i, c.format, c.bytes)),
  );

/** Empty results map — irrelevant on the rejection branch (nothing is folded). */
const emptyResults: VisionResultsByAttachment = new Map();

describe("Property 30: Rejected image submissions leave the store unchanged and report the limits", () => {
  it("rejects every invalid set with the actual violations, the limit message, and NO folded events", () => {
    fc.assert(
      fc.property(
        entryArb,
        invalidAttachmentSet,
        fc.array(textEventArb, { maxLength: 4 }),
        (entry, attachments, textEvents) => {
          const input: ImageIngestInput = {
            entry,
            attachments,
            textEvents,
            results: emptyResults,
          };

          const result = ingestImageEntry(input);

          // Store-unchanged rejection (R13.2).
          expect(result.ok).toBe(false);
          if (result.ok) return; // narrows the union for TypeScript

          // Violations enumerate EXACTLY the problems actually present.
          const tooMany = attachments.length > MAX_IMAGES_PER_ENTRY;
          const oversize = oversizeIndicesOf(attachments);
          const badFormat = badFormatIndicesOf(attachments);

          const byKind = (k: string) =>
            result.violations.filter((v) => v.kind === k);

          if (tooMany) {
            expect(byKind("too_many")).toEqual([
              { kind: "too_many", count: attachments.length, limit: MAX_IMAGES_PER_ENTRY },
            ]);
          } else {
            expect(byKind("too_many")).toHaveLength(0);
          }

          if (oversize.length > 0) {
            expect(byKind("oversize")).toEqual([
              { kind: "oversize", indices: oversize, limit: MAX_IMAGE_BYTES },
            ]);
          } else {
            expect(byKind("oversize")).toHaveLength(0);
          }

          if (badFormat.length > 0) {
            expect(byKind("bad_format")).toEqual([
              { kind: "bad_format", indices: badFormat, accepted: ACCEPTED_IMAGE_FORMATS },
            ]);
          } else {
            expect(byKind("bad_format")).toHaveLength(0);
          }

          const expectedCount =
            (tooMany ? 1 : 0) +
            (oversize.length > 0 ? 1 : 0) +
            (badFormat.length > 0 ? 1 : 0);
          expect(result.violations).toHaveLength(expectedCount);
          expect(expectedCount).toBeGreaterThan(0);

          // Message names the count limit (9), the size (10MB), and every format.
          expect(result.message).toContain(String(MAX_IMAGES_PER_ENTRY)); // "9"
          expect(result.message).toContain(MAX_IMAGE_SIZE_LABEL); // "10MB"
          for (const fmt of ACCEPTED_IMAGE_FORMATS) {
            expect(result.message).toContain(fmt.toUpperCase());
          }

          // Nothing folded — the result carries no events, so the store is
          // left unchanged (R13.2).
          expect("imageEvents" in result).toBe(false);
          expect("textEvents" in result).toBe(false);
          expect("updatedAttachments" in result).toBe(false);
          expect("failures" in result).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("control: a valid set is accepted (ok: true)", () => {
    fc.assert(
      fc.property(entryArb, validAttachmentSet, (entry, attachments) => {
        const result = ingestImageEntry({
          entry,
          attachments,
          textEvents: [],
          results: emptyResults,
        });
        expect(result.ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
