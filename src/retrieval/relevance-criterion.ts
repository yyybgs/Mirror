/**
 * Relevance_Criterion — the pure, deterministic ranking score by which the
 * Memory_Retriever orders the User's persisted records for a given input (R17.2).
 *
 * The Relevance_Criterion ranks each record by a *combination* of two terms:
 *
 *  - a **semantic-similarity** term between the record's content/themes and the
 *    current input, and
 *  - the **recency** of the record.
 *
 * The semantic-similarity term is inherently fuzzy (it is, in production, backed
 * by the model/embeddings), so it is **injected** as a mockable scorer rather
 * than computed here. This keeps the *combination* function — the part that must
 * be provably correct and reproducible — a deterministic, side-effect-free
 * function of its inputs that can be property-tested in isolation from the model
 * (design: "Pure derivation/assembly, LLM only for content").
 *
 * Reproducibility (R17.2, ties to R17.7): given the same input, record, config,
 * and `now`, {@link RelevanceCriterion.score} returns the same number — provided
 * the injected similarity scorer is itself deterministic. Nothing here mutates
 * its inputs, performs I/O, or reads ambient state (e.g. `Date.now()`); the
 * caller supplies `now` explicitly so the recency term is reproducible.
 *
 * This module owns only the scoring of a single record. Ranking a list, bounding
 * the Retrieval_Set to K, and drawing only from the user's own records are the
 * responsibility of the Memory_Retriever (task 11.2).
 */

/**
 * A mockable semantic-similarity scorer: how closely a record's content/themes
 * match the current input. Production wires this to the model/embeddings; tests
 * inject a deterministic stand-in. Returning a value outside [0, 1] is tolerated
 * — {@link scoreRelevance} clamps it — but a deterministic function is required
 * for reproducible scores.
 */
export type SemanticSimilarityFn<R> = (input: string, record: R) => number;

/**
 * Reads a record's recency timestamp — milliseconds since the Unix epoch, where
 * a larger value means more recent. Records carry different time fields
 * (`recorded_at`, `created_at`, `generated_at`, `last_updated_at`), so the
 * concrete projection is supplied by the caller (the Memory_Retriever).
 */
export type RecencyFn<R> = (record: R) => number;

/**
 * Tunables for the combination of the similarity and recency terms.
 *
 * The two weights express how much each normalized term contributes to the final
 * score. They need not sum to 1, but defaulting them to a partition of 1 keeps
 * the resulting score within [0, 1] for easy reasoning.
 */
export interface RelevanceConfig {
  /** Weight applied to the (clamped) semantic-similarity term. Must be finite and >= 0. */
  similarityWeight: number;
  /** Weight applied to the recency term. Must be finite and >= 0. */
  recencyWeight: number;
  /**
   * Recency half-life in milliseconds: the age at which the recency term decays
   * to 0.5. Must be finite and > 0. Smaller values make the ranking favor recent
   * records more sharply.
   */
  recencyHalfLifeMs: number;
}

/**
 * Default combination: similarity dominates, recency breaks ties and gently
 * favors fresher memory, with a 30-day half-life. Weights partition 1 so the
 * score lands in [0, 1].
 */
export const DEFAULT_RELEVANCE_CONFIG: RelevanceConfig = {
  similarityWeight: 0.7,
  recencyWeight: 0.3,
  recencyHalfLifeMs: 30 * 24 * 60 * 60 * 1000, // 30 days
};

/**
 * The Relevance_Criterion: a deterministic per-record scorer (R17.2). Higher
 * scores are more relevant. Bind one with {@link createRelevanceCriterion}.
 */
export interface RelevanceCriterion<R> {
  /**
   * Score a single record against the current input at time `now`. Pure and
   * deterministic: identical (input, record, now) — under identical config and a
   * deterministic similarity scorer — yields an identical number.
   */
  score(input: string, record: R, now: number): number;
}

/** Natural log of 2, used for half-life exponential decay. */
const LN2 = Math.LN2;

/** Clamp a value into the inclusive [0, 1] range; map non-finite inputs to 0. */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

/**
 * The recency term in [0, 1]: 1 for a record recorded exactly at `now`, decaying
 * exponentially toward 0 as the record ages, reaching 0.5 at one half-life.
 *
 * Future-dated records (timestamp after `now`) and equal timestamps both yield 1
 * — age is floored at 0 — so a clock skew can never inflate a record above a
 * just-now record. Non-finite timestamps contribute no recency (0).
 */
export function recencyScore(timestamp: number, now: number, halfLifeMs: number): number {
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) {
    return 0;
  }
  if (!Number.isFinite(halfLifeMs) || halfLifeMs <= 0) {
    return 0;
  }
  const age = Math.max(0, now - timestamp);
  return Math.exp((-LN2 * age) / halfLifeMs);
}

/**
 * Combine a raw semantic-similarity value with a recency value into a single
 * relevance score, the pure heart of the Relevance_Criterion (R17.2).
 *
 * Both terms are clamped to [0, 1] before weighting, so an out-of-range
 * similarity from an injected scorer cannot distort the combination. The result
 * is the weighted sum `similarityWeight * sim + recencyWeight * recency`.
 * Deterministic and free of side effects.
 */
export function combineRelevance(
  similarity: number,
  recency: number,
  config: RelevanceConfig,
): number {
  const sim = clamp01(similarity);
  const rec = clamp01(recency);
  const wSim = Number.isFinite(config.similarityWeight) ? Math.max(0, config.similarityWeight) : 0;
  const wRec = Number.isFinite(config.recencyWeight) ? Math.max(0, config.recencyWeight) : 0;
  return wSim * sim + wRec * rec;
}

/**
 * Score one record's relevance to `input` at time `now` (R17.2).
 *
 * The semantic-similarity term comes from the injected, mockable `similarity`
 * scorer; the recency term is derived deterministically from the record's
 * timestamp (via `recencyOf`) and `now`. The two are combined per `config` by
 * {@link combineRelevance}. Pure and deterministic given a deterministic
 * `similarity` scorer.
 */
export function scoreRelevance<R>(
  input: string,
  record: R,
  now: number,
  deps: {
    similarity: SemanticSimilarityFn<R>;
    recencyOf: RecencyFn<R>;
    config: RelevanceConfig;
  },
): number {
  const similarity = deps.similarity(input, record);
  const recency = recencyScore(deps.recencyOf(record), now, deps.config.recencyHalfLifeMs);
  return combineRelevance(similarity, recency, deps.config);
}

/**
 * Build a {@link RelevanceCriterion} bound to a mockable semantic-similarity
 * scorer, a recency accessor, and (optionally) overridden config.
 *
 * Injecting `similarity` is what makes the criterion property-testable in
 * isolation from the model: tests pass a deterministic stand-in, production
 * passes the embedding-backed scorer. Any `config` fields omitted fall back to
 * {@link DEFAULT_RELEVANCE_CONFIG}. The returned criterion is pure: each
 * `score` call is a deterministic function of its arguments (and the injected,
 * deterministic dependencies) with no I/O or input mutation.
 */
export function createRelevanceCriterion<R>(deps: {
  similarity: SemanticSimilarityFn<R>;
  recencyOf: RecencyFn<R>;
  config?: Partial<RelevanceConfig>;
}): RelevanceCriterion<R> {
  const config: RelevanceConfig = { ...DEFAULT_RELEVANCE_CONFIG, ...deps.config };
  const { similarity, recencyOf } = deps;
  return {
    score(input: string, record: R, now: number): number {
      return scoreRelevance(input, record, now, { similarity, recencyOf, config });
    },
  };
}
