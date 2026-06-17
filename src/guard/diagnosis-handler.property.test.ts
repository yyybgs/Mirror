// Feature: life-emotion-companion, Property 13: Diagnosis requests are declined while preserving the user's message
//
// Property 13: For an arbitrary user message (any Unicode string, including the
// empty string), `handleDiagnosisRequest(originalMessage, options?)` returns a
// response that simultaneously, within the SAME response:
//   - declines the diagnosis/clinical judgment (`declined === true`),
//   - restates Mirror's non-clinical scope (`scope` is non-empty),
//   - recommends a qualified professional (`recommendation` is non-empty), and
//   - carries the decline sentence (`decline` is non-empty),
// AND preserves the user's original message EXACTLY — `originalMessage` on the
// response is byte-for-byte equal to the input string.
//
// This must hold whether or not optional prose overrides are supplied, and
// blank (whitespace-only / empty) overrides must fall back to non-empty
// defaults so the three R10.4 obligations are never silently dropped.
//
// Validates: Requirements 10.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  handleDiagnosisRequest,
  type DiagnosisDeclineOptions,
} from "./diagnosis-handler";

/** True iff `text` contains at least one non-whitespace character. */
function isNonEmpty(text: string): boolean {
  return /\S/u.test(text);
}

/**
 * An optional prose override field: sometimes omitted (undefined), sometimes a
 * blank/whitespace-only string (must trigger the default fallback), and
 * sometimes arbitrary content. Covering all three keeps the "always non-empty"
 * guarantee honest across the override surface.
 */
const overrideField: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom("", " ", "\t", "\n", "   \n\t "),
  fc.fullUnicode(),
  fc.string(),
);

/** Arbitrary options object (or no options at all). */
const optionsArb: fc.Arbitrary<DiagnosisDeclineOptions | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.record({
    decline: overrideField,
    scope: overrideField,
    recommendation: overrideField,
  }),
);

describe("Property 13: Diagnosis requests are declined while preserving the user's message", () => {
  it("declines, restates scope, recommends a professional, and preserves the message byte-for-byte", () => {
    fc.assert(
      fc.property(
        // Full Unicode INCLUDING the empty string (minLength: 0).
        fc.fullUnicodeString({ minLength: 0 }),
        optionsArb,
        (originalMessage, options) => {
          const response =
            options === undefined
              ? handleDiagnosisRequest(originalMessage)
              : handleDiagnosisRequest(originalMessage, options);

          // Declines within the same response.
          expect(response.declined).toBe(true);

          // The three obligations are each present and non-empty, so the single
          // response simultaneously declines, restates the non-clinical scope,
          // and recommends a professional (R10.4).
          expect(isNonEmpty(response.decline)).toBe(true);
          expect(isNonEmpty(response.scope)).toBe(true);
          expect(isNonEmpty(response.recommendation)).toBe(true);

          // The original message is preserved EXACTLY (byte-for-byte equal).
          expect(response.originalMessage).toBe(originalMessage);
          expect(response.originalMessage.length).toBe(originalMessage.length);
          expect([...response.originalMessage]).toEqual([...originalMessage]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("preserves the empty string exactly while still declining with non-empty obligations", () => {
    const response = handleDiagnosisRequest("");
    expect(response.declined).toBe(true);
    expect(response.originalMessage).toBe("");
    expect(isNonEmpty(response.decline)).toBe(true);
    expect(isNonEmpty(response.scope)).toBe(true);
    expect(isNonEmpty(response.recommendation)).toBe(true);
  });

  it("preserves astral-plane / surrogate-pair messages without alteration", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom("😀", "🧵", "🌟", "𐍈", "𠀀", "👍🏽", "🇯🇵"),
          { minLength: 1, maxLength: 50 },
        ),
        (pieces) => {
          const originalMessage = pieces.join("");
          const response = handleDiagnosisRequest(originalMessage);
          // Byte-for-byte (code-unit-for-code-unit) preservation.
          expect(response.originalMessage).toBe(originalMessage);
          expect(response.originalMessage.length).toBe(originalMessage.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});
