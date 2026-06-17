// Feature: life-emotion-companion, Property 12: Non-diagnostic guard output contains no clinical conclusions
//
// Property 12: For any input text — including text seeded with named clinical
// condition labels, severity ratings, or prognoses, embedded in arbitrary
// non-diagnostic surrounding content (conversation, insight, vision
// interpretation, persona, reflection, and outcome-projection text alike) —
// the `enforce`d output contains none of those clinical conclusions, i.e.
// `containsClinicalConclusion(enforce(text).text) === false`. Conversely, text
// that carries no clinical conclusion is returned byte-for-byte unchanged
// (`modified === false`), so non-diagnostic content is preserved exactly.
//
// Validates: Requirements 4.4, 10.3, 13.8, 16.10

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONDITION_LABELS,
  DEFAULT_SEVERITY_TERMS,
  containsClinicalConclusion,
  enforce,
} from "./non-diagnostic-guard";

/**
 * Plain, everyday words that Mirror legitimately reflects back to the user.
 * Deliberately free of any clinical condition label or severity qualifier from
 * the default lexicon, so any sequence of them is non-diagnostic content that
 * the guard must preserve untouched. (Note: emotion words like "calm",
 * "grateful", "tired" are NOT clinical and must survive enforcement.)
 */
const safeWord: fc.Arbitrary<string> = fc.constantFrom(
  "today",
  "I",
  "felt",
  "calm",
  "the",
  "walk",
  "garden",
  "coffee",
  "friend",
  "grateful",
  "morning",
  "rain",
  "music",
  "we",
  "talked",
  "quietly",
  "home",
  "gentle",
  "afternoon",
  "tired",
  "hopeful",
  "remembered",
);

/** A run of plain non-diagnostic words joined into a phrase (possibly empty). */
const safePhrase = (maxLength: number): fc.Arbitrary<string> =>
  fc.array(safeWord, { minLength: 0, maxLength }).map((w) => w.join(" "));

/**
 * Randomly re-cases a clinical term so the test exercises the guard's
 * case-insensitive matching (e.g. "Depression", "PTSD", "BiPoLaR DiSoRdEr").
 */
const recased = (s: fc.Arbitrary<string>): fc.Arbitrary<string> =>
  fc.tuple(s, fc.constantFrom<"lower" | "upper" | "title" | "as-is">(
    "lower",
    "upper",
    "title",
    "as-is",
  )).map(([term, mode]) => {
    switch (mode) {
      case "lower":
        return term.toLowerCase();
      case "upper":
        return term.toUpperCase();
      case "title":
        return term.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
      default:
        return term;
    }
  });

/** A named clinical condition label drawn from the default lexicon. */
const conditionLabel: fc.Arbitrary<string> = recased(
  fc.constantFrom(...DEFAULT_CONDITION_LABELS),
);

/** A clinical severity qualifier term drawn from the default lexicon. */
const severityTerm: fc.Arbitrary<string> = recased(
  fc.constantFrom(...DEFAULT_SEVERITY_TERMS),
);

/** A numeric severity rating in one of the phrasings the guard recognizes. */
const severityRating: fc.Arbitrary<string> = fc
  .tuple(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 10 }))
  .chain(([n, outOf]) =>
    fc.constantFrom(
      `severity ${n}/10`,
      `severity score of ${n}`,
      `severity rating: ${n}`,
      `rated ${n} out of ${outOf}`,
      `scored ${n}/10`,
    ),
  );

/** A clinical prognosis clause forecasting a diagnosis or clinical course. */
const prognosis: fc.Arbitrary<string> = fc.oneof(
  conditionLabel.map((c) => `you will likely develop ${c}`),
  conditionLabel.map((c) => `you'll probably suffer from ${c}`),
  conditionLabel.map((c) => `you are going to be diagnosed with ${c}`),
  fc
    .constantFrom("psychosis", "depression", "mania", "anxiety disorder")
    .map((c) => `this will progress to ${c}`),
);

/** Any single clinical conclusion the guard is responsible for removing. */
const clinicalFragment: fc.Arbitrary<string> = fc.oneof(
  conditionLabel,
  severityTerm,
  severityRating,
  prognosis,
);

/**
 * Generated text that interleaves arbitrary non-diagnostic words with one or
 * more clinical conclusions, each padded with surrounding safe words so the
 * clinical content is genuinely embedded in ordinary prose rather than sitting
 * in isolation.
 */
const textWithClinicalContent: fc.Arbitrary<string> = fc
  .tuple(
    fc.array(
      fc.tuple(safePhrase(3), clinicalFragment),
      { minLength: 1, maxLength: 4 },
    ),
    safePhrase(4),
  )
  .map(([segments, tail]) =>
    segments
      .map(([pre, clinical]) => `${pre} ${clinical}`.trim())
      .concat(tail)
      .join(" ")
      .trim(),
  );

describe("Property 12: Non-diagnostic guard output contains no clinical conclusions", () => {
  it("strips every clinical conclusion: enforce output is free of clinical content", () => {
    fc.assert(
      fc.property(textWithClinicalContent, fc.context(), (text, ctx) => {
        const result = enforce(text);
        ctx.log(`in=${JSON.stringify(text)} out=${JSON.stringify(result.text)}`);

        // The oracle: the sanitized output carries no clinical conclusion.
        expect(containsClinicalConclusion(result.text)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it("preserves non-diagnostic content unchanged (modified === false)", () => {
    fc.assert(
      fc.property(safePhrase(12), (text) => {
        // Guard against any accidental clinical match in the safe vocabulary;
        // the property is about genuinely non-diagnostic input.
        fc.pre(!containsClinicalConclusion(text));

        const result = enforce(text);
        expect(result.modified).toBe(false);
        expect(result.stripped).toHaveLength(0);
        // Returned byte-for-byte unchanged.
        expect(result.text).toBe(text);
      }),
      { numRuns: 100 },
    );
  });

  it("output is stable under re-enforcement (idempotent on sanitized text)", () => {
    fc.assert(
      fc.property(textWithClinicalContent, (text) => {
        const once = enforce(text).text;
        const twice = enforce(once);
        // Re-running on already-clean output finds nothing more to strip.
        expect(containsClinicalConclusion(once)).toBe(false);
        expect(twice.modified).toBe(false);
        expect(twice.text).toBe(once);
      }),
      { numRuns: 100 },
    );
  });

  // --- Concrete examples (documenting representative behavior) ---

  it("removes a named condition label while keeping surrounding prose", () => {
    const result = enforce("Today I felt low; this looks like depression to me.");
    expect(result.modified).toBe(true);
    expect(containsClinicalConclusion(result.text)).toBe(false);
    expect(result.text.toLowerCase()).toContain("today i felt low");
  });

  it("removes a numeric severity rating", () => {
    const result = enforce("Your distress is at severity 8/10 right now.");
    expect(result.modified).toBe(true);
    expect(containsClinicalConclusion(result.text)).toBe(false);
  });

  it("removes a prognosis clause", () => {
    const result = enforce("If this continues you will likely develop depression.");
    expect(result.modified).toBe(true);
    expect(containsClinicalConclusion(result.text)).toBe(false);
  });

  it("leaves ordinary emotional reflection untouched", () => {
    const text = "I felt grateful this morning after a quiet walk in the garden.";
    const result = enforce(text);
    expect(result.modified).toBe(false);
    expect(result.text).toBe(text);
  });
});
