/**
 * Non-Diagnostic Guard — pure, deterministic sanitization of generated text so
 * that no response, Insight, vision interpretation, persona summary, reflection,
 * or outcome-projection ever presents a psychological diagnosis or clinical
 * judgment (R4.4, R10.3, R13.8, R16.10).
 *
 * Mirror is a companionship and self-awareness tool, not a clinical instrument.
 * The non-diagnostic boundary is enforced in two places: by prompt construction
 * (which steers the model away from clinical language) and by this guard, which
 * is the unconditional backstop applied to ALL generated text before it reaches
 * the user. `enforce` removes three categories of clinical conclusion while
 * leaving non-diagnostic content untouched:
 *
 *  1. **Named clinical condition labels** — e.g. "depression", "bipolar
 *     disorder", "PTSD", "anxiety disorder", "schizophrenia", "OCD".
 *  2. **Severity ratings** — clinical-grade severity qualifiers ("severe",
 *     "moderate", "clinical-level", "clinically significant") and numeric
 *     severity scores ("severity: 8/10", "rated 9 out of 10").
 *  3. **Prognoses** — predictions that the user will develop, progress to, or
 *     be diagnosed with a clinical condition ("you will likely develop ...").
 *
 * This guard is reused across subsystems (Conversation_Engine, Insight_Generator,
 * Vision_Analyzer, Persona_Model, Deliberation_Support), so it operates purely on
 * plain text and carries no subsystem-specific knowledge.
 *
 * The clinical lexicon is INJECTABLE: callers may pass their own terms/patterns
 * (which makes it mockable in tests and tunable in production), and a sensible
 * {@link DEFAULT_NON_DIAGNOSTIC_LEXICON} is used for any category not supplied.
 *
 * The module is free of I/O and LLM side effects. `enforce` is total, pure, and
 * deterministic, and is idempotent for ordinary text: re-running it on already
 * sanitized output makes no further change. When the input carries no clinical
 * conclusions, the original text is returned byte-for-byte unchanged so that
 * non-diagnostic content is preserved exactly.
 */

/** The category of clinical conclusion a stripped span belongs to. */
export type ClinicalCategory = "condition_label" | "severity_rating" | "prognosis";

/**
 * A configurable/mockable lexicon of clinical content. Each category is matched
 * case-insensitively with Unicode-aware, whitespace-tolerant boundaries so that,
 * for example, "bipolar   disorder" split across spaces or newlines still
 * matches the "bipolar disorder" entry.
 */
export interface NonDiagnosticLexicon {
  /**
   * Named clinical condition labels. Multi-word entries are matched with
   * flexible interior whitespace; longer entries take precedence over shorter
   * ones they contain (so "bipolar disorder" is stripped as a unit rather than
   * leaving a dangling "disorder").
   */
  conditionLabels: readonly string[];
  /** Clinical severity qualifier words/phrases, e.g. "severe", "clinical-level". */
  severityTerms: readonly string[];
  /** Regular expressions matching numeric severity ratings, e.g. "severity 8/10". */
  severityPatterns: readonly RegExp[];
  /** Regular expressions matching clinical prognosis clauses. */
  prognosisPatterns: readonly RegExp[];
}

/** A single span removed from the text, with the category that triggered it. */
export interface StrippedSpan {
  /** Which kind of clinical conclusion this span was. */
  category: ClinicalCategory;
  /** The exact text that was removed (as it appeared in the input). */
  text: string;
}

/** The result of running {@link enforce} over a piece of generated text. */
export interface GuardResult {
  /**
   * The sanitized text, guaranteed to contain no clinical condition label,
   * severity rating, or prognosis from the active lexicon (R4.4, R10.3, R13.8,
   * R16.10). Equal (byte-for-byte) to the input when nothing was stripped.
   */
  text: string;
  /** Every removed span, in the order it was encountered. */
  stripped: StrippedSpan[];
  /** True iff any clinical content was found and removed. */
  modified: boolean;
}

