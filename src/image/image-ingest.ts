/**
 * ImageIngest — folds per-image Vision_Analyzer results into an Entry's memory
 * records, with strict attachment-set validation and per-image failure
 * isolation (R13.2, R13.3, R13.4, R13.9).
 *
 * When an Entry carries one or more Image_Attachments, three rules govern how
 * the images become memory:
 *
 *  1. **Store-unchanged rejection of invalid sets (R13.2).** Before anything is
 *     derived, the attachment set is checked by the
 *     {@link "@/image/image-validator".validate ImageAttachmentValidator}. If
 *     it does not validate (more than 9 images, an oversize image, or an
 *     unaccepted format), ingest returns a typed rejection carrying the
 *     validator's message and violations and folds NOTHING — the caller leaves
 *     the Memory_Store unchanged.
 *  2. **Folding successful analyses (R13.3, R13.4).** For every image whose
 *     analysis succeeds, ingest produces at least one image-provenance
 *     Emotional_Event — `provenance: "image"`,
 *     `source_attachment_id` = the attachment's id, `recorded_at` =
 *     the Entry's recorded time (`entry.created_at`, R13.4) — carrying the
 *     analyzer's emotional content and scene description (R13.3).
 *  3. **Per-image failure isolation (R13.9).** A single image's failure NEVER
 *     aborts the other images or the Entry's text-derived events. A failed image
 *     is flagged `processed: false` with `unprocessed_reason` set to the failure
 *     reason; the text-derived events and every other image are folded exactly
 *     as if the failure had not occurred.
 *
 * Following the design's "deterministic shell around a non-deterministic core"
 * principle, the fuzzy multimodal step (the {@link VisionResult} per image) is
 * INJECTED — either pre-computed via {@link ingestImageEntry} or produced by an
 * injected analyzer via {@link analyzeAndIngestImageEntry}. Given the injected
 * results, {@link ingestImageEntry} is pure and deterministic: identical input
 * yields identical output, with no I/O, timers, or LLM side effects, so it can
 * be property-tested in isolation.
 */

import {
  validate,
  type CandidateImageAttachment,
  type ImageValidationViolation,
} from "@/image/image-validator";
import type {
  Entry,
  EmotionalEvent,
  ImageAttachment,
} from "@/types/index";
import type {
  VisionFailureReason,
  VisionResult,
} from "@/vision/vision-analyzer";

/** Neutral valence used when a folded analysis carries no usable valence. */
export const DEFAULT_VALENCE = 0;

/** Emotion label used when a folded analysis carries no usable label. */
export const DEFAULT_EMOTION_LABEL = "unspecified";

/**
 * Generates the `event_id` for an image-provenance Emotional_Event derived from
 * `attachment` (the `index`-th event folded from that image). Deterministic by
 * default ({@link defaultImageEventId}); injectable so a caller can supply
 * UUIDs or another id scheme.
 */
export type ImageEventIdGenerator = (
  entry: Entry,
  attachment: ImageAttachment,
  index: number,
) => string;

/**
 * Per-image lookup of the injected analysis result, keyed by `attachment_id`.
 * An attachment with no entry in the map is treated as an `analysis_failed`
 * failure so that a missing result is isolated exactly like a returned failure
 * (R13.9).
 */
export type VisionResultsByAttachment = ReadonlyMap<string, VisionResult>;

/** A single image that could not be processed, with its classified reason (R13.9). */
export interface ImageIngestFailure {
  /** The Image_Attachment that was not processed. */
  attachment_id: string;
  /** Why it was not processed: timeout, corrupt bytes, or other failure. */
  reason: VisionFailureReason;
}

/** Input to {@link ingestImageEntry}. */
export interface ImageIngestInput {
  /** The persisted Entry the images belong to; supplies `created_at` (R13.4). */
  entry: Entry;
  /** The Entry's Image_Attachments (the set under validation, R13.2). */
  attachments: readonly ImageAttachment[];
  /**
   * The Entry's text-derived Emotional_Events. Returned UNCHANGED regardless of
   * any image outcome (R13.9).
   */
  textEvents: readonly EmotionalEvent[];
  /** The injected per-image analysis results, keyed by `attachment_id`. */
  results: VisionResultsByAttachment;
}

