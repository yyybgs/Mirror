/**
 * EventDeriver — pure, deterministic assembly of Emotional_Event records from a
 * persisted Entry (R2.3, R2.6).
 *
 * When an Entry is persisted, Mirror derives AT LEAST ONE Emotional_Event from
 * it, each record carrying the emotional content extracted from the Entry and
 * stamped with the time at which the Entry was recorded (R2.3). Every memory
 * record is associated with the underlying Entry's recorded time (R2.6).
 *
 * Per the design's "Pure derivation/assembly, LLM only for content" principle,
 * the LLM only ever supplies fuzzy *content* (the emotional label/valence/themes);
 * the *structure* of the record (its id, account binding, provenance, and the
 * `recorded_at` timestamp) is assembled by this deterministic code. The
 * emotional-content extractor is therefore an INJECTABLE dependency so it can be
 * stubbed/mocked, letting this assembly be property-tested in isolation.
 *
 * Guarantees of {@link deriveEmotionalEvents} (text-provenance derivation):
 *  - At least one Emotional_Event is produced for every Entry, even when the
 *    extractor yields nothing (a neutral, non-null default is synthesized).
 *  - Every produced event carries non-null emotional content: `emotion.label`
 *    is always a non-empty string, `emotion.valence` is a finite number clamped
 *    to [-1, 1], and `emotion.themes` is always an array.
 *  - Every produced event's `recorded_at` equals the Entry's `created_at`
 *    (R2.3, R2.6), `provenance` is "text", and the record is bound to the
 *    Entry's `user_id` and `entry_id`.
 */

import type { Entry, EmotionalEvent } from "@/types/index";

/**
 * The emotional content the extractor reports for an Entry. This is the fuzzy,
 * LLM-supplied portion of an Emotional_Event (R2.3); the surrounding record
 * structure is assembled deterministically by {@link deriveEmotionalEvents}.
 */
export interface ExtractedEmotion {
  /** Emotional state label, e.g. "anxious", "relieved". */
  label: string;
  /** Valence in [-1, 1] for trajectory plotting (R7.1); clamped on assembly. */
  valence: number;
  /** Theme tags feeding profile/insight aggregation (R2.5, R4.1). */
  themes: string[];
}

/**
 * The injectable emotional-content extractor. Given an Entry it returns zero or
 * more {@link ExtractedEmotion} items (an Entry may express more than one
 * distinct feeling). In production this is backed by the LLM; in tests it is
 * stubbed so the deterministic assembly can be exercised in isolation.
 */
export type EmotionalContentExtractor = (entry: Entry) => ExtractedEmotion[];

/**
 * Generates the `event_id` for the `index`-th Emotional_Event derived from
 * `entry`. Deterministic by default ({@link defaultEventId}); injectable so a
 * caller can supply UUIDs or another id scheme.
 */
export type EventIdGenerator = (entry: Entry, index: number) => string;

/** Label used when the extractor supplies no usable emotional content. */
export const DEFAULT_EMOTION_LABEL = "unspecified";

/** Neutral valence used for the default/fallback emotional content. */
export const DEFAULT_VALENCE = 0;

/** Optional overrides for {@link deriveEmotionalEvents}. */
export interface DeriveOptions {
  /** Custom event-id generator; defaults to {@link defaultEventId}. */
  eventId?: EventIdGenerator;
}

/**
 * Default deterministic event-id scheme: the Entry's id followed by the record's
 * positional index. Distinct indices yield distinct ids for a given Entry.
 */
export function defaultEventId(entry: Entry, index: number): string {
  return `${entry.entry_id}:${index}`;
}

/**
 * Derive the text-provenance Emotional_Event records for a persisted Entry
 * (R2.3, R2.6).
 *
 * The injected `extractor` supplies the emotional content; this function
 * assembles the surrounding record structure deterministically. It ALWAYS
 * returns at least one Emotional_Event: when the extractor yields no usable
 * content, a single neutral, non-null default event is synthesized so the R2.3
 * "at least one Emotional_Event per Entry" guarantee holds unconditionally.
 *
 * Every returned event has `provenance: "text"`, is bound to the Entry's
 * `user_id`/`entry_id`, and has `recorded_at` equal to the Entry's `created_at`
 * (R2.3, R2.6). Emotional content is sanitized to be non-null: a blank label
 * falls back to {@link DEFAULT_EMOTION_LABEL}, a non-finite valence falls back
 * to {@link DEFAULT_VALENCE} and is clamped to [-1, 1], and themes are coerced
 * to an array.
 */
export function deriveEmotionalEvents(
  entry: Entry,
  extractor: EmotionalContentExtractor,
  options?: DeriveOptions,
): EmotionalEvent[] {
  const eventId = options?.eventId ?? defaultEventId;

  const extracted = extractor(entry);
  const contents: ExtractedEmotion[] =
    Array.isArray(extracted) && extracted.length > 0
      ? extracted
      : [defaultEmotion()];

  return contents.map((raw, index) => ({
    event_id: eventId(entry, index),
    entry_id: entry.entry_id,
    user_id: entry.user_id,
    emotion: sanitizeEmotion(raw),
    provenance: "text",
    recorded_at: entry.created_at,
  }));
}

/** The neutral, non-null default emotional content used when none is extracted. */
function defaultEmotion(): ExtractedEmotion {
  return { label: DEFAULT_EMOTION_LABEL, valence: DEFAULT_VALENCE, themes: [] };
}

/**
 * Coerce possibly-missing/invalid extractor output into a non-null
 * Emotional_Event `emotion`: a non-empty label, a finite valence clamped to
 * [-1, 1], and a themes array (with blank theme tags dropped).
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
