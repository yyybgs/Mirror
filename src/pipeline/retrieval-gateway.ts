/**
 * Retrieval_Gateway — THE single prior-memory mechanism (R17.6).
 *
 * Requirement 17, criterion 6 mandates that the Memory_Retriever be the *single*
 * mechanism by which the Conversation_Engine, the Insight_Generator, the
 * Deliberation_Support, and the Proactive_Care obtain prior-memory context. This
 * module is the wiring that enforces that mandate in code: it is the one and only
 * façade those four consumers call to obtain prior memory, and it funnels every
 * such request through a single {@link MemoryRetriever.retrieve} call.
 *
 * ──────────────────────────────────────────────────────────────────────────────
 *  CONSUMER CONTRACT (R17.6) — READ BEFORE WIRING A CONSUMER
 * ──────────────────────────────────────────────────────────────────────────────
 *  The Conversation_Engine, Insight_Generator, Deliberation_Support, and
 *  Proactive_Care MUST obtain prior memory ONLY via this gateway. No consumer may
 *  read the Memory_Store (the {@link MemorySnapshot}) directly for prior-memory
 *  context, build its own Retrieval_Set, or call {@link MemoryRetriever.retrieve}
 *  itself. Each consumer receives its Retrieval_Set as `MemoryRecord[]` produced
 *  here and uses it as-is:
 *    - Conversation_Engine  → {@link RetrievalGateway.retrieveForConversation}
 *    - Insight_Generator    → {@link RetrievalGateway.retrieveForInsight}
 *    - Deliberation_Support → {@link RetrievalGateway.retrieveForDeliberation}
 *    - Proactive_Care       → {@link RetrievalGateway.retrieveForProactiveCare}
 *  All four per-consumer methods are thin aliases that funnel into the SAME
 *  {@link RetrievalGateway.retrieveFor} call, so there is exactly one retrieval
 *  path and one projection shared by every consumer.
 * ──────────────────────────────────────────────────────────────────────────────
 *
 * Responsibilities:
 *  - Load the current User's {@link MemorySnapshot} from the injected snapshot
 *    source (the Memory_Store seam) — the consumers never touch the store.
 *  - Project that snapshot into the uniform {@link MemoryRecord}[] the retriever
 *    ranks, via the single shared {@link projectSnapshotToRecords} (so every
 *    consumer sees the same projection of the same records).
 *  - Delegate selection to the injected {@link MemoryRetriever} with the
 *    configured {@link RetrievalConfig}, drawing only from the User's own records
 *    (R17.5) — `retrieve` itself re-filters by `user_id` as a defense in depth.
 *
 * Purity: the gateway adds no ranking, gating, or bounding of its own — all of
 * that lives in the (injected, deterministic) Memory_Retriever (R17.1–R17.8). The
 * gateway only loads, projects, and delegates. Given a deterministic snapshot
 * source and retriever, identical (input, userId, now) yields an identical
 * Retrieval_Set (R17.7).
 */

import type { MemoryRecord, MemoryRetriever } from "@/retrieval/memory-retriever";
import type {
  EmotionalEvent,
  Entry,
  Insight,
  MemorySnapshot,
  RelationalMemory,
  RetrievalConfig,
} from "@/types/index";

/**
 * The Memory_Store seam: loads the complete, account-bound {@link MemorySnapshot}
 * for a User (R2.2, R12.3). Injected so the gateway never imports a concrete store
 * and so tests can supply a fixed snapshot. Synchronous to keep
 * {@link RetrievalGateway.retrieveFor} a pure, deterministic function of its
 * inputs and the injected dependencies (R17.7).
 */
export type SnapshotSource = (userId: string) => MemorySnapshot;

/** Dependencies for building a {@link RetrievalGateway}. */
export interface RetrievalGatewayDeps {
  /**
   * The single {@link MemoryRetriever} (with its injected similarity scorer) that
   * performs ranking, relevance gating, and bounding. The gateway delegates ALL
   * selection to this one retriever (R17.6).
   */
  retriever: MemoryRetriever;
  /** Loads the User's own persisted memory; the consumers never read it directly (R17.5). */
  loadSnapshot: SnapshotSource;
  /** The Retrieval_Limit (K) configuration applied to every retrieval (R17.3). */
  config: RetrievalConfig;
}

/**
 * The single prior-memory façade (R17.6). Every consumer obtains its Retrieval_Set
 * through one of these methods; all of them funnel through {@link retrieveFor}.
 * Build one with {@link createRetrievalGateway}.
 */
export interface RetrievalGateway {
  /**
   * THE single retrieval path: load the User's snapshot, project it into the
   * shared {@link MemoryRecord} shape, and select the Retrieval_Set via the
   * injected Memory_Retriever and configured Retrieval_Limit (R17.1, R17.3–R17.8).
   * Returns the most-relevant `min(K, relevant-count)` of the User's own records,
   * ordered by the Relevance_Criterion, empty when nothing is relevant (R17.8).
   */
  retrieveFor(input: string, userId: string, now: number): MemoryRecord[];

