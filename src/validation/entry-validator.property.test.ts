// Feature: life-emotion-companion, Property 1: Entry length validation by Unicode code point
//
// Property 1: For any text whose length is N Unicode code points,
// `countCharacters(text)` returns N (counting each code point as exactly 1,
// NOT the UTF-16 code-unit length), and `validate(text)` accepts the text with
// the correct `charCount` whenever it has 1..5000 code points and at least one
// non-whitespace character. Astral-plane characters (emoji / surrogate pairs)
// must each count as a single character.
//
// Validates: Requirements 1.2

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  countCharacters,
  validate,
  MAX_ENTRY_CODE_POINTS,
} from "./entry-validator";

/**
 * A small pool of astral-plane characters (each a single Unicode code point
 * encoded as a UTF-16 surrogate pair, i.e. `.length === 2`). Including these
 * guarantees the generated strings exercise the code-point-vs-UTF-16-code-unit
 * distinction rather than only BMP characters.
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
 * so every element contributes exactly 1 to the expected code-point count. We
 * weight astral characters heavily so most generated strings contain at least
 * one, keeping the surrogate-pair path well covered, and filter out whitespace
 * so the assembled text always has content.
 */
const nonWhitespaceCodePoint: fc.Arbitrary<string> = fc.oneof(
  astralCodePoint,
  astralCodePoint,
  fc.fullUnicode().filter((c) => /\S/u.test(c)),
);

/**
 * Builds a record carrying an array of single-code-point strings, the assembled
 * text, and the KNOWN code-point count (the array length). Constraining the
 * generator to per-code-point pieces is what lets us assert the exact expected
 * count.
 */
function knownLengthText(
  minLength: number,
  maxLength: number,
): fc.Arbitrary<{ text: string; count: number }> {
  return fc
    .array(nonWhitespaceCodePoint, { minLength, maxLength })
    .map((codePoints) => ({
      text: codePoints.join(""),
      count: codePoints.length,
    }));
}

describe("Property 1: Entry length validation by Unicode code point", () => {
  it("countCharacters returns the Unicode code-point count, not the UTF-16 length", () => {
    fc.assert(
      fc.property(knownLengthText(0, 400), ({ text, count }) => {
        // The defining property: counts code points, not UTF-16 code units.
        expect(countCharacters(text)).toBe(count);
        // Sanity: UTF-16 length is always >= the code-point count, and is
        // strictly greater whenever any astral (surrogate-pair) char is present.
        expect(text.length).toBeGreaterThanOrEqual(count);
      }),
      { numRuns: 100 },
    );
  });

  it("counts astral-plane characters as a single character each", () => {
    fc.assert(
      fc.property(
        fc.array(astralCodePoint, { minLength: 1, maxLength: 200 }),
        (codePoints) => {
          const text = codePoints.join("");
          // Every astral char is a surrogate pair, so UTF-16 length is double.
          expect(text.length).toBe(codePoints.length * 2);
          // But the code-point count must equal the number of characters.
          expect(countCharacters(text)).toBe(codePoints.length);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("validate accepts 1..5000 code points with content and reports the correct charCount", () => {
    fc.assert(
      fc.property(
        knownLengthText(1, MAX_ENTRY_CODE_POINTS),
        ({ text, count }) => {
          // Generator only emits 1..5000 non-whitespace code points, which is
          // exactly the accepted range with guaranteed content (R1.2).
          const result = validate(text);
          expect(result.ok).toBe(true);
          expect(result.charCount).toBe(count);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("accepts the inclusive boundaries (1 and 5000 code points)", () => {
    const one = "🧵";
    expect(countCharacters(one)).toBe(1);
    expect(validate(one)).toEqual({ ok: true, charCount: 1 });

    const fiveThousand = "😀".repeat(MAX_ENTRY_CODE_POINTS);
    expect(countCharacters(fiveThousand)).toBe(MAX_ENTRY_CODE_POINTS);
    expect(validate(fiveThousand)).toEqual({
      ok: true,
      charCount: MAX_ENTRY_CODE_POINTS,
    });
  });
});
