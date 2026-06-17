/**
 * ReviewView — pure, deterministic projections backing the self-awareness
 * review & visualization view (R7.1-R7.4, R5.2).
 *
 * When the User opens the review view, Mirror shows three things, all derived
 * deterministically from the user's persisted memory:
 *  - an Emotion_Trajectory: the user's Emotional_Event records ordered by time,
 *    with an empty-state flag when there is no history yet (R7.1, R7.4);
 *  - an Insights timeline: the user's Insight records ordered by generation time
 *    (R7.2); and
 *  - for a selected Insight, the supporting memory records resolved from its
 *    `supporting_record_ids` so the User can review the evidence behind it
 *    (R7.3, R5.2).
 *
 * Every function here is a pure projection over already-loaded records: no I/O,
 * no LLM, no mutation of its inputs. Ordering is a STABLE sort with a total,
 * deterministic tiebreaker (record id) so the same memory always renders in the
 * same order, regardless of the input array's incoming order or the engine's
 * native sort stability. Citation resolution is performed in code against the
 * user's persisted records; ids that do not resolve are simply omitted (the
 * same drop-unresolved discipline the Citation_Verifier applies, R19.2).
 */

import type {
  EmotionalEvent,
  Entry,
  Insight,
  MemorySnapshot,
  RelationalMemory,
  SupportingRecordId,
} from "@/types/index";

/**
 * The Emotion_Trajectory projection (R7.1, R7.4): the user's Emotional_Event
 * records ordered ascending by recorded time, plus an empty-state flag.
 */
export interface Trajectory {
  /**
   * The Emotional_Event records ordered ascending by `recorded_at`, with a
   * deterministic tiebreak on `event_id` (R7.1). Empty when the user has no
   * Emotional_Event records.
   */
  points: EmotionalEvent[];
  /**
   * True iff the user has NO persisted Emotional_Event records, signalling the
   * "no history available yet" message (R7.4).
   */
  empty: boolean;
}

/**
 * A supporting memory record resolved from an Insight's `supporting_record_ids`
 * (R7.3, R5.2). The `kind` discriminates which memory record type the cited id
 * resolved to so the review view can render each appropriately.
 */
export type SupportingRecord =
  | { kind: "entry"; id: string; record: Entry }
  | { kind: "emotional_event"; id: string; record: EmotionalEvent }
  | { kind: "relational_memory"; id: string; record: RelationalMemory }
  | { kind: "insight"; id: string; record: Insight };

/**
 * Build the Emotion_Trajectory from the user's Emotional_Event records (R7.1,
 * R7.4).
 *
 * Returns the events ordered ascending by `recorded_at` (oldest first), with a
 * total, deterministic tiebreak on `event_id` so events sharing a timestamp
 * still order reproducibly. The input array is never mutated. The `empty` flag
 * is true exactly when there are no events, driving the "no history available
 * yet" message (R7.4).
 */
export function trajectory(events: readonly EmotionalEvent[]): Trajectory {
  const points = [...events].sort(
    (a, b) => compareNumeric(a.recorded_at, b.recorded_at) || compareText(a.event_id, b.event_id),
  );
  return { points, empty: points.length === 0 };
}

/**
 * Build the Insights timeline from the user's Insight records (R7.2).
 *
 * Returns the insights ordered ascending by `generated_at` (oldest first), with
 * a total, deterministic tiebreak on `insight_id` so insights sharing a
 * generation time still order reproducibly. The input array is never mutated.
 */
export function insightsTimeline(insights: readonly Insight[]): Insight[] {
  return [...insights].sort(
    (a, b) =>
      compareNumeric(a.generated_at, b.generated_at) || compareText(a.insight_id, b.insight_id),
  );
}

/**
 * Resolve an Insight's `supporting_record_ids` to the actual memory records
 * available for the User to review (R7.3, R5.2).
 *
 * Each cited id is resolved, in code, against the user's persisted records in
 * `snapshot` (Entries, Emotional_Events, Relational_Memories, and Insights).
 * Resolved records are returned in the order the ids appear on the Insight, with
 * duplicate ids collapsed to a single entry. Ids that do not resolve to any
 * persisted record are simply omitted — never fabricated — so the review view
 * only ever shows real evidence (R19.2). Deterministic and side-effect free.
 */
export function supporting(insight: Insight, snapshot: MemorySnapshot): SupportingRecord[] {
  const index = buildRecordIndex(snapshot);
  const resolved: SupportingRecord[] = [];
  const seen = new Set<SupportingRecordId>();

  for (const id of insight.supporting_record_ids) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const match = index.get(id);
    if (match !== undefined) {
      resolved.push(match);
    }
  }

  return resolved;
}

/**
 * Index every id-bearing memory record in the snapshot by its primary-key id so
 * a cited Supporting_Record_Id can be resolved in O(1).
 *
 * Each record type uses a distinct primary-key field; the index keys on those
 * ids. If two record types ever shared an id string, first-inserted wins in the
 * fixed type order below, keeping resolution deterministic.
 */
function buildRecordIndex(snapshot: MemorySnapshot): Map<string, SupportingRecord> {
  const index = new Map<string, SupportingRecord>();

  for (const record of snapshot.entries) {
    addToIndex(index, record.entry_id, { kind: "entry", id: record.entry_id, record });
  }
  for (const record of snapshot.emotionalEvents) {
    addToIndex(index, record.event_id, {
      kind: "emotional_event",
      id: record.event_id,
      record,
    });
  }
  for (const record of snapshot.relationalMemories) {
    addToIndex(index, record.relation_id, {
      kind: "relational_memory",
      id: record.relation_id,
      record,
    });
  }
  for (const record of snapshot.insights) {
    addToIndex(index, record.insight_id, { kind: "insight", id: record.insight_id, record });
  }

  return index;
}

/** Insert into the index without clobbering an already-resolved id (first wins). */
function addToIndex(
  index: Map<string, SupportingRecord>,
  id: string,
  record: SupportingRecord,
): void {
  if (!index.has(id)) {
    index.set(id, record);
  }
}

/** Total ascending comparison of two timestamps; NaN-safe and deterministic. */
function compareNumeric(a: number, b: number): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/** Total ascending comparison of two ids by Unicode code-point order. */
function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}
