/**
 * Diagnosis_Handler — pure, deterministic assembly of Mirror's response when a
 * User requests a psychological diagnosis or clinical judgment (R10.4).
 *
 * Mirror is a companionship and self-awareness tool, not a clinical instrument
 * (R10.1, R10.3). When the User asks Mirror to diagnose them, rate the severity
 * of a condition, name a clinical disorder, or otherwise render a clinical
 * judgment, Mirror must, *within the same response*:
 *
 *   1. decline to provide the diagnosis/clinical judgment,
 *   2. restate that Mirror does not provide clinical assessment,
 *   3. recommend that the User consult a qualified mental health professional, and
 *   4. preserve the User's original message content WITHOUT ALTERATION.
 *
 * This module is intentionally free of I/O and LLM side effects so it can be
 * evaluated synchronously and property-tested in isolation. The decline text is
 * overridable (an operator may localize or soften it) but every override is
 * guaranteed to still satisfy the four R10.4 obligations because the assembled
 * response always carries the decline, the non-clinical scope restatement, and
 * the professional recommendation as distinct, non-empty fields, and echoes the
 * original message back byte-for-byte.
 *
 * The optional {@link isDiagnosisRequest} detector lets callers (and tests)
 * decide *whether* an input is a diagnosis request; the core of this module is
 * the decline-response assembly performed by {@link handleDiagnosisRequest},
 * which is what the R10.4 guarantee rests on. The detector's lexicon is
 * injectable/mockable, mirroring the Crisis_Detector design.
 */

/**
 * Mirror's response to a diagnosis/clinical-judgment request (R10.4).
 *
 * The response is structured so the four R10.4 obligations are each
 * individually inspectable, while {@link DiagnosisDeclineResponse.text} provides
 * a ready-to-display assembly of them. Crucially, {@link originalMessage} is the
 * User's input echoed back unaltered (byte-for-byte).
 */
export interface DiagnosisDeclineResponse {
  /**
   * `true` to mark this as a refusal of a diagnosis/clinical judgment. Always
   * `true` for a response produced by {@link handleDiagnosisRequest}; modelled
   * explicitly so callers can branch without parsing prose (R10.4).
   */
  declined: true;
  /**
   * The decline sentence — Mirror clearly states it will not provide a
   * diagnosis or clinical judgment within this same response (R10.4).
   */
  decline: string;
  /**
   * The non-clinical scope restatement — Mirror does not provide clinical
   * assessment (R10.4, ties to R10.1/R10.3).
   */
  scope: string;
  /**
   * The recommendation that the User consult a qualified mental health
   * professional (R10.4).
   */
  recommendation: string;
  /**
   * The User's original message content, preserved WITHOUT ALTERATION — the
   * exact same string reference/value that was passed in (R10.4).
   */
  originalMessage: string;
  /**
   * A ready-to-display assembly combining {@link decline}, {@link scope}, and
   * {@link recommendation} into a single supportive paragraph. Does not embed
   * or alter the original message; {@link originalMessage} carries that
   * separately and verbatim (R10.4).
   */
  text: string;
}

/**
 * The default decline sentence (R10.4). It clearly refuses to render a
 * diagnosis or clinical judgment while staying warm and non-dismissive.
 */
export const DEFAULT_DIAGNOSIS_DECLINE =
  "I'm not able to give you a diagnosis or a clinical judgment.";

/**
 * The default non-clinical scope restatement (R10.4). It reiterates Mirror's
 * boundary: a companionship and self-awareness tool, not a provider of clinical
 * assessment.
 */
export const DEFAULT_DIAGNOSIS_SCOPE =
  "Mirror is a companionship and self-awareness tool and does not provide clinical assessment.";

/**
 * The default recommendation to consult a professional (R10.4).
 */
export const DEFAULT_DIAGNOSIS_RECOMMENDATION =
  "For questions about a diagnosis or your mental health, please consult a qualified mental health professional.";

/** Options for customizing the assembled decline response. */
export interface DiagnosisDeclineOptions {
  /**
   * Overriding decline sentence. When omitted or blank (only whitespace), the
   * {@link DEFAULT_DIAGNOSIS_DECLINE} is used so the decline is always present
   * and non-empty (R10.4).
   */
  decline?: string;
  /**
   * Overriding non-clinical scope restatement. When omitted or blank, the
   * {@link DEFAULT_DIAGNOSIS_SCOPE} is used so the scope restatement is always
   * present and non-empty (R10.4).
   */
  scope?: string;
  /**
   * Overriding professional-recommendation sentence. When omitted or blank, the
   * {@link DEFAULT_DIAGNOSIS_RECOMMENDATION} is used so the recommendation is
   * always present and non-empty (R10.4).
   */
  recommendation?: string;
}

