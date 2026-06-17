// Feature: life-emotion-companion, Property 62: Retrieval draws only from the user's own persisted records
//
// Property 62: WHERE the Memory_Retriever produces a Retrieval_Set for a User,
// every record it returns belongs to that User and no record persisted for any
// other User is ever included — even when a foreign record would otherwise rank
// highly by the Relevance_Criterion. Ownership is enforced before ranking and
// bounding, so account isolation holds regardless of relevance or recency (R17.5).
//
// To isolate ownership (and only ownership) as the exclusion mechanism, the
// injected similarity scorer returns a strictly-positive score for EVERY record —
// so the relevance gate (similarity > 0) admits all of them — and K is generous
// enough to admit far more records than exist. The only thing that can keep a
// record out of the Retrieval_Set is therefore its `user_id`.
//
// Validates: Requirements 17.5

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createMemoryRetriever, type MemoryRecord } from "./memory-retriever";
import type { SemanticSimilarityFn } from "./relevance-criterion";
import type { RetrievalConfig } from "@/types/index";

const TARGET_USER = "u-target";

/**
 * A small pool of user ids: the target User plus several other Users. Drawing
 * `user_id` from this constrained pool makes records owned by foreign Users
 * frequent (often a majority), so the ownership filter is genuinely exercised
 * rather than coincidentally satisfied.
 */
const USER_POOL: readonly string[] = [
  TARGET_USER,
  "u-other-1",
  "u-other-2",
  "u-other-3",
];

/**
 * A deterministic similarity scorer that returns a strictly-positive score for
 * EVERY record, regardless of owner. This guarantees the relevance gate
 * (similarity > 0) admits every record, so only the ownership filter — not
 * relevance — can exclude one. Foreign records get the HIGHEST possible scores,
 * so if ownership were ever bypassed they would rank at the very top and surface
 * in the Retrieval_Set, making any leak immediately visible. Deterministic so
 * retrieval is reproducible (R17.7).
 */
const similarity: SemanticSimilarityFn<MemoryRecord> = (_input, record) => {
  // Foreign records score 1.0 (maximal); the target user's records score 0.5.
  // Both are > 0, so all are relevant; foreign ones would dominate the ranking
  // if ownership did not exclude them first.
  return record.user_id === TARGET_USER ? 0.5 : 1.0;
};

/** A single generated record: a unique id, an owner from the pool, content and recency. */
interface RecordSpec {
  id: string;
  user_id: string;
  content: string;
  timestamp: number;
}

const recordSpecArb: fc.Arbitrary<RecordSpec> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 6 }),
  user_id: fc.constantFrom(...USER_POOL),
  content: fc.string({ minLength: 1, maxLength: 12 }),
  timestamp: fc.integer({ min: 0, max: 60 * 24 * 60 * 60 * 1000 }),
});

/** A list of records with unique ids, mixing the target user's and foreign records. */
const recordSpecsArb: fc.Arbitrary<RecordSpec[]> = fc.uniqueArray(recordSpecArb, {
  selector: (s) => s.id,
  minLength: 0,
  maxLength: 14,
});

const inputArb: fc.Arbitrary<string> = fc.string();
const nowArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 60 * 24 * 60 * 60 * 1000 });

function toRecords(specs: RecordSpec[]): MemoryRecord[] {
  return specs.map((s) => ({
    id: s.id,
    user_id: s.user_id,
    content: s.content,
    timestamp: s.timestamp,
  }));
}

describe("Property 62: Retrieval draws only from the user's own persisted records", () => {
  it("every retrieved record belongs to the target user and no foreign record ever appears", () => {
    fc.assert(
      fc.property(recordSpecsArb, inputArb, nowArb, (specs, input, now) => {
        const records = toRecords(specs);
        const retriever = createMemoryRetriever({ similarity });
        // A generous K: large enough to admit every record were ownership ignored,
        // so any foreign leak would surface rather than be truncated away (R17.3).
        const config: RetrievalConfig = { retrieval_limit: records.length + 10 };

        const retrieved = retriever.retrieve(input, records, TARGET_USER, now, config);

        // Every returned record is owned by the target user (R17.5).
        for (const r of retrieved) {
          expect(r.user_id).toBe(TARGET_USER);
        }

        // No record belonging to another user ever appears, even though foreign
        // records score higher and would otherwise rank first.
        const retrievedIds = new Set(retrieved.map((r) => r.id));
        const foreignIds = specs.filter((s) => s.user_id !== TARGET_USER).map((s) => s.id);
        for (const fid of foreignIds) {
          expect(retrievedIds.has(fid)).toBe(false);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("retrieves exactly the set of the target user's records (all relevant, generous K)", () => {
    fc.assert(
      fc.property(recordSpecsArb, inputArb, nowArb, (specs, input, now) => {
        const records = toRecords(specs);
        const retriever = createMemoryRetriever({ similarity });
        const config: RetrievalConfig = { retrieval_limit: records.length + 10 };

        const retrieved = retriever.retrieve(input, records, TARGET_USER, now, config);

        // With all records relevant and K >= total, the Retrieval_Set is precisely
        // the target user's records — no fewer (no own record dropped) and no more
        // (no foreign record added) (R17.5).
        const ownIds = new Set(specs.filter((s) => s.user_id === TARGET_USER).map((s) => s.id));
        expect(new Set(retrieved.map((r) => r.id))).toEqual(ownIds);
      }),
      { numRuns: 100 },
    );
  });
});
