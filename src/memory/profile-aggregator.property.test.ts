// Feature: life-emotion-companion, Property 7: Recurring-theme aggregation threshold
//
// Property 7: For any set of accumulated themed records, `recomputeRecurringThemes`
// returns exactly the themes that appear in at least RECURRING_THEME_THRESHOLD (3)
// DISTINCT records, where themes are deduplicated within a single record before
// counting across records (so intra-record duplicates count once). No theme below
// the threshold is included and no theme at or above it is omitted; the comparison
// is order-insensitive.
//
// Validates: Requirements 2.5

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  recomputeRecurringThemes,
  RECURRING_THEME_THRESHOLD,
  type ThemedRecord,
} from "./profile-aggregator";

/**
 * A small, fixed pool of theme tags. Drawing from a constrained alphabet makes
 * collisions across records frequent, so the >=3-distinct-record threshold is
 * actually exercised rather than every theme appearing exactly once.
 */
const theme: fc.Arbitrary<string> = fc.constantFrom(
  "loneliness",
  "work-stress",
  "gratitude",
  "conflict-with-mom",
  "sleep",
  "hope",
  "anxiety",
  "self-doubt",
);

/**
 * A single record's `themes` array, possibly containing intra-record
 * duplicates. We allow an empty array (a record carrying no themes) and lengths
 * long enough that duplicates within one record are common, exercising the
 * "count at most once per record" rule.
 */
const themedRecord: fc.Arbitrary<ThemedRecord> = fc
  .array(theme, { minLength: 0, maxLength: 6 })
  .map((themes) => ({ themes }));

/**
 * Independent reference implementation of R2.5: count the number of DISTINCT
 * records each theme appears in (deduping within a record), then keep themes
 * whose distinct-record count is >= the threshold. Returned as a Set for an
 * order-insensitive comparison.
 */
function expectedRecurringThemes(records: ThemedRecord[]): Set<string> {
  const distinctRecordCount = new Map<string, number>();
  for (const record of records) {
    for (const t of new Set(record.themes)) {
      distinctRecordCount.set(t, (distinctRecordCount.get(t) ?? 0) + 1);
    }
  }
  const recurring = new Set<string>();
  for (const [t, count] of distinctRecordCount) {
    if (count >= RECURRING_THEME_THRESHOLD) {
      recurring.add(t);
    }
  }
  return recurring;
}

describe("Property 7: Recurring-theme aggregation threshold", () => {
  it("returns exactly the themes appearing in >=3 distinct records (order-insensitive)", () => {
    fc.assert(
      fc.property(
        fc.array(themedRecord, { minLength: 0, maxLength: 20 }),
        (records) => {
          const actual = recomputeRecurringThemes(records);
          const expected = expectedRecurringThemes(records);

          // No duplicates in the output.
          expect(new Set(actual).size).toBe(actual.length);
          // Order-insensitive set equality with the independent expectation.
          expect(new Set(actual)).toEqual(expected);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("intra-record duplicates count once: a theme repeated within records but spread over <3 records is not recurring", () => {
    // Theme "sleep" appears many times but only across 2 distinct records.
    const records: ThemedRecord[] = [
      { themes: ["sleep", "sleep", "sleep"] },
      { themes: ["sleep", "sleep"] },
    ];
    expect(recomputeRecurringThemes(records)).not.toContain("sleep");
  });

  it("a theme in exactly 3 distinct records qualifies; in exactly 2 does not", () => {
    const threeRecords: ThemedRecord[] = [
      { themes: ["hope"] },
      { themes: ["hope"] },
      { themes: ["hope"] },
    ];
    expect(recomputeRecurringThemes(threeRecords)).toEqual(["hope"]);

    const twoRecords: ThemedRecord[] = [
      { themes: ["hope"] },
      { themes: ["hope"] },
    ];
    expect(recomputeRecurringThemes(twoRecords)).toEqual([]);
  });

  it("the threshold boundary holds for any theme: count>=3 included iff distinct records >=3", () => {
    fc.assert(
      fc.property(
        // Number of distinct records containing the focus theme (0..6).
        fc.integer({ min: 0, max: 6 }),
        // Number of intra-record duplicates of the focus theme per record (>=1).
        fc.integer({ min: 1, max: 4 }),
        (distinctRecords, dupsPerRecord) => {
          const records: ThemedRecord[] = [];
          for (let i = 0; i < distinctRecords; i++) {
            records.push({ themes: Array(dupsPerRecord).fill("focus") });
          }
          const result = recomputeRecurringThemes(records);
          expect(result.includes("focus")).toBe(
            distinctRecords >= RECURRING_THEME_THRESHOLD,
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
