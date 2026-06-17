// Feature: life-emotion-companion, Property 60: Retrieval is deterministic for identical input, memory, and configuration
//
// Property 60: WHERE the Memory_Retriever produces a Retrieval_Set, retrieval is a
// pure, reproducible function of (input, memory, user, now, config) under a
// deterministic semantic-similarity scorer (R17.7). Identical arguments always yield
// an identical Retrieval_Set: repeated calls on the same retriever instance agree,
// a second retriever built from the same dependencies agrees, and — because the
// ordering is a total order with a deterministic id tiebreak — presenting the same
// records in a DIFFERENT array order yields the SAME result. Determinism likewise
// holds for the underlying `rank`.
//
// Validates: Requirements 17.7

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createMemoryRetriever,
  type MemoryRecord,
  type ScoredRecord,
} from "./memory-retriever";
import type { SemanticSimilarityFn } from "./relevance-criterion";
import type { RetrievalConfig } from "@/types/index";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A small pool of user ids so ownership-filtering (R17.5) is genuinely exercised. */
const USER_POOL: readonly string[] = ["u-alpha", "u-beta", "u-gamma"];

/** Constrained id pool so relevance ties between records are frequent and the
 *  deterministic id tiebreak (and thus order-independence) is really tested. */
const ID_POOL: readonly string[] = [
  "r01", "r02", "r03", "r04", "r05", "r06", "r07", "r08",
  "r09", "r10", "r11", "r12", "r13", "r14", "r15", "r16",
];

/** Token pool for content; similarity is derived deterministically from content. */
const TOKEN_POOL: readonly string[] = ["sky", "rain", "home", "work", "friend", "calm", "storm"];

/** A generated record together with its (constrained) generator inputs. */
const recordArb: fc.Arbitrary<MemoryRecord> = fc.record({
  id: fc.constantFrom(...ID_POOL),
  user_id: fc.constantFrom(...USER_POOL),
  content: fc.array(fc.constantFrom(...TOKEN_POOL), { minLength: 0, maxLength: 4 }).map((t) => t.join(" ")),
  themes: fc.option(fc.array(fc.constantFrom(...TOKEN_POOL), { maxLength: 3 }), { nil: undefined }),
  timestamp: fc.constantFrom(0, 1000, DAY_MS, 7 * DAY_MS, 30 * DAY_MS),
});

/** A set of records with unique ids (so the id tiebreak is well-defined). */
const recordsArb: fc.Arbitrary<MemoryRecord[]> = fc.uniqueArray(recordArb, {
  selector: (r) => r.id,
  minLength: 0,
  maxLength: 12,
});

const inputArb: fc.Arbitrary<string> = fc.string();
const userArb: fc.Arbitrary<string> = fc.constantFrom(...USER_POOL);
const nowArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 60 * DAY_MS });
const configArb: fc.Arbitrary<RetrievalConfig> = fc
  .integer({ min: 0, max: 15 })
  .map((retrieval_limit) => ({ retrieval_limit }));

/**
 * A deterministic semantic-similarity scorer: a pure function of input and the
 * record's content/themes. No ambient state, so identical (input, record) always
 * scores identically — exactly the precondition Property 60 requires (R17.7). It
 * yields a spread of values (including 0, gating some records out) so both the
 * relevance gate and the ordering tiebreak are exercised.
 */
const similarity: SemanticSimilarityFn<MemoryRecord> = (input, record) => {
  const haystack = `${record.content} ${(record.themes ?? []).join(" ")}`;
  const tokens = input.length === 0 ? [] : input.split(/\s+/).filter((t) => t.length > 0);
  let overlap = 0;
  for (const tok of TOKEN_POOL) {
    if (haystack.includes(tok)) {
      overlap += 1;
    }
  }
  // Fold in a stable, input-derived component so similarity depends on `input`.
  const inputSignal = (tokens.length + input.length) % 5;
  return ((overlap * 3 + inputSignal) % 8) / 8; // in [0, 7/8]
};

/** Shuffle helper that is itself driven by fast-check (deterministic per run). */
function reorder<T>(items: readonly T[], perm: readonly number[]): T[] {
  // Build a permutation index array of the right length, then stable-apply it.
  const indices = items.map((_, i) => i);
  const order = perm.length === indices.length ? [...perm] : indices;
  // Decorate-sort-undecorate to turn `order` into a concrete permutation.
  return indices
    .map((i) => ({ i, key: order[i]! }))
    .sort((a, b) => (a.key - b.key) || (a.i - b.i))
    .map(({ i }) => items[i]!);
}

/** Compare two ScoredRecord lists for deep structural equality. */
function scoredEqual(a: ScoredRecord[], b: ScoredRecord[]): void {
  expect(a).toEqual(b);
}

describe("Property 60: Retrieval is deterministic for identical input, memory, and configuration", () => {
  it("retrieve is deterministic: repeated calls and a second retriever instance agree", () => {
    fc.assert(
      fc.property(inputArb, recordsArb, userArb, nowArb, configArb, (input, records, userId, now, config) => {
        const retriever = createMemoryRetriever({ similarity });

        const first = retriever.retrieve(input, records, userId, now, config);
        const second = retriever.retrieve(input, records, userId, now, config);

        // Same instance, same arguments -> identical Retrieval_Set (R17.7).
        expect(second).toEqual(first);

        // A freshly-built retriever wired to the SAME dependencies agrees too:
        // determinism is a property of the inputs, not of retriever identity.
        const retriever2 = createMemoryRetriever({ similarity });
        const third = retriever2.retrieve(input, records, userId, now, config);
        expect(third).toEqual(first);
      }),
      { numRuns: 100 },
    );
  });

  it("retrieve is order-independent: the same records in a different order yield the same Retrieval_Set", () => {
    fc.assert(
      fc.property(
        inputArb,
        recordsArb,
        userArb,
        nowArb,
        configArb,
        fc.array(fc.integer({ min: 0, max: 1000 }), { maxLength: 12 }),
        (input, records, userId, now, config, perm) => {
          const retriever = createMemoryRetriever({ similarity });

          const baseline = retriever.retrieve(input, records, userId, now, config);
          const shuffled = reorder(records, perm);
          const reordered = retriever.retrieve(input, shuffled, userId, now, config);

          // The Retrieval_Set is a deterministic function of the record SET, not of
          // its incoming order: the total order's id tiebreak makes it reproducible
          // regardless of arrival sequence (R17.4, R17.7).
          expect(reordered).toEqual(baseline);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("rank is deterministic and order-independent for identical input, records, and now", () => {
    fc.assert(
      fc.property(
        inputArb,
        recordsArb,
        nowArb,
        fc.array(fc.integer({ min: 0, max: 1000 }), { maxLength: 12 }),
        (input, records, now, perm) => {
          const retriever = createMemoryRetriever({ similarity });
          const retriever2 = createMemoryRetriever({ similarity });

          const a = retriever.rank(input, records, now);
          const b = retriever.rank(input, records, now);
          const c = retriever2.rank(input, records, now);
          const d = retriever.rank(input, reorder(records, perm), now);

          scoredEqual(b, a); // repeated call
          scoredEqual(c, a); // second instance, same deps
          scoredEqual(d, a); // reordered input
        },
      ),
      { numRuns: 100 },
    );
  });
});
