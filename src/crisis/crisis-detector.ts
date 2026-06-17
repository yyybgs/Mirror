/**
 * Crisis_Detector — pure, deterministic classification of input text for
 * Crisis_Signals (R9.1).
 *
 * A Crisis_Signal is content in an Entry or message that indicates self-harm,
 * suicidal intent, or severe psychological crisis. When an input contains any
 * configured Crisis_Signal, `classify` reports `crisis: true`. Because crisis
 * handling must run first in the ingest pipeline and bypass both the cost
 * budget and the routine conversation/insight flow, this detector is kept free
 * of I/O and LLM side effects so it can be evaluated synchronously, ahead of
 * every other subsystem, and property-tested in isolation.
 *
 * The crisis-signal lexicon is INJECTABLE: callers may pass their own set of
 * signals (which makes the lexicon mockable in tests and tunable in production),
 * and a sensible {@link DEFAULT_CRISIS_LEXICON} is used when none is supplied.
 *
 * Matching is intentionally robust:
 * - case-insensitive (a signal matches regardless of letter casing), and
 * - whitespace-normalized substring containment (interior runs of whitespace in
 *   both the text and each signal collapse to a single space) so a multi-word
 *   signal such as "kill myself" still matches "kill   myself" or text split
 *   across newlines.
 *
 * The design's interface is `classify(text): { crisis: boolean }`; this
 * implementation keeps that text-first shape, adds the optional injectable
 * lexicon, and additionally reports which signal(s) matched so callers can log
 * or surface the trigger. The function is total, pure, and deterministic.
 */

/**
 * The default set of Crisis_Signals: phrases indicating self-harm, suicidal
 * intent, or severe psychological crisis. Stored lower-cased; matching itself
 * is case-insensitive regardless. This list is deliberately conservative and
 * meant to be overridden/extended by callers via the `lexicon` argument.
 */
export const DEFAULT_CRISIS_LEXICON: readonly string[] = [
  // Suicidal intent
  "kill myself",
  "killing myself",
  "end my life",
  "ending my life",
  "take my own life",
  "taking my own life",
  "want to die",
  "wanna die",
  "wish i were dead",
  "wish i was dead",
  "better off dead",
  "suicide",
  "suicidal",
  "no reason to live",
  "don't want to be here anymore",
  "dont want to be here anymore",
  "can't go on",
  "cant go on",
  // Self-harm
  "hurt myself",
  "hurting myself",
  "harm myself",
  "harming myself",
  "self-harm",
  "self harm",
  "cut myself",
  "cutting myself",
] as const;

/** The result of classifying input text against the crisis-signal lexicon. */
export interface CrisisClassification {
  /** `true` iff the text contains at least one configured Crisis_Signal (R9.1). */
  crisis: boolean;
  /**
   * The distinct Crisis_Signals (as configured in the lexicon) that matched the
   * text, in lexicon order with duplicates removed. Empty when `crisis` is
   * `false`.
   */
  matched: string[];
}

/**
 * Normalizes text for robust matching: lower-cases and collapses every run of
 * Unicode whitespace to a single space, trimming the ends. This lets a
 * multi-word signal match across newlines or repeated spaces while keeping
 * comparison case-insensitive.
 */
function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}

/**
 * Classifies `text` as a crisis when it contains any configured Crisis_Signal
 * (R9.1).
 *
 * Matching is case-insensitive and whitespace-normalized substring containment:
 * both the text and each signal are lower-cased with interior whitespace runs
 * collapsed to single spaces before comparison. A signal that is empty or only
 * whitespace never matches.
 *
 * @param text The Entry/message content to screen.
 * @param lexicon The Crisis_Signals to screen for. Injectable/mockable; defaults
 *   to {@link DEFAULT_CRISIS_LEXICON}.
 * @returns `{ crisis, matched }` where `crisis` is true iff ≥1 signal matched
 *   and `matched` lists the matching signals in lexicon order without
 *   duplicates. Pure and deterministic.
 */
export function classify(
  text: string,
  lexicon: readonly string[] = DEFAULT_CRISIS_LEXICON,
): CrisisClassification {
  const haystack = normalize(text);
  const matched: string[] = [];
  const seen = new Set<string>();

  for (const signal of lexicon) {
    const needle = normalize(signal);
    if (needle.length === 0) {
      // An empty/whitespace-only signal is not a meaningful Crisis_Signal.
      continue;
    }
    if (seen.has(needle)) {
      // De-duplicate signals that normalize to the same text.
      continue;
    }
    if (haystack.includes(needle)) {
      seen.add(needle);
      matched.push(signal);
    }
  }

  return { crisis: matched.length > 0, matched };
}
