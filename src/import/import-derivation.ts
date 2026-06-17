/**
 * ImportDerivation — pure, deterministic derivation of import-provenance
 * Emotional_Event and Relational_Memory records from normalized chat messages
 * (R14.3, R14.4, R14.5, R14.12).
 *
 * When a Chat_Import is processed, each recognized Unified_Message is fed
 * through the same per-message derivation path a typed Entry would take, with
 * two import-specific rules:
 *
 *  - **Original timestamps (R14.3):** every derived Emotional_Event is stamped
 *    with the contributing message's ORIGINAL timestamp rather than the time of
 *    the import. Such events carry `provenance = "import"` and a
 *    `source_message_id` linking back to the message.
 *  - **Every participant (R14.4):** the messages of EVERY Import_Participant —
 *    both the User's own messages and those of other participants — are included
 *    in the emotional and relational analysis. The User is not privileged and
 *    other participants are not dropped: a participant is simply the `sender` of
 *    each successfully processed message.
 *  - **Relational memory per participant (R14.5):** each participant referenced
 *    by a successfully processed message has a Relational_Memory record created
 *    or updated via the {@link RelationalResolver}, matched by normalized name.
 *  - **Skip untimed messages (R14.12):** a message whose `original_timestamp` is
 *    missing or unparseable (null / non-finite) produces no event, touches no
 *    relational memory, and is counted as skipped.
 *
 * Per the design's "Pure derivation/assembly, LLM only for content" principle,
 * the emotional-content extractor is an INJECTABLE dependency (stubbed in tests,
 * LLM-backed in production); the surrounding record STRUCTURE — ids, account
 * binding, provenance, source linkage, and the original-timestamp `recorded_at`
 * — is assembled here deterministically. The same input always yields the same
 * result, so this module can be property-tested in isolation.
 */

import type {
  EmotionalEvent,
  RelationalMemory,
  UnifiedMessage,
} from "@/types/index";
import type { ExtractedEmotion } from "@/memory/event-deriver";
import { DEFAULT_EMOTION_LABEL, DEFAULT_VALENCE } from "@/memory/event-deriver";
import { apply, normalizePersonKey } from "@/memory/relational-resolver";

/**
 * The injectable emotional-content extractor for imported messages. Given a
 * Unified_Message it returns zero or more {@link ExtractedEmotion} items (a
 * message may express more than one distinct feeling). In production this is
 * backed by the LLM; in tests it is stubbed so the deterministic assembly can
 * be exercised in isolation.
 */
export type ImportEmotionExtractor = (message: UnifiedMessage) => ExtractedEmotion[];

/**
 * Generates the `event_id` for the `index`-th Emotional_Event derived from
 * `message`. Deterministic by default ({@link defaultImportEventId});
 * injectable so a caller can supply UUIDs or another id scheme.
 */
export type ImportEventIdGenerator = (message: UnifiedMessage, index: number) => string;

/**
 * Generates the `relation_id` minted when a participant's Relational_Memory is
 * first created. Deterministic by default ({@link defaultRelationId}); only
 * consumed on the "create" path (updates preserve the existing record's id).
 */
export type RelationIdGenerator = (personKey: string) => string;

/** Input to {@link deriveImportEvents}. */
export interface ImportDerivationInput {
  /** Account owner the derived records are bound to (R12.3). */
  userId: string;
  /** Normalized messages to derive from, in order (R14.1). */
  messages: UnifiedMessage[];
  /**
   * Relational_Memory records already persisted for this user. Defaults to an
   * empty set; the returned set is the result of applying every participant's
   * create-or-update against it.
   */
  existingRelations?: RelationalMemory[];
}

/** Optional id-generation overrides for {@link deriveImportEvents}. */
export interface ImportDerivationOptions {
  /** Custom event-id generator; defaults to {@link defaultImportEventId}. */
  eventId?: ImportEventIdGenerator;
  /** Custom relation-id generator; defaults to {@link defaultRelationId}. */
  relationId?: RelationIdGenerator;
}

/** The outcome of an import derivation (R14.3, R14.4, R14.5, R14.12). */
export interface ImportDerivationResult {
  /**
   * The import-provenance Emotional_Events derived from successfully processed
   * messages, in message order. Each carries `provenance = "import"`, a
   * `source_message_id`, and `recorded_at` equal to its source message's
   * original timestamp (R14.3).
   */
  events: EmotionalEvent[];
  /**
   * The Relational_Memory set after creating/updating one record per
   * participant among the successfully processed messages (R14.5). Contains no
   * duplicate `person_key`.
   */
  relationalMemories: RelationalMemory[];
  /** Count of messages skipped for a missing/unparseable timestamp (R14.12). */
  skipped: number;
}

/**
 * Default deterministic event-id scheme: the message's id followed by the
 * record's positional index. Distinct indices yield distinct ids for a given
 * message.
 */
