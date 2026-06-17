// Feature: life-emotion-companion, Property 8: Insight eligibility threshold
//
// Property 8: For any set of memory records, `isEligible` returns `true` if and
// only if some theme, emotional state, or referenced person is shared by at
// least INSIGHT_PATTERN_THRESHOLD (3) DISTINCT records (R4.1). When no pattern
// reaches 3 records, eligibility is false, which suppresses Insight generation
// (R4.6). Additionally, every pattern reported as eligible must be supported by
// at least 3 distinct record_ids that each actually exhibit the pattern.
//
// Validates: Requirements 4.1, 4.6

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  isEligible,
  supportingRecords,
  eligiblePatterns,
  INSIGHT_PATTERN_THRESHOLD,
  type ThemedRecord,
  type PatternKey,
} from "./insight-eligibility";

/**
 * Small, fixed alphabets per dimension. Drawing from constrained pools makes
 * collisions across records frequent, so the >=3-distinct-record threshold is
 * actually exercised rather than every value appearing exactly once.
 */
const themePool = ["loneliness", "work-stress", "gratitude", "conflict"] as const;
const statePool = ["anxious", "hopeful", "sad"] as const;
const personPool = ["mom", "alex", "sam"] as const;

const theme: fc.Arbitrary<string> = fc.constantFrom(...themePool);
const state: fc.Arbitrary<string> = fc.constantFrom(...statePool);
const person: fc.Arbitrary<string> = fc.constantFrom(...personPool);

/**
 * A record's pattern-bearing fields, WITHOUT an id. Themes may contain
 * intra-record duplicates (exercising the "count at most once per record"
 * rule); emotional_state and person_key are each optional.
 */
const recordFields: fc.Arbitrary<Omit<ThemedRecord, "record_id">> = fc.record(
  {
    themes: fc.array(theme, { minLength: 0, maxLength: 4 }),
    emotional_state: fc.option(state, { nil: undefined }),
    person_key: fc.option(person, { nil: undefined }),
  },
  { requiredKeys: ["themes"] },
);

/**
 * A set of records with GUARANTEED-UNIQUE record_ids (assigned by index). Unique
 * ids keep "distinct records" and "distinct record_ids" aligned, so the
 * independent reference can count records directly.
 */
const recordSet: fc.Arbitrary<ThemedRecord[]> = fc
  .array(recordFields, { minLength: 0, maxLength: 18 })
  .map((fieldsList) =>
    fieldsList.map((fields, index) => ({ ...fields, record_id: `r${index}` })),
  );

/**
 * Independent reference implementation of R4.1/R4.6: for every candidate pattern
 * (each distinct theme deduped within a record, the emotional_state, the
 * person_key), count the number of DISTINCT records that exhibit it. Eligible
 * iff any such count reaches the threshold.
 */
function expectedEligible(records: ThemedRecord[]): boolean {
  const counts = new Map<string, number>();
  const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const record of records) {
    for (const t of new Set(record.themes)) {
      bump(`theme\u0000${t}`);
    }
    if (record.emotional_state !== undefined) {
      bump(`state\u0000${record.emotional_state}`);
    }
    if (record.person_key !== undefined) {
      bump(`person\u0000${record.person_key}`);
    }
  }
  for (const count of counts.values()) {
    if (count >= INSIGHT_PATTERN_THRESHOLD) {
      return true;
    }
  }
  return false;
}

/** True iff the record exhibits the pattern (independent of the module). */
function exhibits(record: ThemedRecord, pattern: PatternKey): boolean {
  switch (pattern.kind) {
    case "theme":
      return record.themes.includes(pattern.value);
    case "state":
      return record.emotional_state === pattern.value;
    case "person":
      return record.person_key === pattern.value;
  }
}

