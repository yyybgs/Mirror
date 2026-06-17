// Feature: life-emotion-companion, Property 63: Generated output asserts only grounded Past_Fact_Claims
//
// Property 63: For any batch of Past_Fact_Claims — some carrying a
// `supporting_record_id` that resolves in the current Retrieval_Set or among the
// cited supporting records, some carrying an id present in neither set, and some
// carrying no id at all — together with arbitrary Retrieval_Set and cited id
// lists, `ground(claims, retrievalSetIds, citedIds)` upholds the R18 grounding
// contract:
//   - every ADMITTED claim is grounded: it has a `supporting_record_id` present
//     in retrievalSet ∪ cited (R18.1, R18.4);
//   - every SUPPRESSED claim is NOT grounded: it has no id, or an id present in
//     neither set, so no ungrounded assertion ever reaches the user (R18.2);
//   - `admitted` and `suppressed` partition the input exactly (no claim dropped,
//     duplicated, or invented);
//   - `noRecordResponse` is true iff there was at least one claim and none could
//     be admitted — the absent-content "no record of that" signal (R18.3).
//
// Validates: Requirements 18.1, 18.2, 18.3, 18.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PastFactClaim, SupportingRecordId } from "@/types/index";
import { ground } from "./grounding-guard";

/**
 * Ids that MAY appear in a Retrieval_Set or cited list. Drawn from a "r"-prefixed
 * namespace so they are cleanly separable from outside ids below.
 */
const groundableId: fc.Arbitrary<SupportingRecordId> = fc
  .integer({ min: 0, max: 20 })
  .map((n) => `r${n}`);

/**
 * Ids that are GUARANTEED never to be placed in any Retrieval_Set or cited list —
 * an "x"-prefixed namespace disjoint from {@link groundableId}. A claim carrying
 * one of these is ungrounded purely by construction, regardless of the generated
 * id lists, which lets the test assert suppression without re-deriving membership.
 */
const outsideId: fc.Arbitrary<SupportingRecordId> = fc
  .integer({ min: 0, max: 20 })
  .map((n) => `x${n}`);

/** A short, distinguishable claim body; its exact text is irrelevant to grounding. */
const claimText: fc.Arbitrary<string> = fc.string({ minLength: 0, maxLength: 12 });

/**
 * A full scenario: Retrieval_Set ids, cited ids, and a batch of claims generated
 * *relative to* those id lists so all three claim shapes are exercised:
 *   - "grounded": id sampled from the actual union (only when the union is
 *     non-empty), so the claim is genuinely admissible;
 *   - "ungrounded-id": id sampled from the disjoint outside namespace, present in
 *     neither list;
 *   - "no-id": `supporting_record_id` omitted entirely.
 */
const scenario = fc
  .record({
    retrievalSetIds: fc.array(groundableId, { maxLength: 8 }),
    citedIds: fc.array(groundableId, { maxLength: 8 }),
  })
  .chain(({ retrievalSetIds, citedIds }) => {
    const union = [...new Set([...retrievalSetIds, ...citedIds])];

    // A grounded claim is only constructible when some id is actually present.
    const groundedClaim: fc.Arbitrary<PastFactClaim> =
      union.length > 0
        ? fc
            .tuple(claimText, fc.constantFrom(...union))
            .map(([text, id]) => ({ text, supporting_record_id: id }))
        : fc.constant<never>(undefined as never);

    const ungroundedWithIdClaim: fc.Arbitrary<PastFactClaim> = fc
      .tuple(claimText, outsideId)
      .map(([text, id]) => ({ text, supporting_record_id: id }));

    const noIdClaim: fc.Arbitrary<PastFactClaim> = claimText.map((text) => ({
      text,
    }));

    const claimArb: fc.Arbitrary<PastFactClaim> =
      union.length > 0
        ? fc.oneof(groundedClaim, ungroundedWithIdClaim, noIdClaim)
        : fc.oneof(ungroundedWithIdClaim, noIdClaim);

    return fc.record({
      retrievalSetIds: fc.constant(retrievalSetIds),
      citedIds: fc.constant(citedIds),
      claims: fc.array(claimArb, { maxLength: 12 }),
    });
  });

