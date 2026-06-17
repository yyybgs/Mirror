// Feature: life-emotion-companion, Property 59: Retrieval recall and relevance ordering
//
// Property 59: For any input and set of the user's persisted records, when one or
// more records are relevant by the Relevance_Criterion, the Retrieval_Set is exactly
// the most-relevant min(K, relevant-count) records ordered by the Relevance_Criterion
// (semantic similarity combined with recency): the set is sorted by relevance
// (non-increasing, ties broken deterministically by record id), no record is included
// while a strictly-more-relevant eligible record is omitted (R17.1, R17.4), and when
// K is at least the number of relevant records every relevant record is included
// (recall, R17.1). Ranking itself orders the user's records by the Relevance_Criterion,
// most-relevant first (R17.2).
//
// Validates: Requirements 17.1, 17.2, 17.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createMemoryRetriever,
  type MemoryRecord,
} from "./memory-retriever";
import {
  combineRelevance,
  DEFAULT_RELEVANCE_CONFIG,
  recencyScore,
} from "./relevance-criterion";
import type { RetrievalConfig } from "@/types/index";

const USER = "u1";
const HALF_LIFE = DEFAULT_RELEVANCE_CONFIG.recencyHalfLifeMs;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A distinct set of record ids drawn from a small pool. Reusing a constrained pool
 * (and asserting uniqueness via uniqueArray) makes relevance ties between records
 * frequent, so the deterministic id tiebreak in the Relevance_Criterion ordering is
 * genuinely exercised rather than every record having a unique score.
 */
const ID_POOL: readonly string[] = [
  "r01", "r02", "r03", "r04", "r05", "r06", "r07", "r08",
  "r09", "r10", "r11", "r12", "r13", "r14", "r15", "r16",
];

/**
 * Small pools for similarity and timestamps so that two records frequently share a
 * combined relevance score (forcing the id tiebreak) while still spanning the
 * relevance gate: similarity 0 means "not relevant" (gated out at the default
 * threshold of 0), positive similarity means "relevant".
 */
const SIM_POOL: readonly number[] = [0, 0, 0.25, 0.5, 0.5, 0.75, 1];
const TS_POOL: readonly number[] = [0, 1000, 1000, DAY_MS, DAY_MS, 30 * DAY_MS];

/** A generated record together with its injected, deterministic similarity score. */
interface RecordSpec {
  id: string;
  sim: number;
  ts: number;
}

const recordSpecArb: fc.Arbitrary<RecordSpec> = fc.record({
  id: fc.constantFrom(...ID_POOL),
  sim: fc.constantFrom(...SIM_POOL),
  ts: fc.constantFrom(...TS_POOL),
});

/** A set of the user's records with unique ids (so the id tiebreak is well-defined). */
const recordSpecsArb: fc.Arbitrary<RecordSpec[]> = fc.uniqueArray(recordSpecArb, {
  selector: (s) => s.id,
  minLength: 0,
  maxLength: 12,
});

/** `now` spanning before/after record timestamps, so recency (and future-dating) varies. */
const nowArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 60 * DAY_MS });

/** The current input string — ignored by the injected similarity scorer below. */
const inputArb: fc.Arbitrary<string> = fc.string();

/**
 * Build the records and a deterministic similarity scorer that returns each record's
 * injected `sim` keyed by id. The scorer ignores the input string entirely, which is
 * fine: this property is about ordering/recall given a *fixed* similarity signal, and
 * a constant-per-record scorer is deterministic (R17.7) as required.
 */
function build(specs: RecordSpec[]): {
  records: MemoryRecord[];
  similarity: (input: string, record: MemoryRecord) => number;
} {
  const simById = new Map(specs.map((s) => [s.id, s.sim]));
  const records: MemoryRecord[] = specs.map((s) => ({
    id: s.id,
    user_id: USER,
    content: `content-${s.id}`,
    timestamp: s.ts,
  }));
  const similarity = (_input: string, record: MemoryRecord): number =>
    simById.get(record.id) ?? 0;
  return { records, similarity };
}

/** Recompute a record's relevance via the same combination the module exposes. */
function expectedRelevance(sim: number, ts: number, now: number): number {
  const rec = recencyScore(ts, now, HALF_LIFE);
  return combineRelevance(sim, rec, DEFAULT_RELEVANCE_CONFIG);
}

/**
 * The Relevance_Criterion total order: strictly higher relevance first, ties broken by
 * ascending record id — mirrors the module's own comparator (R17.4, R17.7).
 */