describe("Property 8: Insight eligibility threshold", () => {
  it("isEligible matches an independent >=3-distinct-record computation", () => {
    fc.assert(
      fc.property(recordSet, (records) => {
        expect(isEligible(records)).toBe(expectedEligible(records));
      }),
      { numRuns: 100 },
    );
  });

  it("every eligible pattern is backed by >=3 distinct record_ids that all exhibit it", () => {
    fc.assert(
      fc.property(recordSet, (records) => {
        const patterns = eligiblePatterns(records);

        // Eligibility and the existence of an eligible pattern agree.
        expect(patterns.length > 0).toBe(isEligible(records));

        for (const { pattern, supporting } of patterns) {
          // At least the threshold number of supporters.
          expect(supporting.length).toBeGreaterThanOrEqual(
            INSIGHT_PATTERN_THRESHOLD,
          );
          // Supporters are distinct record_ids.
          expect(new Set(supporting).size).toBe(supporting.length);
          // supportingRecords agrees with the reported supporting set.
          expect(supportingRecords(records, pattern)).toEqual(supporting);
          // Every supporting id maps to a record that actually exhibits the pattern.
          for (const id of supporting) {
            const record = records.find((r) => r.record_id === id);
            expect(record).toBeDefined();
            expect(exhibits(record as ThemedRecord, pattern)).toBe(true);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("below-threshold patterns (every pattern shared by <=2 records) yield not eligible", () => {
    fc.assert(
      fc.property(
        // Build records whose every dimension value is shared by at most 2
        // records by pairing each unique value with a small repeat count in 1..2.
        fc.array(
          fc.record({
            theme: theme,
            repeats: fc.integer({ min: 1, max: INSIGHT_PATTERN_THRESHOLD - 1 }),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        (specs) => {
          // Give each spec a private theme namespace so values never collide
          // across specs; within a spec a value repeats at most twice.
          const records: ThemedRecord[] = [];
          let counter = 0;
          specs.forEach((spec, specIndex) => {
            const value = `${spec.theme}#${specIndex}`;
            for (let i = 0; i < spec.repeats; i++) {
              records.push({ record_id: `r${counter++}`, themes: [value] });
            }
          });
          expect(isEligible(records)).toBe(false);
          expect(eligiblePatterns(records)).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("a value shared by exactly 3 distinct records is eligible; exactly 2 is not", () => {
    const three: ThemedRecord[] = [
      { record_id: "a", themes: ["loneliness"] },
      { record_id: "b", themes: ["loneliness"] },
      { record_id: "c", themes: ["loneliness"] },
    ];
    expect(isEligible(three)).toBe(true);
    expect(supportingRecords(three, { kind: "theme", value: "loneliness" })).toEqual([
      "a",
      "b",
      "c",
    ]);

    const two: ThemedRecord[] = [
      { record_id: "a", themes: ["loneliness"] },
      { record_id: "b", themes: ["loneliness"] },
    ];
    expect(isEligible(two)).toBe(false);
  });

  it("emotional state and person dimensions also trigger eligibility at 3 records", () => {
    const byState: ThemedRecord[] = [
      { record_id: "a", themes: [], emotional_state: "anxious" },
      { record_id: "b", themes: [], emotional_state: "anxious" },
      { record_id: "c", themes: [], emotional_state: "anxious" },
    ];
    expect(isEligible(byState)).toBe(true);

    const byPerson: ThemedRecord[] = [
      { record_id: "a", themes: [], person_key: "mom" },
      { record_id: "b", themes: [], person_key: "mom" },
      { record_id: "c", themes: [], person_key: "mom" },
    ];
    expect(isEligible(byPerson)).toBe(true);
  });

  it("intra-record duplicate themes count once: a theme in <3 distinct records is not eligible", () => {
    const records: ThemedRecord[] = [
      { record_id: "a", themes: ["work-stress", "work-stress", "work-stress"] },
      { record_id: "b", themes: ["work-stress", "work-stress"] },
    ];
    expect(isEligible(records)).toBe(false);
  });
});
