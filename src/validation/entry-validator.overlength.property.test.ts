// Feature: life-emotion-companion, Property 3: Over-length Entries are rejected without mutation
//
// Property 3: For any text whose code-point count exceeds the maximum
// (MAX_ENTRY_CODE_POINTS = 5000) and which contains at least one non-whitespace
// character, `validate(text)` rejects it with `ok: false`, `reason: "too_long"`,
// and `charCount` equal to the TRUE Unicode code-point count of the text (the
// current count the UI must surface, R1.4). Validation is a pure function, so it
// performs no mutation; rejecting an over-length Entry therefore leaves the
// Memory_Store unchanged by construction (nothing is persisted on rejection).
//
// Astral-plane characters (emoji / surrogate pairs) are included so the
// reported count is exercised against true code points, not the UTF-16
// `String.length` (which would over-count surrogate pairs).
//
// Validates: Requirements 1.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  countCharacters,
  validate,
  MAX_ENTRY_CODE_POINTS,
} from "./entry-validator";

/**
 * A pool of astral-plane characters (each a single Unicode code point encoded
 * as a UTF-16 surrogate pair, i.e. `.length === 2`). Mixing these into the
 * generated text guarantees the code-point-vs-UTF-16-code-unit distinction is
 * exercised by the over-length path.
 */
const astralCodePoint = fc.constantFrom(
  "😀", // U+1F600 grinning face
  "🧵", // U+1F9F5 thread
  "🌟", // U+1F31F glowing star
  "🎉", // U+1F389 party popper
  "👍", // U+1F44D thumbs up
  "🔥", // U+1F525 fire
  "𐍈", // U+10348 gothic letter hwair
  "𠀀", // U+20000 CJK extension B
);

/**
 * A single non-whitespace Unicode code point, drawn as a one-code-point string.
 * `fc.fullUnicode()` yields exactly one code point (combining surrogate pairs),
 * so each element contributes exactly 1 to the expected code-point count.
 * Astral characters are weighted heavily so most generated strings contain at
 * least one surrogate pair, and whitespace is filtered out so the assembled
 * text always carries content (making "too_long" rather than "empty" the
 * governing rejection reason).
 */
const nonWhitespaceCodePoint: fc.Arbitrary<string> = fc.oneof(
  astralCodePoint,
  astralCodePoint,
  fc.fullUnicode().filter((c) => /\S/u.test(c)),
);

/**
 * Builds an over-length text: an array of single non-whitespace code points
 * whose length is strictly greater than MAX_ENTRY_CODE_POINTS. Sizes are kept
 * modest (5001..6000 code points) for speed while still crossing the boundary.
 * The array length is the KNOWN true code-point count.
 */
function overLengthText(): fc.Arbitrary<{ text: string; count: number }> {
  return fc
    .array(nonWhitespaceCodePoint, {
      minLength: MAX_ENTRY_CODE_POINTS + 1,
      maxLength: MAX_ENTRY_CODE_POINTS + 1000,
    })
    .map((codePoints) => ({
      text: codePoints.join(""),
      count: codePoints.length,
    }));
}

describe("Property 3: Over-length Entries are rejected without mutation", () => {
  it("rejects > 5000 code points as too_long and reports the true code-point count", () => {
    fc.assert(
      fc.property(overLengthText(), ({ text, count }) => {
        // The generator guarantees content and > 5000 code points.
        expect(count).toBeGreaterThan(MAX_ENTRY_CODE_POINTS);

        // The reported count must be the true code-point count, not the UTF-16
        // length; the latter is strictly greater whenever a surrogate pair is
        // present, so asserting against the known array length pins the
        // code-point semantics (R1.4).
        expect(countCharacters(text)).toBe(count);

        const result = validate(text);
        expect(result.ok).toBe(false);
        // Narrow the union so `reason` is accessible.
        if (result.ok === false) {
          expect(result.reason).toBe("too_long");
          expect(result.charCount).toBe(count);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("validation is pure: repeated calls do not mutate input or change the result (no store mutation on rejection)", () => {
    fc.assert(
      fc.property(overLengthText(), ({ text, count }) => {
        const before = text;
        const first = validate(text);
        const second = validate(text);
        // Pure function: identical inputs yield identical results and the input
        // string is unchanged, so a rejected Entry persists nothing (R1.4).
        expect(second).toEqual(first);
        expect(text).toBe(before);
        expect(first).toEqual({
          ok: false,
          reason: "too_long",
          charCount: count,
        });
      }),
      { numRuns: 100 },
    );
  });

  it("rejects exactly one code point over the boundary (5001) as too_long", () => {
    const justOver = "😀".repeat(MAX_ENTRY_CODE_POINTS + 1);
    expect(countCharacters(justOver)).toBe(MAX_ENTRY_CODE_POINTS + 1);
    expect(validate(justOver)).toEqual({
      ok: false,
      reason: "too_long",
      charCount: MAX_ENTRY_CODE_POINTS + 1,
    });
  });
});
