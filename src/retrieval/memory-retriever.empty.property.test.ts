// Feature: life-emotion-companion, Property 61: No relevant record yields an empty Retrieval_Set
//
// Property 61: WHERE the Memory_Retriever produces a Retrieval_Set for a User input,
// IF no record is relevant to the input by the Relevance_Criterion — i.e. every
// record's semantic similarity falls at or below the relevance threshold — THEN the
// Retrieval_Set SHALL be empty, regardless of the records' recency/timestamps, the
// value of `now`, or the Retrieval_Limit K (R17.8). Recency on its own never makes a
// record relevant: a record the User recorded moments ago that does not semantically
// match the input is excluded. A sanity case confirms the empty result is specifically
// caused by no-relevance: when some records do have positive similarity, the set is
// non-empty.
//
// Validates: Requirements 17.8

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createMemoryRetriever, type MemoryRecord } from "./memory-retriever";
import type { SemanticSimilarityFn } from "./relevance-criterion";
import type { RetrievalConfig } from "@/types/index";

const TARGET_USER = "u-target";

/**
 * A list of records all owned by the target user (so ownership never gates them out)
 * with widely varying timestamps — including future-dated relative to `now` — so the
 * property genuinely exercises that recency cannot, on its own, make a record relevant.
 */
const recordsArb: fc.Arbitrary<MemoryRecord[]> = fc
  .array(
    fc.record({
      content: fc.string({ minLength: 0, maxLength: 16 }),
      timestamp: fc.integer({ min: 0, max: 60_000_000 }),
    }),
    { minLength: 0, maxLength: 15 },
  )
  .map((rows) =>
    rows.map((row, i) => ({
      id: `r${i}`,
      user_id: TARGET_USER,
      content: row.content,
      timestamp: row.timestamp,
    })),
  );

/** Retrieval_Limit K spanning 0 and values above the record-count range. */
const limitArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 30 });

/** `now` spanning before/after record timestamps, so recency varies and can be high. */
const nowArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 60_000_000 });

const inputArb: fc.Arbitrary<string> = fc.string();

describe("Property 61: No relevant record yields an empty Retrieval_Set", () => {
  it("returns an empty Retrieval_Set when similarity is 0 for every record, for any recency/now/K", () => {
    fc.assert(
      fc.property(recordsArb, inputArb, nowArb, limitArb, (records, input, now, k) => {
        // Nothing is relevant: every record scores 0 (at the default threshold of 0).
        const similarity: SemanticSimilarityFn<MemoryRecord> = () => 0;
        const retriever = createMemoryRetriever({ similarity });
        const config: RetrievalConfig = { retrieval_limit: k };

        const result = retriever.retrieve(input, records, TARGET_USER, now, config);

        // Empty regardless of timestamps, now, or K (R17.8).
        expect(result).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  it("returns an empty Retrieval_Set when every record's similarity is at or below the threshold", () => {
    fc.assert(
      fc.property(
        recordsArb,
        inputArb,
        nowArb,
        limitArb,
        // A positive threshold, with all records scoring at or below it (never strictly above).
        fc.float({ min: Math.fround(0.1), max: Math.fround(0.9), noNaN: true }),
        (records, input, now, k, threshold) => {
          // Each record scores exactly the threshold — relevant requires STRICTLY above.
          const similarity: SemanticSimilarityFn<MemoryRecord> = () => threshold;
          const retriever = createMemoryRetriever({ similarity, relevanceThreshold: threshold });
          const config: RetrievalConfig = { retrieval_limit: k };

          const result = retriever.retrieve(input, records, TARGET_USER, now, config);

          expect(result).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("sanity: when some records have similarity strictly above the threshold, the set is non-empty", () => {
    fc.assert(
      fc.property(
        // At least one record so there is something that can be relevant.
        recordsArb.filter((rs) => rs.length >= 1),
        inputArb,
        nowArb,
        // K >= 1 so the limit does not force emptiness in this sanity case.
        fc.integer({ min: 1, max: 30 }),
        (records, input, now, k) => {
          // The first record is relevant (similarity 1 > threshold 0); others are not.
          const relevantId = records[0]!.id;
          const similarity: SemanticSimilarityFn<MemoryRecord> = (_input, record) =>
            record.id === relevantId ? 1 : 0;
          const retriever = createMemoryRetriever({ similarity });
          const config: RetrievalConfig = { retrieval_limit: k };

          const result = retriever.retrieve(input, records, TARGET_USER, now, config);

          // The empty result in the other cases is specifically due to no-relevance:
          // here a relevant record exists, so the set is non-empty and contains it.
          expect(result.length).toBeGreaterThan(0);
          expect(result.map((r) => r.id)).toContain(relevantId);
        },
      ),
      { numRuns: 100 },
    );
  });
});
