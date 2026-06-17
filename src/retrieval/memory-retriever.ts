/**
 * Memory_Retriever — the single, pure, deterministic mechanism that selects the
 * prior-memory context (the Retrieval_Set) for a given User input (R17).
 *
 * Two responsibilities, both side-effect-free and reproducible:
 *
 *  - {@link MemoryRetriever.rank} orders a list of the User's records by the
 *    Relevance_Criterion — semantic similarity between the record's content/themes
 *    and the current input combined with the record's recency (R17.1, R17.2). The
 *    ordering is a **total, deterministic** order: most-relevant first, ties broken
 *    by record id, so the same records always rank in the same sequence regardless
 *    of their incoming order (R17.4, ties to R17.7).
 *  - {@link MemoryRetriever.retrieve} produces the **Retrieval_Set**: the
 *    most-relevant records up to the Retrieval_Limit K, drawn **only** from records
 *    persisted for the current User (R17.5), ordered by the Relevance_Criterion,
 *    bounded so it never exceeds K (R17.3), and **empty** when no record is relevant
 *    to the input (R17.8). It is the single path by which the Conversation_Engine,
 *    Insight_Generator, Deliberation_Support, and Proactive_Care obtain prior memory
 *    (R17.6) — those consumers never read the store for prior memory directly.
 *
 * Relevance gate (what "relevant" means, R17.8): a record is relevant to the input
 * iff its **semantic-similarity** term strictly exceeds a configurable threshold
 * (default 0). Recency on its own never makes a record relevant — a record the User
 * recorded moments ago but that has nothing to do with the current input is not part
 * of the Retrieval_Set. This keeps R17.8 meaningful: when nothing semantically
 * matches, the set is empty and the caller proceeds without prior memory (R3.5).
 * Among relevant records, the *ordering* still uses the full Relevance_Criterion
 * (similarity + recency), so recency breaks near-ties and gently favors fresher
 * memory (R17.2, R17.4).
 *
 * The semantic-similarity term is inherently fuzzy (model/embedding-backed in
 * production), so it is **injected** as a mockable scorer. Everything else — the
 * combination, ordering, filtering, and bounding — is deterministic and
 * property-testable in isolation from the model (design: "Pure derivation/assembly,
 * LLM only for content"). The injected scorer is reused twice: it backs the
 * Relevance_Criterion used for ordering AND the relevance gate used for selection.
 *
 * Purity contract: no I/O, no ambient state (the caller supplies `now`), and no
 * mutation of inputs. Identical (input, records, user, now, config) — under a
 * deterministic similarity scorer — always yields an identical Retrieval_Set (R17.7).
 */

import type { RetrievalConfig, SupportingRecordId } from "../types/index";
import {
  createRelevanceCriterion,
  type RelevanceConfig,
  type RelevanceCriterion,
  type SemanticSimilarityFn,
} from "./relevance-criterion";

/**
 * A record the Memory_Retriever ranks: a uniform projection over any of the User's
 * persisted record kinds (Entry, Emotional_Event, Relational_Memory, Insight, …).
 *
 * Projecting each concrete record kind into this shape (choosing its content/themes
 * and recency field) is the caller's concern; the retriever needs only these four
 * fields to rank, gate, and bound.
 */
export interface MemoryRecord {
  /**
   * Stable primary id of the underlying persisted record (e.g. `entry_id`,
   * `event_id`, `relation_id`). Used for citation/grounding and as the deterministic
   * tiebreak when two records score equally (R17.4, R17.7).
   */
  id: SupportingRecordId;
  /** Account binding; {@link MemoryRetriever.retrieve} draws only from records whose `user_id` matches the current User (R17.5). */
  user_id: string;
  /** Textual content/themes the semantic-similarity term compares against the current input (R17.2). */
  content: string;
  /** Optional theme tags that may contribute to the semantic match (R17.2). */
  themes?: string[];
  /** Recency timestamp — milliseconds since the Unix epoch; larger means more recent (R17.2). */
  timestamp: number;
}

/** A record paired with its Relevance_Criterion score (higher = more relevant). */
export interface ScoredRecord {
  record: MemoryRecord;
  /** Relevance_Criterion score combining semantic similarity and recency (R17.2). */
  relevance: number;
}

/**
 * Dependencies for building a {@link MemoryRetriever}.
 *
 * The single injected `similarity` scorer is reused both to build the
 * Relevance_Criterion (for ordering) and as the relevance gate (for selection),
 * keeping the retriever's behavior consistent and the model dependency mockable.
 */
export interface MemoryRetrieverDeps {
  /**
   * Mockable semantic-similarity scorer: how closely a record's content/themes match
   * the current input. Production wires this to the model/embeddings; tests inject a
   * deterministic stand-in. Must be deterministic for reproducible retrieval (R17.7).
   */
  similarity: SemanticSimilarityFn<MemoryRecord>;
  /** Optional overrides for the Relevance_Criterion combination (weights, recency half-life). */
  config?: Partial<RelevanceConfig>;
  /**
   * Minimum semantic similarity a record must strictly exceed to count as relevant to
   * the input (R17.8). Default 0: a record is relevant iff it has strictly positive
   * semantic similarity. Recency never, on its own, makes a record relevant.
   */
  relevanceThreshold?: number;
}

