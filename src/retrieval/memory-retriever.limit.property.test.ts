// Feature: life-emotion-companion, Property 58: Retrieval_Set is bounded by the Retrieval_Limit K
//
// Property 58: WHERE the Memory_Retriever produces a Retrieval_Set for a User
// input, the number of records returned SHALL never exceed the configured
// Retrieval_Limit K — regardless of how many of the User's records are relevant
// (R17.3). The bound holds across K = 0 (always empty), K smaller than the
// relevant-record count (truncation), and K larger than the count (all relevant
// records, still <= K).
//
// Validates: Requirements 17.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createMemoryRetriever, type MemoryRecord } from "./memory-retriever";
import type { SemanticSimilarityFn } from "./relevance-criterion";
import type { RetrievalConfig } from "@/types/index";

const TARGET_USER = "u-target";

/**
 * A deterministic, content-derived similarity scorer. Every record gets a
 * strictly positive score, so the relevance gate (similarity > 0) admits all
 * records and the Retrieval_Limit K — not relevance — is the binding constraint
 * exercised by this property. Deterministic so retrieval is reproducible (R17.7).
 */
const similarity: SemanticSimilarityFn<MemoryRecord> = (_input, record) => {
  // Map content length into (0, 1]; always > 0 so the record is relevant.
  const len = record.content.length;
  return 0.1 + (len % 9) / 10; // in [0.1, 0.9]
};

/** A list of records all owned by the target user, so ownership never reduces the count. */
const recordsArb: fc.Arbitrary<MemoryRecord[]> = fc
  .array(
    fc.record({
      content: fc.string({ minLength: 1, maxLength: 12 }),
      timestamp: fc.integer({ min: 0, max: 10_000_000 }),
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

/**
 * Retrieval_Limit K spanning 0 and values both below and above the record-count
 * range (0..15), so truncation and the no-truncation cases are both covered.
 */
const limitArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 30 });

describe("Property 58: Retrieval_Set is bounded by the Retrieval_Limit K", () => {
  it("returns at most K records for any record list and any K", () => {
    fc.assert(
      fc.property(
        recordsArb,
        limitArb,
        fc.string(),
        fc.integer({ min: 0, max: 10_000_000 }),
        (records, k, input, now) => {
          const retriever = createMemoryRetriever({ similarity });
          const config: RetrievalConfig = { retrieval_limit: k };

          const result = retriever.retrieve(input, records, TARGET_USER, now, config);

          // The Retrieval_Set never exceeds the Retrieval_Limit K (R17.3).
          expect(result.length).toBeLessThanOrEqual(k);
          // It also cannot exceed the number of available records.
          expect(result.length).toBeLessThanOrEqual(records.length);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("K = 0 always yields an empty Retrieval_Set", () => {
    fc.assert(
      fc.property(recordsArb, fc.string(), (records, input) => {
        const retriever = createMemoryRetriever({ similarity });
        const result = retriever.retrieve(input, records, TARGET_USER, 0, {
          retrieval_limit: 0,
        });
        expect(result).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