describe("Property 63: Generated output asserts only grounded Past_Fact_Claims", () => {
  it("admits only grounded claims, suppresses the rest, and partitions the input (R18.1–R18.4)", () => {
    fc.assert(
      fc.property(scenario, fc.context(), ({ retrievalSetIds, citedIds, claims }, ctx) => {
        const result = ground(claims, retrievalSetIds, citedIds);
        const grounding = new Set<SupportingRecordId>([...retrievalSetIds, ...citedIds]);
        const isGrounded = (c: PastFactClaim): boolean =>
          c.supporting_record_id !== undefined && grounding.has(c.supporting_record_id);

        ctx.log(
          `claims=${claims.length} admitted=${result.admitted.length} ` +
            `suppressed=${result.suppressed.length} noRecord=${result.noRecordResponse}`,
        );

        // R18.1 / R18.4: every admitted claim is grounded.
        for (const c of result.admitted) {
          expect(isGrounded(c)).toBe(true);
        }

        // R18.2: every suppressed claim is NOT grounded.
        for (const c of result.suppressed) {
          expect(isGrounded(c)).toBe(false);
        }

        // Partition: admitted ++ suppressed equals the input, in order, no loss.
        expect([...result.admitted, ...result.suppressed].length).toBe(claims.length);
        expect(result.admitted.length + result.suppressed.length).toBe(claims.length);

        // R18.3: "no record of that" iff there was >=1 claim and none admitted.
        expect(result.noRecordResponse).toBe(
          claims.length > 0 && result.admitted.length === 0,
        );
      }),
      { numRuns: 100 },
    );
  });

  it("preserves input order within each partition (no reordering or duplication)", () => {
    fc.assert(
      fc.property(scenario, ({ retrievalSetIds, citedIds, claims }) => {
        const result = ground(claims, retrievalSetIds, citedIds);

        // Admitted and suppressed are subsequences of the original claim list:
        // walking the input once, in order, reproduces both partitions exactly.
        const admittedSeq: PastFactClaim[] = [];
        const suppressedSeq: PastFactClaim[] = [];
        const grounding = new Set<SupportingRecordId>([...retrievalSetIds, ...citedIds]);
        for (const c of claims) {
          if (c.supporting_record_id !== undefined && grounding.has(c.supporting_record_id)) {
            admittedSeq.push(c);
          } else {
            suppressedSeq.push(c);
          }
        }
        expect(result.admitted).toEqual(admittedSeq);
        expect(result.suppressed).toEqual(suppressedSeq);
      }),
      { numRuns: 100 },
    );
  });

  // --- Concrete examples (documenting representative behavior) ---

  it("admits a claim grounded in the Retrieval_Set (R18.1)", () => {
    const result = ground([{ text: "you ran on Tuesday", supporting_record_id: "r1" }], ["r1"]);
    expect(result.admitted).toHaveLength(1);
    expect(result.suppressed).toHaveLength(0);
    expect(result.noRecordResponse).toBe(false);
  });

  it("admits a claim grounded only by a cited supporting record (R18.4)", () => {
    const result = ground(
      [{ text: "you mentioned your sister", supporting_record_id: "r9" }],
      [],
      ["r9"],
    );
    expect(result.admitted).toHaveLength(1);
    expect(result.suppressed).toHaveLength(0);
  });

  it("suppresses a claim whose id is in neither set (R18.2)", () => {
    const result = ground([{ text: "fabricated", supporting_record_id: "x7" }], ["r1"], ["r2"]);
    expect(result.admitted).toHaveLength(0);
    expect(result.suppressed).toHaveLength(1);
    expect(result.noRecordResponse).toBe(true);
  });

  it("suppresses a claim with no supporting id (R18.2)", () => {
    const result = ground([{ text: "ungrounded" }], ["r1"]);
    expect(result.suppressed).toHaveLength(1);
    expect(result.noRecordResponse).toBe(true);
  });

  it("emits no 'no record' response when there are no claims at all (R18.3)", () => {
    const result = ground([], ["r1"]);
    expect(result.noRecordResponse).toBe(false);
  });

  it("does not emit 'no record' when at least one claim is admitted (R18.3)", () => {
    const result = ground(
      [
        { text: "grounded", supporting_record_id: "r1" },
        { text: "ungrounded", supporting_record_id: "x1" },
      ],
      ["r1"],
    );
    expect(result.admitted).toHaveLength(1);
    expect(result.suppressed).toHaveLength(1);
    expect(result.noRecordResponse).toBe(false);
  });
});