function byRelevanceThenId(
  a: { id: string; relevance: number },
  b: { id: string; relevance: number },
): number {
  if (b.relevance !== a.relevance) {
    return b.relevance - a.relevance;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Independently compute the expected relevant-filtered ranking (ids, most-relevant first). */
function expectedRankedRelevantIds(specs: RecordSpec[], now: number): string[] {
  return specs
    .filter((s) => s.sim > 0) // relevance gate at the default threshold of 0 (R17.8)
    .map((s) => ({ id: s.id, relevance: expectedRelevance(s.sim, s.ts, now) }))
    .sort(byRelevanceThenId)
    .map((x) => x.id);
}

describe("Property 59: Retrieval recall and relevance ordering", () => {
  it("retrieve returns exactly the K most-relevant relevant records, ordered by the Relevance_Criterion", () => {
    fc.assert(
      fc.property(recordSpecsArb, inputArb, nowArb, fc.nat({ max: 15 }), (specs, input, now, k) => {
        const { records, similarity } = build(specs);
        const retriever = createMemoryRetriever({ similarity });
        const config: RetrievalConfig = { retrieval_limit: k };

        const retrieved = retriever.retrieve(input, records, USER, now, config);

        // The Retrieval_Set is the K-prefix of the independently-computed
        // relevant-filtered ranking: correct ordering AND no more-relevant record is
        // omitted in favor of a less-relevant one (R17.1, R17.4).
        const expected = expectedRankedRelevantIds(specs, now).slice(0, k);
        expect(retrieved.map((r) => r.id)).toEqual(expected);
      }),
    );
  });

  it("never includes a record while a strictly-more-relevant eligible record is omitted (R17.4)", () => {
    fc.assert(
      fc.property(recordSpecsArb, inputArb, nowArb, fc.nat({ max: 15 }), (specs, input, now, k) => {
        const { records, similarity } = build(specs);
        const retriever = createMemoryRetriever({ similarity });

        const retrieved = retriever.retrieve(input, records, USER, now, { retrieval_limit: k });
        const includedIds = new Set(retrieved.map((r) => r.id));

        // Relevance of every eligible (relevant) record, and which were omitted.
        const eligible = specs
          .filter((s) => s.sim > 0)
          .map((s) => ({ id: s.id, relevance: expectedRelevance(s.sim, s.ts, now) }));
        const omitted = eligible.filter((e) => !includedIds.has(e.id));
        const included = eligible.filter((e) => includedIds.has(e.id));

        // For every omitted eligible record, no included record is strictly less
        // relevant (and on a tie, the included record's id wins the tiebreak).
        for (const out of omitted) {
          for (const inc of included) {
            // `inc` precedes `out` in the criterion order — i.e. it is not the case
            // that `out` should have come before `inc`.
            expect(byRelevanceThenId(inc, out)).toBeLessThan(0);
          }
        }
      }),
    );
  });

  it("includes every relevant record when K >= relevant-count (recall)", () => {
    fc.assert(
      fc.property(recordSpecsArb, inputArb, nowArb, (specs, input, now) => {
        const { records, similarity } = build(specs);
        const retriever = createMemoryRetriever({ similarity });

        const relevantIds = specs.filter((s) => s.sim > 0).map((s) => s.id);
        // K large enough to admit every relevant record.
        const k = relevantIds.length + 3;

        const retrieved = retriever.retrieve(input, records, USER, now, { retrieval_limit: k });
        const retrievedIds = new Set(retrieved.map((r) => r.id));

        expect(retrievedIds).toEqual(new Set(relevantIds));
        // And the retrieved sequence is ordered by the Relevance_Criterion.
        expect(retrieved.map((r) => r.id)).toEqual(expectedRankedRelevantIds(specs, now));
      }),
    );
  });

  it("rank orders the user's records by the Relevance_Criterion, most-relevant first with id tiebreak (R17.2)", () => {
    fc.assert(
      fc.property(recordSpecsArb, inputArb, nowArb, (specs, input, now) => {
        const { records, similarity } = build(specs);
        const retriever = createMemoryRetriever({ similarity });

        const ranked = retriever.rank(input, records, now);

        // Every record is present exactly once (rank does not gate or drop).
        expect(ranked.map((s) => s.record.id).sort()).toEqual(specs.map((s) => s.id).sort());

        // Relevance is non-increasing; equal-relevance neighbors are ordered by id asc.
        for (let i = 1; i < ranked.length; i++) {
          const prev = ranked[i - 1]!;
          const cur = ranked[i]!;
          expect(prev.relevance).toBeGreaterThanOrEqual(cur.relevance);
          if (prev.relevance === cur.relevance) {
            expect(prev.record.id < cur.record.id).toBe(true);
          }
        }

        // The module's scores match the independently-recomputed combination.
        for (const scored of ranked) {
          const spec = specs.find((s) => s.id === scored.record.id)!;
          expect(scored.relevance).toBe(expectedRelevance(spec.sim, spec.ts, now));
        }
      }),
    );
  });
});
