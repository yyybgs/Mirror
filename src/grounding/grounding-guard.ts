/**
 * GroundingGuard — pure, deterministic Past_Fact_Claim admit/suppress check (R18).
 *
 * A **Past_Fact_Claim** is any statement in a generated output asserting that the
 * User previously said, did, felt, or experienced something specific. Free-form
 * conversation must not fabricate such claims: the Conversation_Engine extends the
 * Insight_Generator's non-fabrication guarantee (R4) to ordinary dialogue (R18).
 *
 * This module owns the *deterministic* half of that enforcement. For each claim it
 * decides, purely from its inputs, whether the claim is **grounded** — its
 * `supporting_record_id` resolves to a record present in the current Retrieval_Set
 * (R17 output) or among the explicitly cited supporting records:
 *
 *  - **Admit** a claim iff it carries a `supporting_record_id` that is present in
 *    the current Retrieval_Set OR among the cited supporting record ids (R18.1,
 *    R18.4).
 *  - **Suppress** every other claim — one with no supporting id, or whose id is in
 *    neither set — so an ungrounded assertion never reaches the User (R18.2).
 *  - Signal a **"no record of that"** response for an absent-content query: when the
 *    output attempted to assert past facts but none of them could be grounded, the
 *    engine states that Mirror has no record of that rather than fabricating a
 *    Past_Fact_Claim (R18.3).
 *
 * The *non-deterministic* half — detecting which spans of generated text are
 * Past_Fact_Claims — is intentionally **not** done here. Callers (the
 * Conversation_Engine, backed by the model) supply already-detected `claims`; in
 * tests that detector is mocked by passing claims directly. Isolating the
 * admit/suppress decision this way keeps it side-effect-free and property-testable
 * independently of the model (design: "Deterministic shell around a
 * non-deterministic core").
 *
 * Purity contract: {@link ground} performs no I/O, reads no ambient state, and
 * never mutates its arguments; identical inputs always yield an identical result.
 * It accepts Retrieval_Set / cited ids as plain id lists (a Retrieval_Set is a
 * projection over the user's own records, identified by id), so the grounding
 * decision needs nothing more than those ids.
 */

import type { PastFactClaim, SupportingRecordId } from "@/types/index";

/**
 * The outcome of grounding a batch of Past_Fact_Claims against the current
 * Retrieval_Set and cited supporting ids (R18.1–R18.4).
 *
 * `admitted` and `suppressed` together partition the input `claims`, each in the
 * original input order, with no claim duplicated or dropped.
 */
export interface GroundResult {
  /** Claims that are grounded and may be asserted; every one is grounded (R18.1, R18.4). */
  admitted: PastFactClaim[];
  /** Ungrounded claims removed from the output so none is ever asserted (R18.2). */
  suppressed: PastFactClaim[];
  /**
   * True when the output attempted to assert at least one Past_Fact_Claim but none
   * could be grounded — an absent-content query for which Mirror has no record, so
   * it states "no record of that" instead of fabricating a claim (R18.3).
   */
  noRecordResponse: boolean;
}

/**
 * Is a single Past_Fact_Claim grounded? Grounded iff it carries a
 * `supporting_record_id` that is present in the current Retrieval_Set or among the
 * cited supporting record ids (R18.1, R18.4). A claim with no supporting id is
 * never grounded (R18.2). Pure and deterministic.
 *
 * `retrievalSetIds` and `citedIds` are passed as sets for O(1) membership; callers
 * using {@link ground} need not build these themselves.
 */
export function isClaimGrounded(
  claim: PastFactClaim,
  retrievalSetIds: ReadonlySet<SupportingRecordId>,
  citedIds: ReadonlySet<SupportingRecordId>,
): boolean {
  const id = claim.supporting_record_id;
  if (id === undefined) {
    return false;
  }
  return retrievalSetIds.has(id) || citedIds.has(id);
}

/**
 * Ground a batch of Past_Fact_Claims: admit those supported by the current
 * Retrieval_Set or a cited record, suppress the rest, and flag whether a
 * "no record of that" response should be emitted (R18.1–R18.4).
 *
 * @param claims            Past_Fact_Claims detected in the generated output. The
 *                          detector is mocked here, so these arrive pre-detected.
 * @param retrievalSetIds   Ids of the records in the current Retrieval_Set (R17 output).
 * @param citedIds          Ids of records explicitly cited as supporting; defaults to none.
 *
 * A claim is **admitted** iff its `supporting_record_id` appears in
 * `retrievalSetIds` or `citedIds`; otherwise it is **suppressed**. When there was
 * at least one claim and none could be admitted, `noRecordResponse` is `true`: the
 * query asked about past content with no supporting record present, so the engine
 * answers "no record of that" rather than asserting an ungrounded claim (R18.3).
 * With no claims at all, or whenever at least one claim is admitted, no such
 * response is emitted.
 *
 * Pure and deterministic: inputs are never mutated, both partitions preserve input
 * order, and identical inputs yield an identical {@link GroundResult}.
 */
export function ground(
  claims: readonly PastFactClaim[],
  retrievalSetIds: readonly SupportingRecordId[],
  citedIds: readonly SupportingRecordId[] = [],
): GroundResult {
  const retrievalSet = new Set(retrievalSetIds);
  const cited = new Set(citedIds);

  const admitted: PastFactClaim[] = [];
  const suppressed: PastFactClaim[] = [];

  for (const claim of claims) {
    if (isClaimGrounded(claim, retrievalSet, cited)) {
      admitted.push(claim);
    } else {
      suppressed.push(claim);
    }
  }

  // Absent-content query (R18.3): the output tried to assert past facts but every
  // one was ungrounded, so there is nothing grounded to present.
  const noRecordResponse = claims.length > 0 && admitted.length === 0;

  return { admitted, suppressed, noRecordResponse };
}
