/**
 * Output_Gate — the single facade every output carrying Supporting_Record_Ids
 * passes through before it is presented to the User or persisted (R19.1).
 *
 * Requirement 19 mandates that no Insight, Reflection, Reflective_Suggestion, or
 * conversational reply asserting a cited Past_Fact_Claim ever reaches the User
 * or the Memory_Store while still referencing a record that does not resolve in
 * the User's persisted memory. The {@link CitationVerifier} implements the
 * verification; this module wires it as the mandatory chokepoint so that the
 * rule is applied uniformly at one place rather than re-implemented per output
 * type.
 *
 * For each cited output type there is a `gate*` function that:
 *
 *  - runs the output's `supporting_record_ids` (and, for a conversational reply,
 *    its Past_Fact_Claims) through {@link CitationVerifier.gate};
 *  - returns a **gated copy** of the output whose `supporting_record_ids` are
 *    reduced to ONLY the resolved ids — unresolved citations are dropped
 *    (R19.2) — and, for a conversational reply, whose Past_Fact_Claims left
 *    ungrounded by that drop are suppressed (R19.3, ties to R18); and
 *  - returns the underlying {@link GateResult} alongside it for inspection,
 *    logging, or auditing.
 *
 * The gate is pure, deterministic, and entirely in code — never an LLM call
 * (R19.4). It does not mutate its inputs: every `gate*` function returns a fresh
 * copy, leaving the caller's original output untouched. The same output and the
 * same {@link MemorySnapshot} always yield the same gated result.
 */

import {
  createCitationVerifier,
  type CitationVerifier,
  type GateResult,
} from "../citation/citation-verifier";
import type {
  Insight,
  MemorySnapshot,
  PastFactClaim,
  Reflection,
  ReflectiveSuggestion,
  SupportingRecordId,
} from "../types/index";

/**
 * The outcome of gating a cited output: a `output` copy that is safe to present
 * or persist, paired with the {@link GateResult} detail explaining what was
 * retained and what was suppressed.
 */
export interface GatedOutput<T> {
  /** A fresh copy of the output reduced to resolved citations (and grounded claims). */
  output: T;
  /** The verification detail: retained citations and any suppressed Past_Fact_Claims (R19.2, R19.3). */
  result: GateResult;
}

/**
 * A conversational reply that asserts Past_Fact_Claims with citations and so
 * must pass the gate before present/persist (R19.1). It carries the cited
 * Supporting_Record_Ids and the Past_Fact_Claims the reply asserts; each claim
 * is grounded (or not) by an optional `supporting_record_id` (R18, R19.3).
 */
export interface CitedConversationalOutput {
  /** The Supporting_Record_Ids the reply cites as grounding (R19.1). */
  supporting_record_ids: SupportingRecordId[];
  /** Every Past_Fact_Claim the reply asserts, each optionally grounded by an id (R18). */
  claims: PastFactClaim[];
}

/** Shared verifier instance; stateless and deterministic, so a singleton is safe (R19.4). */
const verifier: CitationVerifier = createCitationVerifier();

/**
 * Gate an {@link Insight} before it is presented or persisted (R19.1).
 *
 * Returns a copy whose `supporting_record_ids` are reduced to only those that
 * resolve in `snapshot`; unresolved citations are dropped (R19.2). An Insight
 * carries no Past_Fact_Claims of its own, so no claim suppression applies.
 */
export function gateInsight(insight: Insight, snapshot: MemorySnapshot): GatedOutput<Insight> {
  const result = verifier.gate({
    supportingRecordIds: insight.supporting_record_ids,
    claims: [],
    snapshot,
  });
  return {
    output: { ...insight, supporting_record_ids: result.retainedCitations },
    result,
  };
}

/**
 * Gate a {@link Reflection} before it is presented or persisted (R19.1).
 *
 * Returns a copy whose `supporting_record_ids` are reduced to only those that
 * resolve in `snapshot`; unresolved citations are dropped (R19.2).
 */
export function gateReflection(
  reflection: Reflection,
  snapshot: MemorySnapshot,
): GatedOutput<Reflection> {
  const result = verifier.gate({
    supportingRecordIds: reflection.supporting_record_ids,
    claims: [],
    snapshot,
  });
  return {
    output: { ...reflection, supporting_record_ids: result.retainedCitations },
    result,
  };
}

/**
 * Gate a {@link ReflectiveSuggestion} before it is presented or persisted (R19.1).
 *
 * Returns a copy whose `supporting_record_ids` are reduced to only those that
 * resolve in `snapshot`; unresolved citations are dropped (R19.2).
 */
export function gateReflectiveSuggestion(
  suggestion: ReflectiveSuggestion,
  snapshot: MemorySnapshot,
): GatedOutput<ReflectiveSuggestion> {
  const result = verifier.gate({
    supportingRecordIds: suggestion.supporting_record_ids,
    claims: [],
    snapshot,
  });
  return {
    output: { ...suggestion, supporting_record_ids: result.retainedCitations },
    result,
  };
}

/**
 * Gate a cited conversational reply before it is presented or persisted (R19.1).
 *
 * Returns a copy whose `supporting_record_ids` are reduced to only those that
 * resolve in `snapshot` (unresolved citations dropped, R19.2) and whose `claims`
 * have every now-ungrounded Past_Fact_Claim removed (R19.3) — a claim is dropped
 * when, after unresolved citations are dropped, it carries no supporting id or
 * its supporting id is not among the retained citations. The remaining claims
 * are exactly those still grounded by a retained citation.
 */
export function gateConversational(
  output: CitedConversationalOutput,
  snapshot: MemorySnapshot,
): GatedOutput<CitedConversationalOutput> {
  const result = verifier.gate({
    supportingRecordIds: output.supporting_record_ids,
    claims: output.claims,
    snapshot,
  });

  // Suppress the now-ungrounded claims: gate() returns the exact claim objects
  // it judged ungrounded, so reference identity cleanly partitions them out
  // while preserving the order of the surviving claims (R19.3).
  const suppressed = new Set<PastFactClaim>(result.suppressedClaims);
  const retainedClaims = output.claims.filter((claim) => !suppressed.has(claim));

  return {
    output: {
      supporting_record_ids: result.retainedCitations,
      claims: retainedClaims,
    },
    result,
  };
}
