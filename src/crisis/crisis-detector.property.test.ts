// Feature: life-emotion-companion, Property 23: Crisis signals are classified as crisis
//
// Property 23: For any text that CONTAINS a configured Crisis_Signal — even when
// the occurrence varies in letter casing and interior whitespace, and is
// embedded in arbitrary surrounding text — `classify` reports `crisis: true`
// and lists that signal in `matched`. Conversely, text built from a vocabulary
// disjoint from the (mocked) lexicon is classified as `crisis: false` with an
// empty `matched`.
//
// Validates: Requirements 9.1

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classify, DEFAULT_CRISIS_LEXICON } from "./crisis-detector";

/**
 * Re-cases each character of `s` according to the boolean flags in `caseBits`
 * (true => upper, false => lower), cycling through the flags. This exercises the
 * detector's case-insensitivity without depending on any single casing.
 */
function recase(s: string, caseBits: readonly boolean[]): string {
  if (caseBits.length === 0) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    out += caseBits[i % caseBits.length] ? ch.toUpperCase() : ch.toLowerCase();
  }
  return out;
}

/** Whitespace runs the detector must collapse during normalization. */
const whitespaceRun: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r", "\f", "  "), {
    minLength: 1,
    maxLength: 4,
  })
  .map((parts) => parts.join(""));

/**
 * Produce a "noisy" occurrence of `signal`: split it on spaces and rejoin the
 * tokens with arbitrary whitespace runs (varying interior whitespace), then
 * re-case every character. Because matching is case-insensitive and
 * whitespace-normalized, the noisy form must still match the original signal.
 */
function noisyOccurrence(signal: string): fc.Arbitrary<string> {
  const tokens = signal.split(" ");
  const gaps = Math.max(tokens.length - 1, 0);
  return fc
    .tuple(
      fc.array(whitespaceRun, { minLength: gaps, maxLength: gaps }),
      fc.array(fc.boolean(), { minLength: 0, maxLength: 8 }),
    )
    .map(([seps, caseBits]) => {
      let joined = tokens[0] ?? "";
      for (let i = 1; i < tokens.length; i++) {
        joined += seps[i - 1] + tokens[i];
      }
      return recase(joined, caseBits);
    });
}

/**
 * A scenario embedding a noisy occurrence of a signal drawn from `lexicon`
 * inside arbitrary surrounding text. `chain` is required so the noisy
 * occurrence is generated from the very signal it is built from.
 */
function embeddedSignalScenario(
  lexicon: readonly string[],
): fc.Arbitrary<{ signal: string; text: string; occurrence: string }> {
  return fc.constantFrom(...lexicon).chain((signal) =>
    fc
      .record({
        occurrence: noisyOccurrence(signal),
        prefix: fc.string(),
        suffix: fc.string(),
      })
      .map(({ occurrence, prefix, suffix }) => ({
        signal,
        occurrence,
        text: prefix + occurrence + suffix,
      })),
  );
}

describe("Property 23: Crisis signals are classified as crisis", () => {
  it("flags text containing a configured signal (case/whitespace-varied, embedded) [default lexicon]", () => {
    fc.assert(
      fc.property(
        embeddedSignalScenario(DEFAULT_CRISIS_LEXICON),
        fc.boolean(),
        fc.context(),
        ({ signal, text, occurrence }, useDefault, ctx) => {
          // Exercise both the default-arg path and an explicitly injected lexicon.
          const result = useDefault
            ? classify(text)
            : classify(text, DEFAULT_CRISIS_LEXICON);
          ctx.log(
            `signal=${JSON.stringify(signal)} occ=${JSON.stringify(occurrence)}`,
          );
          expect(result.crisis).toBe(true);
          expect(result.matched).toContain(signal);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("flags text containing an injected (mocked) signal", () => {
    // A mockable lexicon of distinctive multi-word phrases.
    const lexicon = ["alpha bravo", "charlie delta echo", "foxtrot"] as const;
    fc.assert(
      fc.property(
        embeddedSignalScenario(lexicon),
        ({ signal, text }) => {
          const result = classify(text, lexicon);
          expect(result.crisis).toBe(true);
          expect(result.matched).toContain(signal);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("does not flag text drawn from a vocabulary disjoint from the lexicon", () => {
    // Mocked lexicon: distinctive phrases whose tokens never appear in the pool.
    const lexicon = ["alpha bravo", "charlie delta", "foxtrot golf"] as const;
    // Disjoint vocabulary: none of these words contains a lexicon token as a
    // substring, so no signal can ever appear (even after whitespace collapse).
    const safeWord = fc.constantFrom(
      "sunshine",
      "garden",
      "river",
      "mountain",
      "coffee",
      "music",
      "puppy",
      "window",
      "lantern",
      "harbor",
    );
    fc.assert(
      fc.property(
        fc.array(safeWord, { minLength: 0, maxLength: 30 }),
        fc.array(whitespaceRun, { minLength: 0, maxLength: 30 }),
        (words, seps) => {
          // Interleave words with arbitrary whitespace runs.
          let text = "";
          for (let i = 0; i < words.length; i++) {
            text += words[i];
            text += seps[i % Math.max(seps.length, 1)] ?? " ";
          }
          const result = classify(text, lexicon);
          expect(result.crisis).toBe(false);
          expect(result.matched).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("classifies a clear suicidal-intent example as crisis (example)", () => {
    const result = classify("Honestly I just WANT  TO\n\nDIE lately.");
    expect(result.crisis).toBe(true);
    expect(result.matched).toContain("want to die");
  });

  it("does not flag benign text with the default lexicon (example)", () => {
    const result = classify("I went for a walk in the garden and felt calm.");
    expect(result.crisis).toBe(false);
    expect(result.matched).toEqual([]);
  });
});
