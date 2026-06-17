// Feature: life-emotion-companion, Property 9: Generated Insights are grounded in their supporting records
//
// Property 9: For any set of themed memory records, when `generate` produces an
// Insight (it runs only when the memory is eligible, R4.6), that Insight is
// GROUNDED in the records that justify it: its `supporting_record_ids` contain
// at least INSIGHT_PATTERN_THRESHOLD (3) distinct ids, every one of which is the
// id of an input record that actually exhibits the Insight's `pattern_key`
// (R4.2). The Insight's `generated_at` is the injected generation time and its
// `insight_id` is the injected id (R4.5). When no theme, emotional state, or
// referenced person is shared by at least 3 distinct records, `generate` returns
// `null` (no Insight is produced).
//
// Validates: Requirements 4.2, 4.5

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { generate, patternKeyToString } from "./insight-generator";
import {
  INSIGHT_PATTERN_THRESHOLD,
  type ThemedRecord,
  type PatternKey,
} from "@/memory/insight-eligibility";

/**
 * Small, fixed alphabets per dimension. Drawing from constrained pools makes
 * collisions across records frequent, so the >=3-distinct-record threshold is
 * genuinely crossed in many runs (eligible) and missed in others (null) — both
 * branches of generation are exercised rather than every value being unique.
 */
const themePool = ["loneliness", "work-stress", "gratitude", "conflict"] as const;
const statePool = ["anxious", "hopeful", "sad"] as const;
const personPool = ["mom", "alex", "sam"] as const;

const theme: fc.Arbitrary<string> = fc.constantFrom(...themePool);
const state: fc.Arbitrary<string> = fc.constantFrom(...statePool);
const person: fc.Arbitrary<string> = fc.constantFrom(...personPool);

/** A record's pattern-bearing fields, WITHOUT an id (id assigned per-set below). */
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
 * independent reference can count records directly and supporting-id checks are
 * unambiguous.
 */
const recordSet: fc.Arbitrary<ThemedRecord[]> = fc
  .array(recordFields, { minLength: 0, maxLength: 18 })
  .map((fieldsList) =>
    fieldsList.map((fields, index) => ({ ...fields, record_id: `r${index}` })),
  );

/**
 * Independent reference: true iff some theme / emotional state / referenced
 * person is shared by at least the threshold number of DISTINCT records (R4.1).
 * Mirrors eligibility without calling the module under test.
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

/**
 * Independently parse a stored `pattern_key` ("kind:value") back into a
 * PatternKey. The pools contain no colons, so splitting on the first ":" is
 * unambiguous. Confirms the key is one of the three known kinds.
 */
function parsePatternKey(patternKey: string): PatternKey {
  const sep = patternKey.indexOf(":");
  const kind = patternKey.slice(0, sep);
  const value = patternKey.slice(sep + 1);
  expect(["theme", "state", "person"]).toContain(kind);
  return { kind, value } as PatternKey;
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

describe("Property 9: Generated Insights are grounded in their supporting records", () => {
  it("a produced Insight cites >=3 distinct ids that all exhibit its pattern, with the injected timestamp", () => {
    fc.assert(
      fc.property(recordSet, fc.integer(), fc.string(), (records, nowValue, id) => {
        const insight = generate(records, {
          userId: "u1",
          now: () => nowValue,
          newId: () => id,
        });

        // Generation runs iff the memory is eligible (some pattern crosses 3).
        expect(insight !== null).toBe(expectedEligible(records));

        if (insight === null) {
          return;
        }

        // R4.5: id and generation time come from the injected seams.
        expect(insight.insight_id).toBe(id);
        expect(insight.generated_at).toBe(nowValue);

        // R4.2: the cited pattern is a known kind; the citation is grounded.
        const pattern = parsePatternKey(insight.pattern_key);
        const supporting = insight.supporting_record_ids;

        // At least the threshold number of supporters, and they are distinct.
        expect(supporting.length).toBeGreaterThanOrEqual(INSIGHT_PATTERN_THRESHOLD);
        expect(new Set(supporting).size).toBe(supporting.length);

        // Every supporting id is an input record that actually exhibits the pattern.
        const byId = new Map(records.map((r) => [r.record_id, r]));
        for (const sid of supporting) {
          const record = byId.get(sid);
          expect(record).toBeDefined();
          expect(exhibits(record as ThemedRecord, pattern)).toBe(true);
        }

        // The supporting set is exactly the input records exhibiting the pattern,
        // in input order — nothing fabricated, nothing relevant omitted (R4.2).
        const expectedSupporting = records
          .filter((r) => exhibits(r, pattern))
          .map((r) => r.record_id);
        expect(supporting).toEqual(expectedSupporting);
        expect(expectedSupporting.length).toBeGreaterThanOrEqual(
          INSIGHT_PATTERN_THRESHOLD,
        );
      }),
      { numRuns: 100 },
    );
  });

  it("returns null when no theme/state/person is shared by >=3 distinct records", () => {
    fc.assert(
      fc.property(
        // Build records whose every dimension value is shared by at most 2
        // distinct records, so NO pattern can cross the threshold.
        fc.array(
          fc.record({
            theme: theme,
            state: state,
            person: person,
            repeats: fc.integer({ min: 1, max: INSIGHT_PATTERN_THRESHOLD - 1 }),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        fc.integer(),
        fc.string(),
        (specs, nowValue, id) => {
          // Give each spec a private namespace per dimension so values never
          // collide across specs; within a spec each value repeats at most twice.
          const records: ThemedRecord[] = [];
          let counter = 0;
          specs.forEach((spec, specIndex) => {
            const t = `${spec.theme}#${specIndex}`;
            const s = `${spec.state}#${specIndex}`;
            const p = `${spec.person}#${specIndex}`;
            for (let i = 0; i < spec.repeats; i++) {
              records.push({
                record_id: `r${counter++}`,
                themes: [t],
                emotional_state: s,
                person_key: p,
              });
            }
          });

          // Precondition sanity: this construction is genuinely below threshold.
          expect(expectedEligible(records)).toBe(false);

          const insight = generate(records, {
            userId: "u1",
            now: () => nowValue,
            newId: () => id,
          });
          expect(insight).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it("a value shared by exactly 3 distinct records yields a grounded Insight citing those 3", () => {
    const records: ThemedRecord[] = [
      { record_id: "a", themes: ["loneliness"] },
      { record_id: "b", themes: ["loneliness"] },
      { record_id: "c", themes: ["loneliness"] },
    ];
    const insight = generate(records, {
      userId: "u1",
      now: () => 12345,
      newId: () => "insight-1",
    });

    expect(insight).not.toBeNull();
    const present = insight as NonNullable<typeof insight>;
    expect(present.insight_id).toBe("insight-1");
    expect(present.generated_at).toBe(12345);
    expect(present.pattern_key).toBe(
      patternKeyToString({ kind: "theme", value: "loneliness" }),
    );
    expect(present.supporting_record_ids).toEqual(["a", "b", "c"]);
  });

  it("a value shared by only 2 distinct records produces no Insight", () => {
    const records: ThemedRecord[] = [
      { record_id: "a", themes: ["loneliness"] },
      { record_id: "b", themes: ["loneliness"] },
    ];
    const insight = generate(records, {
      userId: "u1",
      now: () => 1,
      newId: () => "x",
    });
    expect(insight).toBeNull();
  });
});
