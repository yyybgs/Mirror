// Feature: life-emotion-companion, Property 2: Whitespace-only and empty Entries are rejected without mutation
//
// Property 2: For any text that is the empty string or composed solely of
// whitespace code points (spaces, tabs, newlines, and assorted Unicode
// whitespace such as NBSP, EN/EM spaces, line/paragraph separators, ideographic
// space, etc.), `validate(text)` rejects it with `ok: false` and
// `reason: "empty"`, reporting the current code-point count as `charCount`, and
// does so WITHOUT mutating its input. `validate` is a pure function over an
// immutable string and touches no Memory_Store, so "without mutation" is
// witnessed by the input string value being unchanged across the call and by
// the function returning the rejection rather than persisting anything (R1.3).
//
// Validates: Requirements 1.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { countCharacters, validate } from "./entry-validator";

/**
 * A pool of single-code-point whitespace characters spanning ASCII control
 * whitespace and a broad selection of Unicode whitespace categories matched by
 * the `\s` class under the `u` flag. Drawing from this pool (rather than only
 * `" "`) ensures the property exercises the full notion of "whitespace" the
 * spec refers to in R1.3.
 */
const whitespaceCodePoint = fc.constantFrom(
  " ", // U+0020 space
  "\t", // U+0009 tab
  "\n", // U+000A line feed
  "\r", // U+000D carriage return
  "\f", // U+000C form feed
  "\v", // U+000B vertical tab
  "\u00A0", // no-break space
  "\u1680", // ogham space mark
  "\u2000", // en quad
  "\u2003", // em space
  "\u2009", // thin space
  "\u200A", // hair space
  "\u2028", // line separator
  "\u2029", // paragraph separator
  "\u202F", // narrow no-break space
  "\u205F", // medium mathematical space
  "\u3000", // ideographic space
  "\uFEFF", // zero-width no-break space (BOM)
);

/**
 * Generates strings made up exclusively of whitespace code points, including
 * the empty string (`minLength: 0`). Each generated string therefore has zero
 * non-whitespace content and must be rejected as `"empty"`.
 */
const whitespaceOnlyText: fc.Arbitrary<string> = fc
  .array(whitespaceCodePoint, { minLength: 0, maxLength: 200 })
  .map((parts) => parts.join(""));

describe("Property 2: Whitespace-only and empty Entries are rejected without mutation", () => {
  it("rejects whitespace-only and empty text as reason 'empty' with the current charCount", () => {
    fc.assert(
      fc.property(whitespaceOnlyText, (text) => {
        // Capture the input value before the call so we can prove validate is a
        // pure, non-mutating function (the Memory_Store is untouched because the
        // result is a rejection, not a persisted record).
        const before = text;

        const result = validate(text);

        expect(result.ok).toBe(false);
        // Narrow for the discriminated union, then assert the rejection reason.
        if (result.ok === false) {
          expect(result.reason).toBe("empty");
          // charCount always reports the current code-point count.
          expect(result.charCount).toBe(countCharacters(text));
        }

        // Input is unchanged across the call — no mutation occurred.
        expect(text).toBe(before);
      }),
      { numRuns: 100 },
    );
  });

  it("rejects the empty string explicitly", () => {
    expect(validate("")).toEqual({ ok: false, reason: "empty", charCount: 0 });
  });

  it("rejects a mix of common whitespace characters", () => {
    const mixed = " \t\n\r\u00A0\u2003\u3000";
    expect(validate(mixed)).toEqual({
      ok: false,
      reason: "empty",
      charCount: countCharacters(mixed),
    });
  });
});
