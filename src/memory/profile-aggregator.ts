/**
 * ProfileAggregator — pure, deterministic recomputation of the User_Profile's
 * recurring themes from accumulated memory records (R2.5).
 *
 * When a new Emotional_Event or Insight is persisted, the User_Profile is
 * updated so that every theme appearing in at least 3 accumulated records is
 * reflected as a recurring theme. This module isolates that aggregation as a
 * pure function (no I/O, no LLM side effects) so it can be property-tested in
 * isolation; the Memory_Store layer feeds it the current set of themed records
 * and writes the returned themes back onto `UserProfile.recurring_themes`.
 *
 * Counting semantics (R2.5):
 *  - A record "has" a theme if that theme appears in its `themes` list.
 *  - A theme counts AT MOST ONCE per record: duplicate theme tags within a
 *    single record are deduplicated before counting across records, so a record
 *    cannot inflate a theme's count on its own.
 *  - A theme qualifies as recurring iff the number of DISTINCT records that
 *    contain it is >= 3.
 */

/**
 * The minimal shape this aggregator needs from a memory record: the set of
 * theme tags it carries.
 *
 * This is intentionally structural rather than tied to a concrete record type
 * (Emotional_Event, Insight, etc.) — any accumulated record that exposes
 * `themes` can be aggregated. Emotional_Event records expose them at
 * `emotion.themes`; callers map their records to this shape before aggregating.
 */
export interface ThemedRecord {
  /** Theme tags carried by this record (may contain duplicates; deduped per record). */
  themes: string[];
}

/**
 * Inclusive minimum number of distinct records a theme must appear in to be
 * reflected as a recurring theme in the User_Profile (R2.5).
 */
export const RECURRING_THEME_THRESHOLD = 3;

/**
 * Recomputes the set of recurring themes across all accumulated `records`
 * (R2.5).
 *
 * Returns exactly the themes that appear in at least
 * {@link RECURRING_THEME_THRESHOLD} (3) distinct records — no theme below the
 * threshold is included and no theme at or above it is omitted. Each record
 * contributes at most once to any theme's count (themes are deduplicated within
 * a record before counting across records).
 *
 * The result is deterministic for the same input: themes are returned sorted in
 * ascending Unicode code-point order with no duplicates.
 */
export function recomputeRecurringThemes(records: ThemedRecord[]): string[] {
  // Count the number of DISTINCT records each theme appears in.
  const recordCountByTheme = new Map<string, number>();

  for (const record of records) {
    // Dedupe themes within this single record so it counts at most once per
    // theme (R2.5).
    const distinctThemes = new Set(record.themes);
    for (const theme of distinctThemes) {
      recordCountByTheme.set(theme, (recordCountByTheme.get(theme) ?? 0) + 1);
    }
  }

  const recurring: string[] = [];
  for (const [theme, count] of recordCountByTheme) {
    if (count >= RECURRING_THEME_THRESHOLD) {
      recurring.push(theme);
    }
  }

  // Deterministic ordering: ascending Unicode code-point order.
  recurring.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return recurring;
}