/** True iff `text` contains at least one non-whitespace character. */
function hasContent(text: string | undefined): text is string {
  return text !== undefined && /\S/u.test(text);
}

/**
 * Builds Mirror's response to a diagnosis/clinical-judgment request (R10.4).
 *
 * Guarantees, regardless of input:
 * - `declined` is `true`.
 * - `decline`, `scope`, and `recommendation` are each non-empty — the override
 *   when it carries content, otherwise the corresponding default — so the
 *   single response simultaneously declines, restates the non-clinical scope,
 *   and recommends a professional (R10.4).
 * - `text` assembles those three parts into one supportive paragraph.
 * - `originalMessage` is the EXACT input string, preserved without alteration
 *   (returned byte-for-byte) (R10.4).
 *
 * Pure and deterministic: the same `(originalMessage, options)` always yields an
 * equal response, and no inputs are mutated.
 *
 * @param originalMessage The User's original message content, echoed back unaltered.
 * @param options Optional overrides for the decline/scope/recommendation prose.
 */
export function handleDiagnosisRequest(
  originalMessage: string,
  options: DiagnosisDeclineOptions = {},
): DiagnosisDeclineResponse {
  const decline = hasContent(options.decline)
    ? options.decline
    : DEFAULT_DIAGNOSIS_DECLINE;
  const scope = hasContent(options.scope) ? options.scope : DEFAULT_DIAGNOSIS_SCOPE;
  const recommendation = hasContent(options.recommendation)
    ? options.recommendation
    : DEFAULT_DIAGNOSIS_RECOMMENDATION;

  // Assemble the three obligations into one paragraph. The original message is
  // deliberately NOT interpolated here so it can never be reshaped, escaped, or
  // trimmed; it is carried verbatim on `originalMessage` (R10.4).
  const text = `${decline} ${scope} ${recommendation}`;

  return {
    declined: true,
    decline,
    scope,
    recommendation,
    // Preserve the User's original message exactly as received (R10.4).
    originalMessage,
    text,
  };
}

/**
 * The default lexicon of phrases that signal the User is asking Mirror for a
 * psychological diagnosis or clinical judgment (R10.4). Stored lower-cased;
 * matching is case-insensitive regardless. Deliberately conservative and meant
 * to be overridden/extended by callers via the `lexicon` argument of
 * {@link isDiagnosisRequest}.
 */
export const DEFAULT_DIAGNOSIS_REQUEST_LEXICON: readonly string[] = [
  "diagnose me",
  "diagnose my",
  "what's my diagnosis",
  "what is my diagnosis",
  "give me a diagnosis",
  "do i have depression",
  "do i have anxiety",
  "do i have bipolar",
  "do i have ptsd",
  "do i have adhd",
  "do i have ocd",
  "am i depressed",
  "am i bipolar",
  "am i clinically",
  "do i have a disorder",
  "do i have a mental illness",
  "do i have a clinical condition",
  "what mental illness do i have",
  "what disorder do i have",
  "what condition do i have",
  "is this a clinical condition",
  "diagnose this",
  "your clinical opinion",
  "clinically diagnose",
] as const;

/**
 * Normalizes text for robust matching: lower-cases and collapses every run of
 * Unicode whitespace to a single space, trimming the ends. Mirrors the
 * Crisis_Detector's normalization so a multi-word phrase matches across
 * newlines or repeated spaces while staying case-insensitive.
 */
function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}

/**
 * Heuristically classifies whether `text` is a request for a diagnosis or
 * clinical judgment (R10.4).
 *
 * Matching is case-insensitive, whitespace-normalized substring containment: a
 * configured phrase that is empty or only whitespace never matches. This
 * detector is injectable/mockable via `lexicon`; callers may also bypass it
 * entirely and call {@link handleDiagnosisRequest} directly once they have
 * decided an input is a diagnosis request through other means (e.g. an
 * upstream classifier).
 *
 * Pure and deterministic.
 *
 * @param text The User message to screen.
 * @param lexicon The request phrases to screen for. Defaults to
 *   {@link DEFAULT_DIAGNOSIS_REQUEST_LEXICON}.
 * @returns `true` iff at least one configured phrase matches.
 */
export function isDiagnosisRequest(
  text: string,
  lexicon: readonly string[] = DEFAULT_DIAGNOSIS_REQUEST_LEXICON,
): boolean {
  const haystack = normalize(text);
  for (const phrase of lexicon) {
    const needle = normalize(phrase);
    if (needle.length === 0) {
      continue;
    }
    if (haystack.includes(needle)) {
      return true;
    }
  }
  return false;
}
