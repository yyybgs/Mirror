/**
 * InsightEligibility — pure, deterministic gate for Insight generation (R4.1, R4.6).
 *
 * The Insight_Generator may only run when the user's accumulated memory exhibits
 * a recurring pattern: some recurring theme, emotional state, or referenced person
 * shared by at least 3 memory records (R4.1). When no pattern reaches that
 * threshold, generation is suppressed (R4.6). This module isolates that decision
 * as side-effect-free logic so it can be property-tested independently of the LLM
 * and storage layers.
 *
 * `ThemedRecord` is the minimal projection of a memory record needed to evaluate
 * eligibility: a stable id plus the theme tags, emotional state, and referenced
 * person key it exhibits. The same shape feeds the ProfileAggregator.
 */

/** The number of distinct records that must share a pattern for it to count (R4.1). */
export const INSIGHT_PATTERN_THRESHOLD = 3;

/**
 * The pattern-bearing projection of a single memory record. A record may carry
 * any number of theme tags, at most one emotional state, and at most one
 * referenced person; absent dimensions are simply omitted.
 */
export interface ThemedRecord {
  /** Stable identifier of the underlying memory record (used as a Supporting_Record_Id). */
  record_id: string;
  /** Recurring theme tags exhibited by the record (R2.5, R4.1). */
  themes: string[];
  /** Characteristic emotional state label, when the record carries one (R4.1). */
  emotional_state?: string;
  /** Normalized key of a referenced person, when the record references one (R2.4, R4.1). */
  person_key?: string;
}

/**
 * A candidate pattern a set of records may share: a recurring theme, an emotional
 * state, or a referenced person. `value` is the shared key for that dimension.
 */
export type PatternKey =
  | { kind: "theme"; value: string }
  | { kind: "state"; value: string }
  | { kind: "person"; value: string };

/**
 * The distinct pattern keys a single record exhibits. Themes are de-duplicated
 * within the record so a theme listed twice still counts as one record toward a
 * pattern's record count.
 */
function patternsOf(record: ThemedRecord): PatternKey[] {
  const patterns: PatternKey[] = [];
  const seenThemes = new Set<string>();
  for (const theme of record.themes) {
    if (!seenThemes.has(theme)) {
      seenThemes.add(theme);
      patterns.push({ kind: "theme", value: theme });
    }
  }
  if (record.emotional_state !== undefined) {
    patterns.push({ kind: "state", value: record.emotional_state });
  }
  if (record.person_key !== undefined) {
    patterns.push({ kind: "person", value: record.person_key });
  }
  return patterns;
}

/** A stable string identity for a PatternKey, used for counting distinct patterns. */
function patternId(pattern: PatternKey): string {
  return `${pattern.kind}\u0000${pattern.value}`;
}

/** True iff the record exhibits the given pattern. */
function exhibits(record: ThemedRecord, pattern: PatternKey): boolean {
  switch (pattern.kind) {
    case "theme":
      return record.themes.includes(pattern.value);
    case "state":
      return record.emotional_state === pattern.value;
    case "person":
      return record.person_key === pattern.value;
  }
}

/**
 * Count, for every candidate pattern, the number of distinct records that exhibit
 * it. Each record contributes at most once to a given pattern.
 */
function countByPattern(records: ThemedRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    for (const pattern of patternsOf(record)) {
      const id = patternId(pattern);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Eligible iff some theme, emotional state, or referenced person is shared by at
 * least `INSIGHT_PATTERN_THRESHOLD` (3) distinct records (R4.1); otherwise not
 * eligible, which suppresses Insight generation (R4.6). Pure and deterministic.
 */
export function isEligible(records: ThemedRecord[]): boolean {
  for (const count of countByPattern(records).values()) {
    if (count >= INSIGHT_PATTERN_THRESHOLD) {
      return true;
    }
  }
  return false;
}

/**
 * The ids of the records that exhibit the given pattern, in input order with
 * duplicates removed (R4.2, R4.5). For an eligible pattern this is the set of
 * (≥3) records that justify the Insight. Returns `[]` when no record exhibits
 * the pattern. Pure and deterministic.
 */
export function supportingRecords(
  records: ThemedRecord[],
  pattern: PatternKey,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (exhibits(record, pattern) && !seen.has(record.record_id)) {
      seen.add(record.record_id);
      ids.push(record.record_id);
    }
  }
  return ids;
}

/**
 * All candidate patterns that reach the eligibility threshold, each paired with
 * its supporting record ids. Useful to the Insight_Generator for selecting which
 * pattern(s) to describe; ordered deterministically by first appearance.
 */
export function eligiblePatterns(
  records: ThemedRecord[],
): Array<{ pattern: PatternKey; supporting: string[] }> {
  const counts = countByPattern(records);
  const result: Array<{ pattern: PatternKey; supporting: string[] }> = [];
  const emitted = new Set<string>();
  for (const record of records) {
    for (const pattern of patternsOf(record)) {
      const id = patternId(pattern);
      if (emitted.has(id)) {
        continue;
      }
      if ((counts.get(id) ?? 0) >= INSIGHT_PATTERN_THRESHOLD) {
        emitted.add(id);
        result.push({ pattern, supporting: supportingRecords(records, pattern) });
      }
    }
  }
  return result;
}
