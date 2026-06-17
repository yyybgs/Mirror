// Feature: life-emotion-companion, Property 29: Image attachment input validation by count, size, and format
//
// Property 29: For any list of candidate image attachments, `validate` returns
// `ok: true` if and only if the list contains at most 9 items AND every item's
// size is at most 10MB (MAX_IMAGE_BYTES) AND every item's format is one of the
// accepted formats (jpeg/png/gif/webp). Otherwise it returns `ok: false`
// enumerating EXACTLY the violated constraints (too_many / oversize / bad_format
// with the correct 0-based indices) and a message naming the per-Entry count
// limit (9), the per-image size limit (10MB), and the accepted formats.
//
// Validates: Requirements 13.1, 13.2

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  validate,
  type CandidateImageAttachment,
  type ImageValidationViolation,
  MAX_IMAGES_PER_ENTRY,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_SIZE_LABEL,
  ACCEPTED_IMAGE_FORMATS,
} from "./image-validator";

/**
 * Formats that the validator must accept. Drawn directly from the module's
 * exported constant so the generator stays in lock-step with the spec.
 */
const acceptedFormat: fc.Arbitrary<string> = fc.constantFrom(
  ...ACCEPTED_IMAGE_FORMATS,
);

/**
 * Formats that the validator must reject. Includes look-alikes (wrong case,
 * adjacent MIME-ish strings) and clearly invalid values so the `bad_format`
 * path is exercised across a realistic untrusted-input space. None of these
 * appears in {@link ACCEPTED_IMAGE_FORMATS}.
 */
const rejectedFormat: fc.Arbitrary<string> = fc.constantFrom(
  "JPEG", // accepted set is lower-case only
  "PNG",
  "jpg", // common alias, not in the accepted set
  "image/png", // MIME type, not a bare format
  "bmp",
  "tiff",
  "svg",
  "heic",
  "",
  "  ",
);

/**
 * Byte sizes that straddle the 10MB limit so both the in-bounds and oversize
 * branches are hit, including the inclusive boundary (exactly MAX_IMAGE_BYTES
 * is accepted; one byte over is oversize).
 */
const straddlingBytes: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 0, max: MAX_IMAGE_BYTES }), // accepted range (inclusive)
  fc.integer({ min: MAX_IMAGE_BYTES + 1, max: MAX_IMAGE_BYTES * 2 }), // oversize
  fc.constantFrom(
    0,
    1,
    MAX_IMAGE_BYTES - 1,
    MAX_IMAGE_BYTES, // boundary: still accepted
    MAX_IMAGE_BYTES + 1, // boundary: first oversize value
  ),
);

/**
 * A candidate attachment whose format may be valid or invalid and whose size
 * may be in- or out-of-bounds, mixing the two format pools so a single set can
 * contain any combination of good/bad items.
 */
const candidateAttachment: fc.Arbitrary<CandidateImageAttachment> = fc.record({
  format: fc.oneof(acceptedFormat, rejectedFormat),
  bytes: straddlingBytes,
});

/**
 * Attachment sets with counts spanning 0..15 — straddling the 9-item limit so
 * both the accepted-count and `too_many` branches are well covered, with the
 * empty (text-only Entry) case included.
 */
const attachmentSet: fc.Arbitrary<CandidateImageAttachment[]> = fc.array(
  candidateAttachment,
  { minLength: 0, maxLength: 15 },
);

/** Independent recomputation of the accepted formats as a lookup set. */
const acceptedFormatSet = new Set<string>(ACCEPTED_IMAGE_FORMATS);

/** Indices (0-based) of attachments whose size strictly exceeds the limit. */
function expectedOversizeIndices(set: readonly CandidateImageAttachment[]): number[] {
  const indices: number[] = [];
  set.forEach((a, i) => {
    if (a.bytes > MAX_IMAGE_BYTES) indices.push(i);
  });
  return indices;
}

/** Indices (0-based) of attachments whose format is not in the accepted set. */
function expectedBadFormatIndices(set: readonly CandidateImageAttachment[]): number[] {
  const indices: number[] = [];
  set.forEach((a, i) => {
    if (!acceptedFormatSet.has(a.format)) indices.push(i);
  });
  return indices;
}

