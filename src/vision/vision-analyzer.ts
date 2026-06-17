/**
 * Vision_Analyzer — interprets the emotional content and the scene/context of a
 * single Image_Attachment using the LLM's multimodal capability, behind the same
 * narrow gateway discipline as text generation (R13.3, R13.8, R13.9).
 *
 * Mirror lets users express feelings through pictures (memes, screenshots,
 * photos), not only text. When an Entry carries one or more Image_Attachments,
 * each image is routed here so its emotional and scene content can be folded into
 * at least one Emotional_Event for the Entry (R13.3). Three constraints shape the
 * contract of {@link analyze}:
 *
 *  1. **Bounded latency (≤30s per image, R13.3).** Each image gets a per-image
 *     time budget; if analysis does not complete within it, the call yields a
 *     `timeout` failure rather than hanging the Entry's ingest. The budget is
 *     configurable and the timer is injectable so the race can be exercised
 *     deterministically in tests.
 *  2. **Non-diagnostic interpretation (R13.8, ties to R10.3).** Vision-derived
 *     text passes through the same Non-Diagnostic Guard as every other generated
 *     output, so no clinical condition label, severity rating, or prognosis can
 *     reach a caller. The guard is applied here as the unconditional backstop,
 *     even when the underlying provider is itself a guarded LLM_Gateway.
 *  3. **Isolated, classified failure (R13.9).** A single image's failure must
 *     never abort the Entry's text-derived processing. {@link analyze} therefore
 *     never throws for an image problem; it returns a discriminated failure with
 *     a `reason` of `"timeout"`, `"corrupt"`, or `"analysis_failed"` that the
 *     image-ingest folding step (task 14.2) maps onto
 *     {@link ImageAttachment.unprocessed_reason}.
 *
 * Per the design's "deterministic shell around a non-deterministic core"
 * principle, the multimodal model is reached only through an injectable,
 * mockable {@link VisionProvider}. The provider may be backed by the
 * {@link "@/llm/llm-gateway".LlmGateway} (which itself applies the guard) or, in
 * tests, by a stub. With a mocked provider and an injected timeout scheduler,
 * {@link analyze} is fully deterministic and free of real I/O or timers.
 */

import { enforce, type NonDiagnosticLexicon } from "@/guard/non-diagnostic-guard";
import type { ImageAttachment } from "@/types/index";

/** The default per-image analysis time budget: 30 seconds (R13.3). */
export const DEFAULT_VISION_TIMEOUT_MS = 30_000;

/** Emotion label used when the provider supplies no usable label. */
export const DEFAULT_EMOTION_LABEL = "unspecified";

/** Neutral valence used as the fallback emotional content. */
export const DEFAULT_VALENCE = 0;

/**
 * The emotional content interpreted from an image, mirroring the
 * {@link "@/types/index".EmotionalEvent} `emotion` shape so the ingest folding
 * step can copy it straight onto an image-provenance Emotional_Event (R13.3).
 */
export interface VisionEmotion {
  /** Emotional state label, e.g. "joyful", "wistful". Always non-empty on success. */
  label: string;
  /** Valence in [-1, 1] for trajectory plotting (R7.1); clamped on assembly. */
  valence: number;
  /** Theme tags feeding profile/insight aggregation (R2.5, R4.1). */
  themes: string[];
}

/**
 * The raw interpretation an injected {@link VisionProvider} returns for an image:
 * the emotional content plus a free-text description of the scene/context
 * depicted (R13.3). This is the fuzzy, model-supplied portion; the analyzer
 * sanitizes it and runs every text field through the Non-Diagnostic Guard before
 * returning it as a {@link VisionSuccess}.
 */
export interface VisionRawAnalysis {
  /** The emotional content interpreted from the image. */
  emotion: VisionEmotion;
  /** A description of the scene or context depicted in the image (R13.3). */
  scene: string;
}

/**
 * The mockable multimodal analysis backend. Given an Image_Attachment it returns
 * the raw {@link VisionRawAnalysis}. In production this is backed by the
 * multimodal LLM (typically via the LLM_Gateway); in tests it is a stub.
 *
 * The provider signals failure by rejecting the returned promise:
 *  - reject with a {@link CorruptImageError} (or any error whose `corruptImage`
 *    flag is truthy) when the image bytes cannot be decoded → `"corrupt"`;
 *  - reject with any other error when analysis otherwise fails →
 *    `"analysis_failed"`.
 * A provider that simply never resolves within the time budget yields a
 * `"timeout"` (handled by the analyzer, not the provider).
 */