export function defaultImportEventId(message: UnifiedMessage, index: number): string {
  return `${message.message_id}:${index}`;
}

/** Default deterministic relation-id scheme keyed on the normalized person key. */
export function defaultRelationId(personKey: string): string {
  return `rel-${personKey}`;
}

/**
 * Derive import-provenance Emotional_Events and per-participant
 * Relational_Memory records from a set of normalized chat messages (R14.3,
 * R14.4, R14.5, R14.12).
 *
 * Messages are processed in order. A message whose `original_timestamp` is
 * missing or unparseable (null or non-finite) is SKIPPED: it produces no event,
 * touches no relational memory, and increments the returned `skipped` count
 * (R14.12). For every successfully processed message:
 *
 *  - the injected `extractor` supplies the emotional content (sanitized to be
 *    non-null, exactly as text derivation does); at least one event is produced
 *    per processed message;
 *  - each event is assembled with `provenance = "import"`,
 *    `source_message_id = message.message_id`, `recorded_at =
 *    message.original_timestamp` (never the import time, R14.3), and is bound to
 *    `input.userId`;
 *  - the message's `sender` (an Import_Participant — User or other, R14.4) has
 *    its Relational_Memory created or updated via the RelationalResolver,
 *    merging the message's derived themes (R14.5).
 *
 * The function is pure and deterministic: identical input yields identical
 * output, with no I/O or LLM side effects.
 */
export function deriveImportEvents(
  input: ImportDerivationInput,
  extractor: ImportEmotionExtractor,
  options?: ImportDerivationOptions,
): ImportDerivationResult {
  const eventId = options?.eventId ?? defaultImportEventId;
  const relationId = options?.relationId ?? defaultRelationId;

  const events: EmotionalEvent[] = [];
  let relationalMemories: RelationalMemory[] = input.existingRelations
    ? [...input.existingRelations]
    : [];
  let skipped = 0;

  for (const message of input.messages) {
    const recordedAt = message.original_timestamp;

    // Skip messages with a missing/unparseable timestamp (R14.12).
    if (recordedAt === null || !Number.isFinite(recordedAt)) {
      skipped += 1;
      continue;
    }

    // Emotional content (LLM-stubbed); fall back to a neutral default so each
    // processed message yields at least one event.
    const extracted = extractor(message);
    const contents: ExtractedEmotion[] =
      Array.isArray(extracted) && extracted.length > 0 ? extracted : [defaultEmotion()];

    const themesForParticipant = new Set<string>();
    contents.forEach((raw, index) => {
      const emotion = sanitizeEmotion(raw);
      for (const theme of emotion.themes) {
        themesForParticipant.add(theme);
      }
      events.push({
        event_id: eventId(message, index),
        entry_id: "", // import-provenance events originate from a message, not an Entry
        user_id: input.userId,
        emotion,
        provenance: "import",
        source_message_id: message.message_id,
        recorded_at: recordedAt,
      });
    });

    // Create/update the participant's Relational_Memory (R14.4, R14.5). Every
    // sender — the User and other participants alike — is included.
    const personKey = normalizePersonKey(message.sender);
    relationalMemories = apply(
      {
        name: message.sender,
        relation_id: relationId(personKey),
        at: recordedAt,
        themes: [...themesForParticipant],
      },
      relationalMemories,
      input.userId,
    );
  }

  return { events, relationalMemories, skipped };
}

/** The neutral, non-null default emotional content used when none is extracted. */
function defaultEmotion(): ExtractedEmotion {
  return { label: DEFAULT_EMOTION_LABEL, valence: DEFAULT_VALENCE, themes: [] };
}

/**
 * Coerce possibly-missing/invalid extractor output into a non-null
 * Emotional_Event `emotion`: a non-empty label, a finite valence clamped to
 * [-1, 1], and a themes array (with blank theme tags dropped). Mirrors the
 * text-derivation sanitization so import and text events share the same shape.
 */
function sanitizeEmotion(raw: ExtractedEmotion | null | undefined): EmotionalEvent["emotion"] {
  const label =
    typeof raw?.label === "string" && raw.label.trim().length > 0
      ? raw.label
      : DEFAULT_EMOTION_LABEL;

  const valence = clampValence(raw?.valence);

  const themes = Array.isArray(raw?.themes)
    ? raw.themes.filter((theme) => typeof theme === "string" && theme.length > 0)
    : [];

  return { label, valence, themes };
}

/** Clamp a valence to [-1, 1]; non-finite input falls back to {@link DEFAULT_VALENCE}. */
function clampValence(valence: number | null | undefined): number {
  if (typeof valence !== "number" || !Number.isFinite(valence)) {
    return DEFAULT_VALENCE;
  }
  if (valence < -1) {
    return -1;
  }
  if (valence > 1) {
    return 1;
  }
  return valence;
}
