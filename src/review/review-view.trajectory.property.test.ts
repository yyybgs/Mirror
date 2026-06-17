// Feature: life-emotion-companion, Property 17: Emotion trajectory is ordered by time
//
// Property 17: For any set of Emotional_Event records, `ReviewView.trajectory`
// returns points that are a permutation of those events sorted in non-decreasing
// order of recorded time (with a deterministic tiebreak on `event_id` for events
// sharing a timestamp), and returns the empty-state flag if and only if there
// are no events. The input array is never mutated.
//
// Validates: Requirements 7.1, 7.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { EmotionalEvent } from "@/types/index";
import { trajectory } from "./review-view";

/**
 * Build an EmotionalEvent from the parts the trajectory ordering depends on
 * (`recorded_at` for the primary sort, `event_id` for the tiebreak). The other
 * fields are filled with valid, fixed-shape values so the generated record is a
 * structurally complete EmotionalEvent without widening the input space the
 * property actually exercises.
 */
function makeEvent(event_id: string, recorded_at: number): EmotionalEvent {
  return {
    event_id,
    entry_id: `entry-${event_id}`,
    user_id: "user-1",
    emotion: { label: "neutral", valence: 0, themes: [] },
    provenance: "text",
    recorded_at,
  };
}

/**
 * A pool of timestamps drawn from a small, constrained set so collisions are
 * frequent — this is what exercises the `event_id` tiebreak on equal
 * `recorded_at` values rather than every event landing at a unique time.
 */
const recordedAt: fc.Arbitrary<number> = fc.integer({ min: 0, max: 5 });

/**
 * Arrays of EmotionalEvents with UNIQUE event_ids (the PK invariant) and varied,
 * frequently-equal timestamps. Unique ids are guaranteed by mapping a set of
 * distinct id strings onto independently-generated timestamps, so ties on
 * `recorded_at` always have a total, deterministic order via `event_id`.
 */
const events: fc.Arbitrary<EmotionalEvent[]> = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 8 }), { minLength: 0, maxLength: 20 })
  .chain((ids) =>
    fc
      .tuple(...ids.map(() => recordedAt))
      .map((times) => ids.map((id, i) => makeEvent(id, times[i] as number))),
  );

/** A stable (id, recorded_at) key used for multiset comparison of events. */
function key(e: EmotionalEvent): string {
  return `${e.event_id}@${e.recorded_at}`;
}

function sortedKeys(es: readonly EmotionalEvent[]): string[] {
  return es.map(key).sort();
}

describe("Property 17: Emotion trajectory is ordered by time", () => {
  it("orders points non-decreasing by recorded_at, tiebreaking on event_id, over the same multiset, without mutating input, and empty iff length 0", () => {
    fc.assert(
      fc.property(events, (input) => {
        const snapshotBefore = input.map((e) => ({ ...e }));

        const result = trajectory(input);

        // Sorted non-decreasing by recorded_at, with event_id as the tiebreak
        // on equal timestamps.
        for (let i = 1; i < result.points.length; i++) {
          const prev = result.points[i - 1] as EmotionalEvent;
          const curr = result.points[i] as EmotionalEvent;
          const ordered =
            prev.recorded_at < curr.recorded_at ||
            (prev.recorded_at === curr.recorded_at && prev.event_id <= curr.event_id);
          expect(ordered).toBe(true);
        }

        // Points are exactly a permutation (same multiset) of the input events.
        expect(result.points).toHaveLength(input.length);
        expect(sortedKeys(result.points)).toEqual(sortedKeys(input));

        // Empty flag is true iff there were no input events.
        expect(result.empty).toBe(input.length === 0);

        // The input array is never mutated (neither order nor element contents).
        expect(input).toEqual(snapshotBefore);
      }),
      { numRuns: 100 },
    );
  });

  it("empty input yields empty===true and no points", () => {
    const result = trajectory([]);
    expect(result.empty).toBe(true);
    expect(result.points).toEqual([]);
  });

  it("non-empty input yields empty===false", () => {
    const result = trajectory([makeEvent("a", 1)]);
    expect(result.empty).toBe(false);
    expect(result.points).toHaveLength(1);
  });

  it("events sharing a timestamp are ordered by event_id", () => {
    const result = trajectory([
      makeEvent("c", 10),
      makeEvent("a", 10),
      makeEvent("b", 10),
    ]);
    expect(result.points.map((p) => p.event_id)).toEqual(["a", "b", "c"]);
  });
});
