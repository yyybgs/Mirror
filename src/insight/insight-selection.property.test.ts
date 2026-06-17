// Feature: life-emotion-companion, Property 11: Dismissed Insights are not re-presented in the same form
//
// Property 11: WHERE the User has dismissed Insights, candidate selection SHALL
// exclude exactly those candidates whose "form" (its `dismissal_fingerprint`,
// i.e. its pattern_key + normalized description) matches that of a dismissed
// Insight, while preserving the original order of the surviving candidates and
// never re-presenting a dismissed form (R5.3). Recording a dismissal sets
// `user_response` to "dismissed" and yields a `dismissal_fingerprint`, without
// mutating its input.
//
// Validates: Requirements 5.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computeDismissalFingerprint,
  recordDismissal,
  selectCandidates,
} from "./insight-selection";
import type { Insight } from "@/types/index";

/**
 * A small pool of "forms" — distinct (pattern_key, description) pairs. Drawing
 * candidates and dismissals from a shared, constrained pool makes fingerprint
 * collisions between candidates and dismissed insights frequent, so the
 * suppression behaviour is genuinely exercised rather than every insight having
 * a unique form.
 */
const FORMS: ReadonlyArray<{ pattern_key: string; description: string }> = [
  { pattern_key: "theme:work", description: "You often feel drained after long meetings" },
  { pattern_key: "theme:sleep", description: "Late nights tend to precede low moods" },
  { pattern_key: "person:alex", description: "Conversations with Alex lift your spirits" },
  { pattern_key: "state:anxious", description: "Deadlines coincide with a tightening unease" },
  { pattern_key: "theme:exercise", description: "Movement seems to steady your day" },
];

/** A response value for an insight; dismissed forms are what get suppressed. */
const responseArb: fc.Arbitrary<Insight["user_response"]> = fc.constantFrom(
  "none",
  "acknowledged",
  "dismissed",
);

/**
 * Build an Insight from a chosen form and a guaranteed-unique id. The id is
 * irrelevant to fingerprinting (which depends only on form), so distinct ids
 * sharing a form collide by fingerprint exactly as intended.
 */
function makeInsight(
  formIndex: number,
  insight_id: string,
  user_response: Insight["user_response"],
): Insight {
  const form = FORMS[formIndex % FORMS.length]!;
  return {
    insight_id,
    user_id: "u1",
    description: form.description,
    supporting_record_ids: [],
    pattern_key: form.pattern_key,
    generated_at: 0,
    user_response,
  };
}

/** Candidate insights: unique ids, forms drawn from the shared pool, response "none". */
const candidatesArb: fc.Arbitrary<Insight[]> = fc
  .array(fc.nat({ max: FORMS.length - 1 }), { minLength: 0, maxLength: 12 })
  .map((indices) => indices.map((fi, i) => makeInsight(fi, `c${i}`, "none")));

/** Dismissed-pool insights: unique ids, forms from the pool, varied responses. */
const dismissedArb: fc.Arbitrary<Insight[]> = fc
  .array(fc.tuple(fc.nat({ max: FORMS.length - 1 }), responseArb), {
    minLength: 0,
    maxLength: 12,
  })
  .map((pairs) => pairs.map(([fi, resp], i) => makeInsight(fi, `d${i}`, resp)));

/** The fingerprint Mirror suppresses by, mirroring the module's own derivation. */
function fingerprintOf(insight: Insight): string {
  return insight.dismissal_fingerprint ?? computeDismissalFingerprint(insight);
}

/** Snapshot of an insight's identity + form fields, for mutation checks. */
function snapshot(insight: Insight): string {
  return JSON.stringify(insight);
}

describe("Property 11: Dismissed Insights are not re-presented in the same form", () => {
  it("excludes exactly the candidates whose form matches a dismissed insight", () => {
    fc.assert(
      fc.property(candidatesArb, dismissedArb, (candidates, dismissed) => {
        // Suppression set = fingerprints of insights actually marked dismissed.
        const suppressed = new Set(
          dismissed
            .filter((d) => d.user_response === "dismissed")
            .map((d) => fingerprintOf(d)),
        );

        const survivors = selectCandidates(candidates, dismissed);
        const survivorSet = new Set(survivors);

        // Every candidate is either kept or dropped exactly per the suppression set.
        for (const candidate of candidates) {
          const isSuppressed = suppressed.has(fingerprintOf(candidate));
          expect(survivorSet.has(candidate)).toBe(!isSuppressed);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("never re-presents a dismissed form", () => {
    fc.assert(
      fc.property(candidatesArb, dismissedArb, (candidates, dismissed) => {
        const suppressed = new Set(
          dismissed
            .filter((d) => d.user_response === "dismissed")
            .map((d) => fingerprintOf(d)),
        );

        const survivors = selectCandidates(candidates, dismissed);
        for (const survivor of survivors) {
          expect(suppressed.has(fingerprintOf(survivor))).toBe(false);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("preserves the original order of surviving candidates", () => {
    fc.assert(
      fc.property(candidatesArb, dismissedArb, (candidates, dismissed) => {
        const survivors = selectCandidates(candidates, dismissed);
        // Survivors must be a subsequence of the original candidate order.
        const survivorSet = new Set(survivors);
        const expected = candidates.filter((c) => survivorSet.has(c));
        expect(survivors).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });

  it("does not mutate its input arrays", () => {
    fc.assert(
      fc.property(candidatesArb, dismissedArb, (candidates, dismissed) => {
        const candidatesBefore = candidates.map(snapshot);
        const dismissedBefore = dismissed.map(snapshot);
        selectCandidates(candidates, dismissed);
        expect(candidates.map(snapshot)).toEqual(candidatesBefore);
        expect(dismissed.map(snapshot)).toEqual(dismissedBefore);
      }),
      { numRuns: 100 },
    );
  });

  it("recordDismissal sets user_response to 'dismissed' and yields a fingerprint, without mutating input", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: FORMS.length - 1 }),
        responseArb,
        fc.option(fc.string(), { nil: undefined }),
        (formIndex, response, fingerprint) => {
          const insight = makeInsight(formIndex, "x1", response);
          const before = snapshot(insight);

          const result = recordDismissal(insight, fingerprint);

          // Records the dismissal and always produces a suppression fingerprint.
          expect(result.user_response).toBe("dismissed");
          expect(typeof result.dismissal_fingerprint).toBe("string");
          // When an explicit fingerprint is supplied, it is used verbatim.
          if (fingerprint !== undefined) {
            expect(result.dismissal_fingerprint).toBe(fingerprint);
          }
          // Input is never mutated.
          expect(snapshot(insight)).toBe(before);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("a recorded dismissal suppresses a candidate sharing its form", () => {
    fc.assert(
      fc.property(fc.nat({ max: FORMS.length - 1 }), (formIndex) => {
        const candidate = makeInsight(formIndex, "cand", "none");
        const toDismiss = makeInsight(formIndex, "dism", "none");
        const dismissed = recordDismissal(toDismiss);

        const survivors = selectCandidates([candidate], [dismissed]);
        // The candidate shares the dismissed form, so it must be suppressed.
        expect(survivors).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