export type VisionProvider = (image: ImageAttachment) => Promise<VisionRawAnalysis>;

/**
 * Schedules the per-image timeout. Called with the budget in milliseconds and a
 * callback to fire when the budget elapses; returns a function that cancels the
 * pending timeout (invoked as soon as the provider settles, so no stray timer
 * outlives the call). Injectable so tests can fire the timeout synchronously or
 * suppress it entirely without real timers; defaults to {@link defaultSchedule}.
 */
export type TimeoutScheduler = (timeoutMs: number, onTimeout: () => void) => () => void;

/** Options for {@link analyze} / {@link VisionAnalyzer}. */
export interface AnalyzeOptions {
  /** Per-image time budget in ms; defaults to {@link DEFAULT_VISION_TIMEOUT_MS} (R13.3). */
  timeoutMs?: number;
  /** Injectable timeout scheduler; defaults to {@link defaultSchedule}. */
  schedule?: TimeoutScheduler;
  /**
   * Optional overrides for the Non-Diagnostic Guard lexicon applied to the
   * interpreted text (R13.8). Any category omitted uses the guard's default.
   */
  lexicon?: Partial<NonDiagnosticLexicon>;
}

/** The reason an image could not be processed (R13.9). */
export type VisionFailureReason = "timeout" | "corrupt" | "analysis_failed";

/** A successful interpretation: emotional content + scene, both non-diagnostic. */
export interface VisionSuccess {
  ok: true;
  /** Interpreted emotional content, guarded and sanitized (R13.8). */
  emotion: VisionEmotion;
  /** Scene/context description, guarded (R13.3, R13.8). */
  scene: string;
}

/** A failed interpretation, classified by {@link VisionFailureReason} (R13.9). */
export interface VisionFailure {
  ok: false;
  /** Why the image was not processed: timeout, corrupt bytes, or other failure. */
  reason: VisionFailureReason;
}

/**
 * The discriminated result of analyzing one image: either a {@link VisionSuccess}
 * (`ok: true`) or a {@link VisionFailure} (`ok: false`). Never thrown — a single
 * image's problem is always returned as data so it can be isolated from the
 * Entry's text-derived processing (R13.9).
 */
export type VisionResult = VisionSuccess | VisionFailure;

/**
 * Error a {@link VisionProvider} rejects with to signal that the image bytes are
 * corrupt/undecodable, which {@link analyze} maps to the `"corrupt"` failure
 * reason (R13.9). Any other rejection is treated as `"analysis_failed"`.
 */
export class CorruptImageError extends Error {
  /** Discriminator recognized by {@link analyze} regardless of error class. */
  readonly corruptImage = true;

  constructor(message = "Image data is corrupt and could not be decoded") {
    super(message);
    this.name = "CorruptImageError";
  }
}

/** Sentinel resolved by the timeout race when the budget elapses first. */
const TIMEOUT: unique symbol = Symbol("vision-timeout");

/** Default timeout scheduler backed by `setTimeout`/`clearTimeout`. */
export const defaultSchedule: TimeoutScheduler = (timeoutMs, onTimeout) => {
  const handle = setTimeout(onTimeout, timeoutMs);
  return () => clearTimeout(handle);
};

/** True iff `error` indicates a corrupt image (either class or duck-typed flag). */
function isCorruptImageError(error: unknown): boolean {
  return (
    error instanceof CorruptImageError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { corruptImage?: unknown }).corruptImage === true)
  );
}