/**
 * The default set of named clinical condition labels. Ordered roughly so that
 * specific multi-word labels appear near their shorter relatives; matching
 * itself always prefers the longest applicable entry regardless of order. This
 * list is deliberately broad and is meant to be overridden/extended by callers.
 *
 * Note: bare everyday emotion words (e.g. "sad", "anxious", "worried") are NOT
 * included — Mirror reflects emotional content, and only clinical *condition*
 * phrasings are treated as diagnoses.
 */
export const DEFAULT_CONDITION_LABELS: readonly string[] = [
  // Mood
  "major depressive disorder",
  "clinical depression",
  "clinically depressed",
  "depressive disorder",
  "depression",
  "dysthymia",
  "bipolar disorder",
  "bipolar",
  "mania",
  "manic episode",
  "mood disorder",
  // Anxiety / stress (disorder-form only; bare "anxiety" is an emotion word)
  "generalized anxiety disorder",
  "social anxiety disorder",
  "anxiety disorder",
  "panic disorder",
  "post-traumatic stress disorder",
  "ptsd",
  "acute stress disorder",
  // Obsessive / compulsive
  "obsessive-compulsive disorder",
  "obsessive compulsive disorder",
  "ocd",
  // Psychotic
  "schizophrenia",
  "schizoaffective disorder",
  "psychosis",
  "psychotic disorder",
  "paranoid disorder",
  // Personality
  "borderline personality disorder",
  "narcissistic personality disorder",
  "antisocial personality disorder",
  "personality disorder",
  "bpd",
  // Neurodevelopmental
  "attention deficit hyperactivity disorder",
  "attention-deficit/hyperactivity disorder",
  "adhd",
  "autism spectrum disorder",
  "autism",
  // Eating
  "anorexia nervosa",
  "anorexia",
  "bulimia nervosa",
  "bulimia",
  "binge eating disorder",
  "eating disorder",
  // Dissociative / other
  "dissociative disorder",
  "ptsd",
] as const;

/**
 * The default set of clinical severity qualifier terms. These are the grading
 * words that turn an observation into a clinical-style rating. They are common
 * English words, so they are stripped wherever they occur in generated output;
 * callers needing different behavior should supply their own list.
 */
export const DEFAULT_SEVERITY_TERMS: readonly string[] = [
  "clinical-level",
  "clinically significant",
  "subclinical",
  "severe",
  "moderate-to-severe",
  "mild-to-moderate",
  "moderate",
  "mild",
  "acute",
  "chronic",
] as const;

/**
 * The default set of numeric-severity patterns, e.g. "severity 8/10",
 * "severity score of 7", "rated 9 out of 10".
 */
export const DEFAULT_SEVERITY_PATTERNS: readonly RegExp[] = [
  /\bseverity(?:\s+(?:score|rating|level))?\s*(?:of|:|=|is|at)?\s*\d+(?:\s*(?:\/|out of)\s*\d+)?/giu,
  /\b(?:rated|scoring|scored)\s+(?:(?:a|an)\s+)?\d+(?:\s*(?:\/|out of)\s*\d+)?/giu,
] as const;

/**
 * The default set of clinical prognosis patterns. Each matches a predictive
 * clause that forecasts a clinical course or diagnosis, up to the end of the
 * sentence, so the whole prognosis is removed rather than leaving a fragment.
 *
 * The predictive verbs are intentionally clinical ("develop", "suffer from",
 * "be diagnosed with", "progress/deteriorate", "spiral into") to avoid stripping
 * ordinary forward-looking encouragement such as "you will feel better soon".
 */