describe("Property 29: Image attachment input validation by count, size, and format", () => {
  it("returns ok iff count<=9 AND every size<=10MB AND every format accepted", () => {
    fc.assert(
      fc.property(attachmentSet, (set) => {
        // Expected acceptance computed independently of the implementation.
        const tooMany = set.length > MAX_IMAGES_PER_ENTRY;
        const oversize = expectedOversizeIndices(set);
        const badFormat = expectedBadFormatIndices(set);
        const expectedOk =
          !tooMany && oversize.length === 0 && badFormat.length === 0;

        const result = validate(set);
        expect(result.ok).toBe(expectedOk);
      }),
      { numRuns: 100 },
    );
  });

  it("on failure enumerates exactly the violated constraints with correct indices and a message naming all limits", () => {
    fc.assert(
      fc.property(attachmentSet, (set) => {
        const tooMany = set.length > MAX_IMAGES_PER_ENTRY;
        const oversize = expectedOversizeIndices(set);
        const badFormat = expectedBadFormatIndices(set);
        const shouldFail =
          tooMany || oversize.length > 0 || badFormat.length > 0;

        const result = validate(set);
        if (!shouldFail) {
          expect(result.ok).toBe(true);
          return;
        }

        expect(result.ok).toBe(false);
        if (result.ok) return; // narrows the union for TypeScript

        const byKind = (k: ImageValidationViolation["kind"]) =>
          result.violations.filter((v) => v.kind === k);

        // too_many appears iff the count exceeds the limit, and carries the
        // actual count and the limit (9).
        const tooManyViolations = byKind("too_many");
        if (tooMany) {
          expect(tooManyViolations).toHaveLength(1);
          const v = tooManyViolations[0];
          expect(v).toMatchObject({
            kind: "too_many",
            count: set.length,
            limit: MAX_IMAGES_PER_ENTRY,
          });
        } else {
          expect(tooManyViolations).toHaveLength(0);
        }

        // oversize appears iff some item is too large, listing exactly the
        // offending indices (in order) and the byte limit.
        const oversizeViolations = byKind("oversize");
        if (oversize.length > 0) {
          expect(oversizeViolations).toHaveLength(1);
          const v = oversizeViolations[0];
          expect(v).toMatchObject({
            kind: "oversize",
            indices: oversize,
            limit: MAX_IMAGE_BYTES,
          });
        } else {
          expect(oversizeViolations).toHaveLength(0);
        }

        // bad_format appears iff some item has an unaccepted format, listing
        // exactly the offending indices (in order) and the accepted set.
        const badFormatViolations = byKind("bad_format");
        if (badFormat.length > 0) {
          expect(badFormatViolations).toHaveLength(1);
          const v = badFormatViolations[0];
          expect(v).toMatchObject({
            kind: "bad_format",
            indices: badFormat,
            accepted: ACCEPTED_IMAGE_FORMATS,
          });
        } else {
          expect(badFormatViolations).toHaveLength(0);
        }

        // Exactly the violated constraints are enumerated — no extras.
        const expectedCount =
          (tooMany ? 1 : 0) +
          (oversize.length > 0 ? 1 : 0) +
          (badFormat.length > 0 ? 1 : 0);
        expect(result.violations).toHaveLength(expectedCount);

        // The single message names the count limit (9), the size (10MB), and
        // every accepted format (R13.2).
        expect(result.message).toContain(String(MAX_IMAGES_PER_ENTRY));
        expect(result.message).toContain(MAX_IMAGE_SIZE_LABEL);
        for (const fmt of ACCEPTED_IMAGE_FORMATS) {
          expect(result.message).toContain(fmt.toUpperCase());
        }
      }),
      { numRuns: 100 },
    );
  });

  it("accepts the empty (text-only) Entry and the boundary at exactly 9 in-bounds accepted images", () => {
    expect(validate([])).toEqual({ ok: true });

    const nineAccepted: CandidateImageAttachment[] = Array.from(
      { length: MAX_IMAGES_PER_ENTRY },
      () => ({ format: "png", bytes: MAX_IMAGE_BYTES }),
    );
    expect(validate(nineAccepted)).toEqual({ ok: true });
  });
});