/** Clamp a valence to [-1, 1]; non-finite input falls back to {@link DEFAULT_VALENCE}. */
function clampValence(valence: unknown): number {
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

/** Run text through the Non-Diagnostic Guard and return the guarded text (R13.8). */
function guardText(text: string, lexicon: Partial<NonDiagnosticLexicon>): string {
  return enforce(text, lexicon).text;
}

/**
 * Sanitize and guard a raw provider interpretation into a {@link VisionSuccess}.
 * Every text field passes through the Non-Diagnostic Guard (R13.8); the label
 * falls back to {@link DEFAULT_EMOTION_LABEL} when blank after guarding, the
 * valence is clamped to [-1, 1], blank themes are dropped, and the scene is
 * coerced to a guarded string.
 */
function toSuccess(
  raw: VisionRawAnalysis,
  lexicon: Partial<NonDiagnosticLexicon>,
): VisionSuccess {
  const rawLabel = typeof raw.emotion?.label === "string" ? raw.emotion.label : "";
  const guardedLabel = guardText(rawLabel, lexicon).trim();
  const label = guardedLabel.length > 0 ? guardedLabel : DEFAULT_EMOTION_LABEL;

  const themes = Array.isArray(raw.emotion?.themes)
    ? raw.emotion.themes
        .filter((theme): theme is string => typeof theme === "string")
        .map((theme) => guardText(theme, lexicon).trim())
        .filter((theme) => theme.length > 0)
    : [];

  const scene = guardText(typeof raw.scene === "string" ? raw.scene : "", lexicon);

  return {
    ok: true,
    emotion: { label, valence: clampValence(raw.emotion?.valence), themes },
    scene,
  };
}

/**
 * Analyze a single Image_Attachment for its emotional content and scene/context,
 * within a bounded per-image time budget and as non-diagnostic text (R13.3,
 * R13.8, R13.9).
 *
 * The injected {@link VisionProvider} performs the multimodal interpretation; its
 * promise is raced against a timeout scheduled by {@link AnalyzeOptions.schedule}
 * for {@link AnalyzeOptions.timeoutMs} (default {@link DEFAULT_VISION_TIMEOUT_MS}).
 * Outcomes map to a discriminated {@link VisionResult}:
 *  - the provider resolves first → `{ ok: true, emotion, scene }`, with every
 *    text field guarded and sanitized (R13.3, R13.8);
 *  - the budget elapses first → `{ ok: false, reason: "timeout" }` (R13.3, R13.9);
 *  - the provider rejects with a corrupt-image signal →
 *    `{ ok: false, reason: "corrupt" }` (R13.9);
 *  - the provider rejects otherwise → `{ ok: false, reason: "analysis_failed" }`
 *    (R13.9).
 *
 * This function NEVER throws for an image problem — the failure is always
 * returned as data so the caller can persist the Entry and its text-derived
 * events unchanged and flag only the unprocessed image (R13.9). The pending
 * timeout is always cancelled once the provider settles, so no timer outlives
 * the call.
 */
export async function analyze(
  image: ImageAttachment,
  provider: VisionProvider,
  options: AnalyzeOptions = {},
): Promise<VisionResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_VISION_TIMEOUT_MS;
  const schedule = options.schedule ?? defaultSchedule;
  const lexicon = options.lexicon ?? {};

  let cancel: () => void = () => {};
  const timeoutSignal = new Promise<typeof TIMEOUT>((resolve) => {
    cancel = schedule(timeoutMs, () => resolve(TIMEOUT));
  });

  let outcome: VisionRawAnalysis | typeof TIMEOUT;
  try {
    // Invoking the provider inside the try ensures a synchronous throw from the
    // provider is classified just like an async rejection.
    outcome = await Promise.race([provider(image), timeoutSignal]);
  } catch (error) {
    cancel();
    return { ok: false, reason: isCorruptImageError(error) ? "corrupt" : "analysis_failed" };
  }

  cancel();

  if (outcome === TIMEOUT) {
    return { ok: false, reason: "timeout" };
  }

  return toSuccess(outcome, lexicon);
}

/**
 * Vision_Analyzer as a small, reusable component bound to a provider and default
 * options, mirroring the {@link "@/llm/llm-gateway".LlmGateway} construction
 * style. Per-call options passed to {@link VisionAnalyzer.analyze} override the
 * instance defaults (shallow, per field).
 */
export class VisionAnalyzer {
  private readonly provider: VisionProvider;
  private readonly defaults: AnalyzeOptions;

  /**
   * @param provider The mockable multimodal backend. All analysis routes here.
   * @param defaults Default options (timeout budget, scheduler, guard lexicon)
   *                 applied to every call unless overridden per-call.
   */
  constructor(provider: VisionProvider, defaults: AnalyzeOptions = {}) {
    this.provider = provider;
    this.defaults = defaults;
  }

  /**
   * Analyze one image, merging the instance defaults with any per-call
   * `options`. See {@link analyze} for the full contract (R13.3, R13.8, R13.9).
   */
  analyze(image: ImageAttachment, options: AnalyzeOptions = {}): Promise<VisionResult> {
    return analyze(image, this.provider, { ...this.defaults, ...options });
  }
}

/**
 * Convenience factory mirroring {@link VisionAnalyzer}'s constructor, for call
 * sites that prefer a function over `new`.
 */
export function createVisionAnalyzer(
  provider: VisionProvider,
  defaults: AnalyzeOptions = {},
): VisionAnalyzer {
  return new VisionAnalyzer(provider, defaults);
}