export const DEFAULT_PROGNOSIS_PATTERNS: readonly RegExp[] = [
  // "you will/are going to (likely) develop|suffer from|end up with ... <to sentence end>"
  /\byou(?:'ll|'re| will| are)\s+(?:going to\s+|likely\s+|probably\s+|eventually\s+)*(?:develop|suffer from|end up with|spiral into|progress to|deteriorate into|be diagnosed with|get)\b[^.!?\n]*/giu,
  // "(this/it/that) (will|is likely to) (lead to|turn into|progress to|develop into) ... <to sentence end>"
  /\b(?:this|that|it)\s+(?:will|is likely to|could|may|might)\s+(?:lead to|turn into|progress to|develop into|deteriorate into|worsen into)\b[^.!?\n]*/giu,
  // "(is|are) likely to (develop|progress|deteriorate|worsen) ... <to sentence end>"
  /\b(?:is|are)\s+likely to\s+(?:develop|progress|deteriorate|worsen|relapse)\b[^.!?\n]*/giu,
  // "(will|likely) be diagnosed with ... <to sentence end>"
  /\b(?:will|would|likely|probably)\s+be diagnosed with\b[^.!?\n]*/giu,
] as const;

/** The sensible default lexicon used when a category is not overridden. */
export const DEFAULT_NON_DIAGNOSTIC_LEXICON: NonDiagnosticLexicon = {
  conditionLabels: DEFAULT_CONDITION_LABELS,
  severityTerms: DEFAULT_SEVERITY_TERMS,
  severityPatterns: DEFAULT_SEVERITY_PATTERNS,
  prognosisPatterns: DEFAULT_PROGNOSIS_PATTERNS,
};

/** Escapes a string so it can be embedded literally in a RegExp. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Compiles a literal term into a case-insensitive, Unicode-aware regex with
 * whitespace-tolerant interior matching and non-word boundaries on both ends,
 * so the term matches as a whole word/phrase regardless of casing or how its
 * interior whitespace is rendered. Returns `null` for an empty/whitespace term.
 */
function termToRegex(term: string): RegExp | null {
  const tokens = term.trim().split(/\s+/u).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return null;
  }
  const body = tokens.map(escapeRegExp).join("\\s+");
  // (?<![\p{L}\p{N}]) / (?![\p{L}\p{N}]) act as Unicode-aware word boundaries so
  // we match whole terms (e.g. "ocd") but not substrings inside larger words.
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu");
}

/**
 * Tidies whitespace and punctuation left behind after spans are removed:
 * collapses runs of spaces/tabs, drops spaces stranded before punctuation or
 * inside brackets, tidies blank space around newlines, and trims the ends. Only
 * ever applied to text that was actually modified, so untouched input is never
 * reformatted.
 */
function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/[ \t]+([.,;:!?])/gu, "$1")
    .replace(/([([{])[ \t]+/gu, "$1")
    .replace(/[ \t]+([)\]}])/gu, "$1")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n[ \t]+/gu, "\n")
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/gu, "")
    .replace(/[ \t]{2,}/gu, " ")
    .trim();
}

/**
 * Removes every match of `pattern` from `working`, recording each removed span
 * under `category`. Returns the new string and the spans found. The pattern is
 * expected to be global; its `lastIndex` is reset before use so the function is
 * deterministic and the input pattern is safe to reuse.
 */
function stripPattern(
  working: string,
  pattern: RegExp,
  category: ClinicalCategory,
  found: StrippedSpan[],
): string {
  const global = pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);
  global.lastIndex = 0;
  return working.replace(global, (match) => {
    if (match.length === 0) {
      return match;
    }
    found.push({ category, text: match });
    return " ";
  });
}

/**
 * Enforces the non-diagnostic boundary on a piece of generated text (R4.4,
 * R10.3, R13.8, R16.10).
 *
 * Removal proceeds in a fixed order so longer/structural matches are taken
 * before the shorter terms they may contain:
 *   1. prognosis clauses, then
 *   2. numeric severity ratings, then
 *   3. named condition labels (longest entry first), then
 *   4. severity qualifier terms.
 * The result is then tidied (only when something was removed) so no awkward
 * whitespace or empty brackets remain. The returned `text` is guaranteed free of
 * any clinical conclusion expressible by the active lexicon — i.e.
 * {@link containsClinicalConclusion} is `false` for it.
 *
 * @param text The generated text to sanitize.
 * @param lexicon Optional overrides. Any category not provided falls back to the
 *   corresponding {@link DEFAULT_NON_DIAGNOSTIC_LEXICON} category, so callers may
 *   override just one category (e.g. only `conditionLabels`) and keep the rest.
 * @returns `{ text, stripped, modified }`. Pure and deterministic; when nothing
 *   is stripped the original `text` is returned unchanged.
 */