  /** Conversation_Engine's prior-memory access (R3.2, R17.6) — funnels into {@link retrieveFor}. */
  retrieveForConversation(input: string, userId: string, now: number): MemoryRecord[];
  /** Insight_Generator's prior-memory access (R4, R17.6) — funnels into {@link retrieveFor}. */
  retrieveForInsight(input: string, userId: string, now: number): MemoryRecord[];
  /** Deliberation_Support's prior-memory access (R16, R17.6) — funnels into {@link retrieveFor}. */
  retrieveForDeliberation(input: string, userId: string, now: number): MemoryRecord[];
  /** Proactive_Care's prior-memory access (R6, R17.6) — funnels into {@link retrieveFor}. */
  retrieveForProactiveCare(input: string, userId: string, now: number): MemoryRecord[];
}

/** Join non-empty parts into a single content string for similarity matching. */
function joinContent(parts: ReadonlyArray<string | undefined>): string {
  return parts
    .map((part) => part?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join(" — ");
}

/** Project an {@link Entry} into a {@link MemoryRecord} (content = the raw text, R1.2). */
function fromEntry(entry: Entry): MemoryRecord {
  return {
    id: entry.entry_id,
    user_id: entry.user_id,
    content: entry.text,
    timestamp: entry.created_at,
  };
}

/**
 * Project an {@link EmotionalEvent} into a {@link MemoryRecord}: content combines
 * the emotion label and (when present) the scene; themes come from the event's
 * emotional themes; recency is the event's `recorded_at` (R2.3, R13.3, R14.3).
 */
function fromEmotionalEvent(event: EmotionalEvent): MemoryRecord {
  return {
    id: event.event_id,
    user_id: event.user_id,
    content: joinContent([event.emotion.label, event.scene]),
    themes: event.emotion.themes,
    timestamp: event.recorded_at,
  };
}

/**
 * Project a {@link RelationalMemory} into a {@link MemoryRecord}: content is the
 * person's display name enriched with their recurring themes; themes carry those
 * same theme tags; recency is the last contributing Entry's time (R2.4, R2.6).
 */
function fromRelationalMemory(relation: RelationalMemory): MemoryRecord {
  return {
    id: relation.relation_id,
    user_id: relation.user_id,
    content: joinContent([relation.display_name, ...relation.themes]),
    themes: relation.themes,
    timestamp: relation.last_updated_at,
  };
}

/**
 * Project an {@link Insight} into a {@link MemoryRecord}: content is the
 * observation text, the pattern key is carried as a theme tag, and recency is the
 * generation time (R4.3, R4.5).
 */
function fromInsight(insight: Insight): MemoryRecord {
  return {
    id: insight.insight_id,
    user_id: insight.user_id,
    content: insight.description,
    themes: [insight.pattern_key],
    timestamp: insight.generated_at,
  };
}

/**
 * Project a User's {@link MemorySnapshot} into the uniform {@link MemoryRecord}[]
 * the Memory_Retriever ranks — the SINGLE projection every consumer shares (R17.6).
 *
 * Maps the four prior-memory record kinds — Entries, Emotional_Events,
 * Relational_Memories, and Insights — into the retriever's `{ id, user_id,
 * content, themes, timestamp }` shape, choosing each kind's content/themes and
 * recency field sensibly (see the per-kind helpers). Only records belonging to
 * `userId` are projected, so the Retrieval_Set can be drawn solely from the
 * current User's own memory (R17.5). Pure and deterministic: inputs are not
 * mutated and identical snapshots yield identical records in a stable order
 * (entries, then events, then relational memories, then insights).
 */
export function projectSnapshotToRecords(
  snapshot: MemorySnapshot,
  userId: string,
): MemoryRecord[] {
  const records: MemoryRecord[] = [
    ...snapshot.entries.map(fromEntry),
    ...snapshot.emotionalEvents.map(fromEmotionalEvent),
    ...snapshot.relationalMemories.map(fromRelationalMemory),
    ...snapshot.insights.map(fromInsight),
  ];
  return records.filter((record) => record.user_id === userId);
}

/**
 * Build the single {@link RetrievalGateway} (R17.6).
 *
 * The returned gateway is the one façade the Conversation_Engine,
 * Insight_Generator, Deliberation_Support, and Proactive_Care use to obtain prior
 * memory. Its four per-consumer methods are aliases that all delegate to the same
 * {@link RetrievalGateway.retrieveFor} — one snapshot load, one shared projection
 * ({@link projectSnapshotToRecords}), and one {@link MemoryRetriever.retrieve}
 * call with the configured {@link RetrievalConfig}. No consumer-specific ranking
 * or store access exists, so the single-mechanism guarantee holds by construction.
 */
export function createRetrievalGateway(deps: RetrievalGatewayDeps): RetrievalGateway {
  const { retriever, loadSnapshot, config } = deps;

  const retrieveFor = (input: string, userId: string, now: number): MemoryRecord[] => {
    // 1. Load the User's own memory from the store seam — consumers never do this.
    const snapshot = loadSnapshot(userId);
    // 2. Project it into the uniform shape via the single shared projection (R17.5).
    const records = projectSnapshotToRecords(snapshot, userId);
    // 3. Delegate ALL selection to the one Memory_Retriever (R17.1, R17.3–R17.8).
    return retriever.retrieve(input, records, userId, now, config);
  };

  return {
    retrieveFor,
    retrieveForConversation: retrieveFor,
    retrieveForInsight: retrieveFor,
    retrieveForDeliberation: retrieveFor,
    retrieveForProactiveCare: retrieveFor,
  };
}