/** Optional id-generation overrides for {@link ingestImageEntry}. */
export interface ImageIngestOptions {
  /** Custom image-event-id generator; defaults to {@link defaultImageEventId}. */
  eventId?: ImageEventIdGenerator;
}

/**
 * A typed rejection of an invalid attachment set (R13.2). The caller persists
 * nothing and leaves the Memory_Store unchanged.
 */
export interface ImageIngestRejection {
  ok: false;
  /** Message naming the count limit, the size limit, and the accepted formats. */
  message: string;
  /** Every violated validator constraint. */
  violations: ImageValidationViolation[];
}

/**
 * A successful ingest of a valid attachment set (R13.3, R13.4, R13.9). Carries
 * the unchanged text events, the folded image events, the attachments with
 * their `processed` flags applied, and the list of per-image failures.
 */
export interface ImageIngestSuccess {
  ok: true;
  /** The Entry's text-derived events, returned UNCHANGED (R13.9). */
  textEvents: EmotionalEvent[];
  /** The image-provenance Emotional_Events folded from successful analyses (R13.3). */
  imageEvents: EmotionalEvent[];
  /**
   * The attachments with `processed`/`unprocessed_reason` applied: `true` for a
   * successful image, `false` with a reason for a failed one (R13.9).
   */
  updatedAttachments: ImageAttachment[];
  /** The images that could not be processed, in attachment order (R13.9). */
  failures: ImageIngestFailure[];
}

/**
 * The outcome of ingesting an Entry's images: either a store-unchanged
 * {@link ImageIngestRejection} (`ok: false`, R13.2) or an
 * {@link ImageIngestSuccess} (`ok: true`, R13.3/R13.4/R13.9).
 */
export type ImageIngestResult = ImageIngestRejection | ImageIngestSuccess;

/**
 * Default deterministic image-event-id scheme: the Entry's id, the source
 * attachment's id, and the record's positional index. Distinct attachments (and
 * distinct indices within an attachment) yield distinct ids.
 */
export function defaultImageEventId(
  entry: Entry,
  attachment: ImageAttachment,
  index: number,
): string {
  return `${entry.entry_id}:img:${attachment.attachment_id}:${index}`;
}

/**
 * Fold the injected per-image analysis results for an Entry into memory records
 * (R13.2, R13.3, R13.4, R13.9).
 *
 * The attachment set is validated first (R13.2): if it does not validate, the
 * function returns `{ ok: false, message, violations }` and folds nothing — the
 * caller leaves the Memory_Store unchanged.
 *
 * For a valid set, each attachment's result (looked up by `attachment_id`; a
 * missing result counts as an `analysis_failed` failure) is folded:
 *  - **success** → one image-provenance Emotional_Event (`provenance: "image"`,
 *    `source_attachment_id` = the attachment id, `recorded_at` =
 *    `entry.created_at`, R13.4) carrying the analysis's emotion and scene
 *    (R13.3); the attachment is flagged `processed: true`;
 *  - **failure** → no event; the attachment is flagged `processed: false` with
 *    `unprocessed_reason` = the failure reason, and a {@link ImageIngestFailure}
 *    is recorded (R13.9).
 *
 * The text-derived events are returned UNCHANGED in every case (R13.9). The
 * function is pure and deterministic given its inputs.
 */