/** The Memory_Retriever surface (R17.1–R17.8). Build one with {@link createMemoryRetriever}. */
export interface MemoryRetriever {
  /**
   * Order `records` by the Relevance_Criterion, most-relevant first, with a stable
   * deterministic tiebreak by record id (R17.1, R17.2, R17.4). Pure: the input array
   * is not mutated and identical inputs yield an identical ordering (R17.7).
   */
  rank(input: string, records: readonly MemoryRecord[], now: number): ScoredRecord[];

  /**
   * Select the Retrieval_Set for `input`: the most-relevant records up to K, drawn
   * only from records whose `user_id` matches `userId` (R17.5), ordered by the
   * Relevance_Criterion, never exceeding K (R17.3), and empty when no record is
   * relevant (R17.8). Deterministic for identical input/memory/config (R17.7).
   */
  retrieve(
    input: string,
    records: readonly MemoryRecord[],
    userId: string,
    now: number,
    config: RetrievalConfig,
  ): MemoryRecord[];
}

/** Reads a {@link MemoryRecord}'s recency timestamp for the Relevance_Criterion. */
function recencyOf(record: MemoryRecord): number {
  return record.timestamp;
}

/**
 * Total, deterministic order over scored records: strictly higher relevance first,
 * ties broken by ascending record id. Independent of the records' incoming order, so
 * ranking is reproducible for identical inputs (R17.4, R17.7).
 */
function compareScored(a: ScoredRecord, b: ScoredRecord): number {
  if (b.relevance !== a.relevance) {
    return b.relevance - a.relevance; // higher relevance first
  }
  if (a.record.id < b.record.id) {
    return -1;
  }
  if (a.record.id > b.record.id) {
    return 1;
  }
  return 0;
}

/**
 * Resolve the effective Retrieval_Limit K from `config` into a safe, non-negative
 * slice bound (R17.3). A non-positive or NaN limit yields 0 (an empty Retrieval_Set);
 * a positive infinite limit is left unbounded; any other value is truncated to a
 * non-negative integer. This guards against `Array.prototype.slice`'s negative-index
 * behavior so the result can never silently exceed or wrap around K.
 */
function effectiveLimit(config: RetrievalConfig): number {
  const limit = config.retrieval_limit;
  if (Number.isNaN(limit)) {
    return 0;
  }
  if (limit === Infinity) {
    return Infinity;
  }
  return Math.max(0, Math.trunc(limit));
}

/**
 * Rank `records` by the Relevance_Criterion (R17.1, R17.2, R17.4).
 *
 * Returns a new array of {@link ScoredRecord}s ordered most-relevant first, ties
 * broken deterministically by record id. The input array is copied before sorting,
 * so it is never mutated. Pure and deterministic given a deterministic `criterion`.
 */
export function rankRecords(
  input: string,
  records: readonly MemoryRecord[],
  now: number,
  criterion: RelevanceCriterion<MemoryRecord>,
): ScoredRecord[] {
  const scored: ScoredRecord[] = records.map((record) => ({
    record,
    relevance: criterion.score(input, record, now),
  }));
  scored.sort(compareScored);
  return scored;
}

/**
 * Select the Retrieval_Set for `input` (R17.1, R17.3–R17.5, R17.7, R17.8).
 *
 * Steps, in order: (1) keep only records belonging to `userId` (R17.5); (2) keep only
 * those the `isRelevant` gate admits (R17.8); (3) order the survivors by the
 * Relevance_Criterion (R17.1, R17.4); (4) take the first K (R17.3). The result is the
 * most-relevant `min(K, relevant-count)` of the User's own records, ordered, never
 * exceeding K, and empty when nothing is relevant. Pure and deterministic.
 */
export function retrieveRecords(
  input: string,
  records: readonly MemoryRecord[],
  userId: string,
  now: number,
  config: RetrievalConfig,
  deps: {
    criterion: RelevanceCriterion<MemoryRecord>;
    isRelevant: (input: string, record: MemoryRecord) => boolean;
  },
): MemoryRecord[] {
  const own = records.filter(
    (record) => record.user_id === userId && deps.isRelevant(input, record),
  );
  const ranked = rankRecords(input, own, now, deps.criterion);
  const k = effectiveLimit(config);
  return ranked.slice(0, k).map((scored) => scored.record);
}

/**
 * Build a {@link MemoryRetriever} bound to a mockable semantic-similarity scorer and
 * (optionally) overridden Relevance_Criterion config and relevance threshold.
 *
 * The injected `similarity` scorer is reused twice: it backs the Relevance_Criterion
 * used to order records, and it backs the relevance gate (`similarity > threshold`)
 * used to decide which records are eligible for the Retrieval_Set (R17.8). The
 * returned retriever is stateless and pure — every call is a deterministic function
 * of its arguments and the injected, deterministic dependencies (R17.7).
 */
export function createMemoryRetriever(deps: MemoryRetrieverDeps): MemoryRetriever {
  const criterion = createRelevanceCriterion<MemoryRecord>({
    similarity: deps.similarity,
    recencyOf,
    config: deps.config,
  });
  const threshold = deps.relevanceThreshold ?? 0;
  const isRelevant = (input: string, record: MemoryRecord): boolean =>
    deps.similarity(input, record) > threshold;

  return {
    rank(input: string, records: readonly MemoryRecord[], now: number): ScoredRecord[] {
      return rankRecords(input, records, now, criterion);
    },
    retrieve(
      input: string,
      records: readonly MemoryRecord[],
      userId: string,
      now: number,
      config: RetrievalConfig,
    ): MemoryRecord[] {
      return retrieveRecords(input, records, userId, now, config, { criterion, isRelevant });
    },
  };
}
