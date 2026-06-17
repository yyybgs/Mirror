/**
 * Citation_Verifier — the pure, deterministic, code-based gate that every output
 * carrying Supporting_Record_Ids passes before it is presented to the User or
 * persisted (R19).
 *
 * Two responsibilities, both **in code, never via an LLM** (R19.4):
 *
 *  - {@link verify} partitions a set of cited Supporting_Record_Ids into those
 *    that **resolve** to a record present in the User's persisted memory and
 *    those that do **not** (R19.1, R19.4). Every input id appears in exactly one
 *    partition.
 *  - {@link gate} applies that verification to an output: it retains only the
 *    resolved citations (dropping unresolved ones, R19.2) and, when dropping a
 *    citation leaves a Past_Fact_Claim ungrounded, suppresses that claim so no
 *    presented or persisted output references a non-existent record (R19.3, ties
 *    to R18).
 *
 * Determinism (R19.4): both functions are pure — no I/O, no ambient state, no
 * input mutation. The same cited ids and the same persisted memory (snapshot)
 * always yield the same result. Ordering of outputs is derived deterministically
 * from the order of the cited ids supplied by the caller.
 *
 * The id resolver is built over the snapshot's record collections, keyed by each
 * collection's primary id field (entries, image attachments, emotional events,
 * relational memories, insights, import batches, task plans, audit records,
 * reflections, reflective suggestions). A cited id resolves iff it equals the
 * primary id of some record persisted for the User.
 */

import type { MemorySnapshot, PastFactClaim, SupportingRecordId } from "../types/index";

/** The partition produced by {@link CitationVerifier.verify} (R19.1). */
export interface VerificationResult {
  /** Cited ids that resolve to an existing persisted record, in input order, deduplicated. */
  resolved: SupportingRecordId[];
  /** Cited ids that do not resolve to any persisted record, in input order, deduplicated. */
  unresolved: SupportingRecordId[];
}

/** The output presented to {@link CitationVerifier.gate} before present/persist (R19.2, R19.3). */
export interface GateInput {
  /** The Supporting_Record_Ids the output cites as its grounding (R19.1). */
  supportingRecordIds: SupportingRecordId[];
  /** Every Past_Fact_Claim asserted by the output, each optionally grounded by an id (R18, R19.3). */
  claims: PastFactClaim[];
  /** The User's persisted memory the citations are verified against (R19.1). */
  snapshot: MemorySnapshot;
}

/** The result of gating an output before present/persist (R19.2, R19.3). */
export interface GateResult {
  /** Exactly the resolved cited ids — unresolved citations are dropped (R19.2). */
  retainedCitations: SupportingRecordId[];
  /** Past_Fact_Claims left ungrounded after dropping unresolved ids; must be suppressed (R19.3). */
  suppressedClaims: PastFactClaim[];
}

/**
 * The deterministic, code-based citation gate (R19.1–R19.4). Build one with
 * {@link createCitationVerifier}.
 */
export interface CitationVerifier {
  /**
   * Partition `citedIds` into those resolving to a persisted record and those
   * not (R19.1, R19.4). Pure and deterministic: identical ids and snapshot yield
   * an identical partition. Inputs are not mutated.
   */
  verify(citedIds: SupportingRecordId[], snapshot: MemorySnapshot): VerificationResult;

  /**
   * Gate an output before present/persist: retain only resolved citations
   * (R19.2) and suppress any Past_Fact_Claim left ungrounded once unresolved
   * citations are dropped (R19.3). Pure and deterministic.
   */
  gate(input: GateInput): GateResult;
}

/**
 * Build the set of primary ids for every record persisted for the User in
 * `snapshot`. A cited Supporting_Record_Id resolves iff it is a member of this
 * set (R19.1). Singletons keyed by `user_id` (the profile and persona model) are
 * not citable memory records and are intentionally excluded.
 *
 * Pure: reads the snapshot, mutates nothing, and is a deterministic function of
 * the snapshot's contents.
 */
export function buildIdResolver(snapshot: MemorySnapshot): ReadonlySet<SupportingRecordId> {
  const ids = new Set<SupportingRecordId>();

  for (const entry of snapshot.entries) {
    ids.add(entry.entry_id);
  }
  for (const attachment of snapshot.imageAttachments) {
    ids.add(attachment.attachment_id);
  }
  for (const event of snapshot.emotionalEvents) {
    ids.add(event.event_id);
  }
  for (const relation of snapshot.relationalMemories) {
    ids.add(relation.relation_id);
  }
  for (const insight of snapshot.insights) {
    ids.add(insight.insight_id);
  }
  for (const batch of snapshot.importBatches) {
    ids.add(batch.batch_id);
  }
  for (const plan of snapshot.taskPlans) {
    ids.add(plan.plan_id);
  }
  for (const audit of snapshot.auditRecords) {
    ids.add(audit.audit_id);
  }
  for (const reflection of snapshot.reflections) {
    ids.add(reflection.reflection_id);
  }
  for (const suggestion of snapshot.reflectiveSuggestions) {
    ids.add(suggestion.suggestion_id);
  }

  return ids;
}

/**
 * Partition `citedIds` against `snapshot` into resolved/unresolved (R19.1, R19.4).
 *
 * Each cited id appears in exactly one partition; duplicate cited ids collapse to
 * a single occurrence, preserving first-seen order, so the partition is a
 * function of the *set* of cited ids while remaining deterministically ordered.
 * Pure and side-effect free.
 */
export function verifyCitations(
  citedIds: SupportingRecordId[],
  snapshot: MemorySnapshot,
): VerificationResult {
  const known = buildIdResolver(snapshot);
  const resolved: SupportingRecordId[] = [];
  const unresolved: SupportingRecordId[] = [];
  const seen = new Set<SupportingRecordId>();

  for (const id of citedIds) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (known.has(id)) {
      resolved.push(id);
    } else {
      unresolved.push(id);
    }
  }

  return { resolved, unresolved };
}

/**
 * Gate an output before it is presented or persisted (R19.2, R19.3).
 *
 * Retains exactly the resolved citations (unresolved ones are dropped, R19.2). A
 * Past_Fact_Claim is suppressed when, after dropping unresolved citations, it is
 * left ungrounded — i.e. it carries no supporting id, or its supporting id is not
 * among the retained (resolved) citations (R19.3, ties to R18). Pure and
 * deterministic; inputs are not mutated.
 */
export function gateOutput(input: GateInput): GateResult {
  const { resolved } = verifyCitations(input.supportingRecordIds, input.snapshot);
  const retained = new Set<SupportingRecordId>(resolved);

  const suppressedClaims: PastFactClaim[] = [];
  for (const claim of input.claims) {
    const groundingId = claim.supporting_record_id;
    const grounded = groundingId !== undefined && retained.has(groundingId);
    if (!grounded) {
      suppressedClaims.push(claim);
    }
  }

  return { retainedCitations: resolved, suppressedClaims };
}

/**
 * Construct a {@link CitationVerifier}. The returned object is stateless and its
 * methods are the pure functions above, so the same inputs always yield the same
 * outputs (R19.4).
 */
export function createCitationVerifier(): CitationVerifier {
  return {
    verify(citedIds: SupportingRecordId[], snapshot: MemorySnapshot): VerificationResult {
      return verifyCitations(citedIds, snapshot);
    },
    gate(input: GateInput): GateResult {
      return gateOutput(input);
    },
  };
}