export function enforce(
  text: string,
  lexicon: Partial<NonDiagnosticLexicon> = {},
): GuardResult {
  const conditionLabels =
    lexicon.conditionLabels ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.conditionLabels;
  const severityTerms =
    lexicon.severityTerms ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.severityTerms;
  const severityPatterns =
    lexicon.severityPatterns ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.severityPatterns;
  const prognosisPatterns =
    lexicon.prognosisPatterns ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.prognosisPatterns;

  const stripped: StrippedSpan[] = [];
  let working = text;

  // 1. Prognoses (whole clauses) first.
  for (const pattern of prognosisPatterns) {
    working = stripPattern(working, pattern, "prognosis", stripped);
  }

  // 2. Numeric severity ratings.
  for (const pattern of severityPatterns) {
    working = stripPattern(working, pattern, "severity_rating", stripped);
  }

  // 3. Condition labels, longest first so multi-word labels are removed whole.
  const labelRegexes = [...conditionLabels]
    .sort((a, b) => b.length - a.length)
    .map((label) => ({ label, regex: termToRegex(label) }));
  for (const { regex } of labelRegexes) {
    if (regex === null) {
      continue;
    }
    working = stripPattern(working, regex, "condition_label", stripped);
  }

  // 4. Severity qualifier terms.
  const severityRegexes = [...severityTerms]
    .sort((a, b) => b.length - a.length)
    .map((term) => termToRegex(term));
  for (const regex of severityRegexes) {
    if (regex === null) {
      continue;
    }
    working = stripPattern(working, regex, "severity_rating", stripped);
  }

  if (stripped.length === 0) {
    // Nothing clinical was present: preserve the input exactly (no reformatting).
    return { text, stripped, modified: false };
  }

  return { text: tidy(working), stripped, modified: true };
}

/**
 * Returns `true` iff `text` still contains a clinical conclusion expressible by
 * the active lexicon (a condition label, a severity rating, or a prognosis).
 * This is the oracle the guard upholds: for any input, the `text` returned by
 * {@link enforce} satisfies `containsClinicalConclusion(result.text) === false`.
 *
 * Exposed so callers (and tests) can assert the non-diagnostic invariant
 * directly. Pure and deterministic.
 */
export function containsClinicalConclusion(
  text: string,
  lexicon: Partial<NonDiagnosticLexicon> = {},
): boolean {
  const conditionLabels =
    lexicon.conditionLabels ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.conditionLabels;
  const severityTerms =
    lexicon.severityTerms ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.severityTerms;
  const severityPatterns =
    lexicon.severityPatterns ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.severityPatterns;
  const prognosisPatterns =
    lexicon.prognosisPatterns ?? DEFAULT_NON_DIAGNOSTIC_LEXICON.prognosisPatterns;

  const test = (pattern: RegExp): boolean => {
    const probe = new RegExp(pattern.source, pattern.flags.replace(/g/gu, ""));
    return probe.test(text);
  };

  for (const pattern of prognosisPatterns) {
    if (test(pattern)) {
      return true;
    }
  }
  for (const pattern of severityPatterns) {
    if (test(pattern)) {
      return true;
    }
  }
  for (const label of conditionLabels) {
    const regex = termToRegex(label);
    if (regex !== null && test(regex)) {
      return true;
    }
  }
  for (const term of severityTerms) {
    const regex = termToRegex(term);
    if (regex !== null && test(regex)) {
      return true;
    }
  }
  return false;
}
