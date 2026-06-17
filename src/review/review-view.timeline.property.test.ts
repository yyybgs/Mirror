// Feature: life-emotion-companion, Property 18: Insights timeline is ordered by time
//
// Property 18: For any set of Insight records, `insightsTimeline` returns the
// insights ordered ascending by `generated_at` (oldest first), with a total,
// deterministic tiebreak on `insight_id` so insights sharing a generation time
// still order reproducibly (R7.2). The projection preserves exactly the input
// records (same multiset, nothing added/dropped/fabricated) and never mutates
// its input array.
//
// Validates: Requirements 7.2

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { insightsTimeline } from "./review-view";
import type { Insight } from "@/types/index";

/**
 * A small pool of generation timestamps. Drawing from a constrained pool makes
 * timestamp collisions frequent, so the `insight_id` tiebreak is genuinely
 * exercised rather than every insight having a unique time.
 */
const generatedAt: fc.Arbitrary<number> = fc.constantFrom(0, 1, 5, 5, 100, 100, 250);

/**
 * Build an Insight from a generation time and a guaranteed-unique id. Only the
 * ordering-relevant fields (`generated_at`, `insight_id`) need to vary; the
 * remaining fields are filled with deterministic, valid placeholder content.
 */
function makeInsight(generated_at: number, insight_id: string): Insight {
  return {
    insight_id,
    user_id: "u1",
    description: `insight ${insight_id}`,
    supporting_record_ids: [],
    pattern_key: "theme\u0000placeholder",
    generated_at,
    user_response: "none",
  };
}

/**
 * An array of Insights with GUARANTEED-UNIQUE `insight_id`s (assigned by index)
 * and timestamps drawn from the shared pool so ties are common. Unique ids keep
 * the tiebreak total and let us compare against an independent reference sort.
 */
const insightArray: fc.Arbitrary<Insight[]> = fc
  .array(generatedAt, { minLength: 0, maxLength: 20 })
  .map((times) => times.map((t, index) => makeInsight(t, `i${index}`)));

/** Total ascending comparison: by generated_at, then by insight_id. */
function expectedOrder(a: Insight, b: Insight): number {
  if (a.generated_at !== b.generated_at) {
    return a.generated_at < b.generated_at ? -1 : 1;
  }
  if (a.insight_id !== b.insight_id) {
    return a.insight_id < b.insight_id ? -1 : 1;
  }
  return 0;
}

/** Stable key for multiset comparison (insight_id is unique per generated array). */
function multiset(insights: readonly Insight[]): string[] {
  return insights.map((i) => i.insight_id).sort();
}

describe("Property 18: Insights timeline is ordered by time", () => {
  it("orders insights non-decreasing by generated_at with insight_id tiebreak", () => {
    fc.assert(
      fc.property(insightArray, (insights) => {
        const timeline = insightsTimeline(insights);
        for (let k = 1; k < timeline.length; k++) {
          const prev = timeline[k - 1] as Insight;
          const curr = timeline[k] as Insight;
          // Non-decreasing by generated_at.
          expect(prev.generated_at).toBeLessThanOrEqual(curr.generated_at);
          // On ties, insight_id strictly increases (total, deterministic order).
          if (prev.generated_at === curr.generated_at) {
            expect(prev.insight_id < curr.insight_id).toBe(true);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("matches an independent reference sort exactly", () => {
    fc.assert(
      fc.property(insightArray, (insights) => {
        const timeline = insightsTimeline(insights);
        const reference = [...insights].sort(expectedOrder);
        expect(timeline).toEqual(reference);
      }),
      { numRuns: 100 },
    );
  });

  it("preserves the multiset of insights (nothing added, dropped, or fabricated)", () => {
    fc.assert(
      fc.property(insightArray, (insights) => {
        const timeline = insightsTimeline(insights);
        expect(timeline.length).toBe(insights.length);
        expect(multiset(timeline)).toEqual(multiset(insights));
        // Every returned object is one of the inputs (referential identity).
        const inputSet = new Set<Insight>(insights);
        for (const item of timeline) {
          expect(inputSet.has(item)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("does not mutate the input array (order and contents unchanged)", () => {
    fc.assert(
      fc.property(insightArray, (insights) => {
        const snapshotOrder = insights.map((i) => i.insight_id);
        const snapshotTimes = insights.map((i) => i.generated_at);
        insightsTimeline(insights);
        expect(insights.map((i) => i.insight_id)).toEqual(snapshotOrder);
        expect(insights.map((i) => i.generated_at)).toEqual(snapshotTimes);
      }),
      { numRuns: 100 },
    );
  });
});