export function ingestImageEntry(
  input: ImageIngestInput,
  options?: ImageIngestOptions,
): ImageIngestResult {
  const { entry, attachments, textEvents, results } = input;

  // Step 1 — validate the attachment set; reject (store unchanged) on failure
  // (R13.2). The validator reads only `format`/`bytes` from each attachment.
  const candidates: CandidateImageAttachment[] = attachments.map(
    (attachment) => ({ format: attachment.format, bytes: attachment.bytes }),
  );
  const validation = validate(candidates);
  if (!validation.ok) {
    return {
      ok: false,
      message: validation.message,
      violations: validation.violations,
    };
  }

  const eventId = options?.eventId ?? defaultImageEventId;

  const imageEvents: EmotionalEvent[] = [];
  const updatedAttachments: ImageAttachment[] = [];
  const failures: ImageIngestFailure[] = [];

  // Step 2/3 — fold each image independently so one failure cannot abort the
  // others or the text events (R13.3, R13.4, R13.9).
  for (const attachment of attachments) {
    const result = results.get(attachment.attachment_id) ?? FAILED_LOOKUP;

    if (result.ok) {
      imageEvents.push({
        event_id: eventId(entry, attachment, 0),
        entry_id: entry.entry_id,
        user_id: entry.user_id,
        emotion: sanitizeEmotion(result.emotion),
        scene: result.scene,
        provenance: "image",
        source_attachment_id: attachment.attachment_id,
        recorded_at: entry.created_at, // the Entry's recorded time (R13.4)
      });
      updatedAttachments.push(markProcessed(attachment));
    } else {
      failures.push({ attachment_id: attachment.attachment_id, reason: result.reason });
      updatedAttachments.push(markUnprocessed(attachment, result.reason));
    }
  }

  return {
    ok: true,
    textEvents: [...textEvents], // unchanged (R13.9)
    imageEvents,
    updatedAttachments,
    failures,
  };
}

/**
 * Run an injected analyzer over each Image_Attachment and fold the results via
 * {@link ingestImageEntry} (R13.2, R13.3, R13.4, R13.9).
 *
 * The attachment set is validated FIRST: on an invalid set the function returns
 * the store-unchanged rejection without invoking the analyzer at all (R13.2).
 * Otherwise the `analyze` callback is invoked once per image; each call is
 * isolated, so a rejected promise (the {@link "@/vision/vision-analyzer".analyze}
 * contract is non-throwing, but this guards defensively) is mapped to an
 * `analysis_failed` failure rather than aborting the others (R13.9). The
 * collected results are then folded deterministically.
 *
 * `analyze` is the only async, non-deterministic dependency; with a stubbed
 * analyzer the whole operation is deterministic.
 */
export async function analyzeAndIngestImageEntry(
  input: Omit<ImageIngestInput, "results">,
  analyze: (image: ImageAttachment) => Promise<VisionResult>,
  options?: ImageIngestOptions,
): Promise<ImageIngestResult> {
  const { entry, attachments, textEvents } = input;

  // Validate before doing any analysis so an invalid set costs nothing and
  // leaves the store unchanged (R13.2).
  const candidates: CandidateImageAttachment[] = attachments.map(
    (attachment) => ({ format: attachment.format, bytes: attachment.bytes }),
  );
  const validation = validate(candidates);
  if (!validation.ok) {
    return {
      ok: false,
      message: validation.message,
      violations: validation.violations,
    };
  }

  const results = new Map<string, VisionResult>();
  for (const attachment of attachments) {
    let result: VisionResult;
    try {
      result = await analyze(attachment);
    } catch {
      // The analyzer is contractually non-throwing; treat any unexpected
      // rejection as an isolated analysis failure (R13.9).
      result = { ok: false, reason: "analysis_failed" };
    }
    results.set(attachment.attachment_id, result);
  }

  return ingestImageEntry({ entry, attachments, textEvents, results }, options);
}

/** The failure used when an attachment has no injected result (treated as a failure, R13.9). */
const FAILED_LOOKUP: VisionResult = { ok: false, reason: "analysis_failed" };

/** Flag an attachment processed, clearing any prior `unprocessed_reason`. */
function markProcessed(attachment: ImageAttachment): ImageAttachment {
  const { unprocessed_reason: _drop, ...rest } = attachment;
  return { ...rest, processed: true };
}

/** Flag an attachment unprocessed with the failure reason (R13.9). */
function markUnprocessed(
  attachment: ImageAttachment,
  reason: VisionFailureReason,
): ImageAttachment {
  return { ...attachment, processed: false, unprocessed_reason: reason };
}

/**
 * Coerce a folded analysis's emotional content into a non-null Emotional_Event
 * `emotion`: a non-empty label, a finite valence clamped to [-1, 1], and a
 * themes array (with blank theme tags dropped). Mirrors the text/import
 * derivation sanitization so image events share the same record shape.
 */
function sanitizeEmotion(
  raw: { label: string; valence: number; themes: string[] } | null | undefined,
): EmotionalEvent["emotion"] {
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
