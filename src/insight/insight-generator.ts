/**
 * Insight_Generator — assembly of a grounded, non-prescriptive, non-clinical
 * Insight from the User's accumulated themed memory records (R4.2–R4.6).
 *
 * The Insight_Generator embodies the "deterministic shell around a
 * non-deterministic core" principle: the *decision* to generate, the *selection*
 * of the pattern, the *citation* of supporting records, and the *assembly* of the
 * Insight record (its id, timestamp, references, and structure) are all pure and
 * deterministic, while the only non-deterministic part — drafting the observation
 * prose — is isolated behind an injectable {@link InsightDrafter} (the LLM seam),
 * stubbed here by a deterministic default so the module is testable in isolation.
 *
 * Behaviour, tied to the acceptance criteria:
 *  - **Eligibility gate (R4.6 / R4.1).** {@link generate} runs only when the
 *    memory exhibits a recurring pattern — some theme, emotional state, or
 *    referenced person shared by at least {@link INSIGHT_PATTERN_THRESHOLD} (3)
 *    distinct records. When no pattern crosses that threshold, it returns `null`
 *    and no Insight is produced.
 *  - **Grounded citation (R4.2).** When eligible, the produced Insight cites the
 *    specific records that actually exhibit the chosen pattern via
 *    `supporting_record_ids`; this set is guaranteed to contain at least 3
 *    distinct ids, every one of which exhibits the pattern.
 *  - **Non-prescriptive, non-clinical phrasing (R4.3, R4.4).** The drafted
 *    `description` is phrased as an observation about the User's own recorded
 *    patterns (never advice or instruction), and is always passed through the
 *    Non-Diagnostic Guard's {@link enforce} backstop so no clinical condition
 *    label, severity rating, or prognosis can survive into the Insight.
 *  - **Generation timestamp + references (R4.5).** The Insight records its
 *    `generated_at` time (from an injected clock for determinism) and the
 *    references to its supporting records, so it can be persisted in the
 *    Memory_Store with the time of generation and its grounding.
 *
 * Pure aside from the injected `now` / `newId` / `draft` seams: no I/O, no direct
 * LLM call, and no mutation of inputs. Given the same records and the same
 * injected functions, it returns the same Insight.
 */

import {
  INSIGHT_PATTERN_THRESHOLD,
  eligiblePatterns,
  type PatternKey,
  type ThemedRecord,
} from "@/memory/insight-eligibility";
import { enforce, type NonDiagnosticLexicon } from "@/guard/non-diagnostic-guard";
import type { Insight } from "@/types/index";

/**
 * The context handed to an {@link InsightDrafter} to phrase an Insight's
 * observation text. Carries the chosen pattern, the (>=3) supporting record ids
 * that exhibit it, and the user the Insight is for.
 */
export interface InsightDraftContext {
  /** The recurring pattern the Insight is about (theme / emotional state / person). */
  pattern: PatternKey;
  /** The ids of the (>=3) records that exhibit `pattern`, in input order. */
  supporting: readonly string[];
  /** The account the Insight is being generated for. */
  userId: string;
}

/**
 * The injectable drafting seam (the LLM prose step), STUBBED by
 * {@link defaultInsightDrafter} so this module never calls a model directly.
 *
 * A drafter receives the {@link InsightDraftContext} and returns the raw
 * observation text for the Insight. The text is expected to be a non-prescriptive
 * observation about the User's own recorded patterns (R4.3); whatever it returns
 * is unconditionally passed through the Non-Diagnostic Guard before it becomes the
 * Insight's `description`, so the non-clinical guarantee (R4.4) holds regardless
 * of what a drafter produces.
 */
export type InsightDrafter = (context: InsightDraftContext) => string;

/**
 * Options for {@link generate}. The `now` and `newId` seams make generation
 * deterministic and testable; `draft` and `lexicon` make the LLM prose and the
 * clinical lexicon injectable/mockable.
 */
export interface GenerateOptions {
  /** The account the Insight is generated for; written to `user_id`. */
  userId: string;
  /** Injected clock supplying the generation time written to `generated_at` (R4.5). */
  now: () => number;
  /** Injected id generator supplying the new Insight's `insight_id`. */
  newId: () => string;
  /**
   * The drafting seam (stubbed LLM prose). Defaults to
   * {@link defaultInsightDrafter}, a deterministic non-prescriptive phrasing.
   */
  draft?: InsightDrafter;
  /**
   * Optional overrides for the Non-Diagnostic Guard lexicon used to sanitize the
   * drafted text; any category omitted falls back to the guard's built-in default.
   */
  lexicon?: Partial<NonDiagnosticLexicon>;
}

/**
 * A stable, human-readable string identity for a {@link PatternKey}, written to
 * the Insight's `pattern_key`. The `kind` prefix keeps a theme named "x" distinct
 * from a person named "x", and ties into the dismissal fingerprinting that uses
 * `pattern_key` (see insight-selection).
 */
export function patternKeyToString(pattern: PatternKey): string {
  return `${pattern.kind}:${pattern.value}`;
}

/**
 * Build a non-prescriptive, observational draft for an Insight (R4.3).
 *
 * This is the deterministic STUB standing in for the LLM drafting step. It phrases
 * the finding strictly as an observation about the User's OWN recorded patterns —
 * "Across N of your records, ..." — never as advice, instruction, or a "you
 * should". A real deployment injects an LLM-backed drafter instead; the assembly
 * and guarantees in {@link generate} are identical either way.
 */
export function defaultInsightDrafter(context: InsightDraftContext): string {
  const count = context.supporting.length;
  switch (context.pattern.kind) {
    case "theme":
      return `Across ${count} of your records, the theme of "${context.pattern.value}" keeps coming up.`;
    case "state":
      return `Across ${count} of your records, you've described feeling ${context.pattern.value}.`;
    case "person":
      return `Across ${count} of your records, ${context.pattern.value} comes up again and again.`;
  }
}

/**
 * Generate an Insight from the User's themed memory records, or `null` when the
 * memory does not yet exhibit a qualifying pattern (R4.2–R4.6).
 *
 * The function is the deterministic gate-and-assembly described in the module
 * doc:
 *  1. Find the candidate patterns shared by at least {@link INSIGHT_PATTERN_THRESHOLD}
 *     (3) distinct records via {@link eligiblePatterns}; if there are none, return
 *     `null` — no pattern crosses 3 records, so no Insight is generated (R4.6).
 *  2. Otherwise choose the first eligible pattern (deterministic, by first
 *     appearance) and take its supporting record ids — guaranteed to be >=3
 *     distinct ids, each of which exhibits the pattern (R4.2).
 *  3. Draft an observational description via the injected (stubbed) drafter
 *     (R4.3) and pass it through the Non-Diagnostic Guard so the stored text
 *     carries no clinical conclusion (R4.4).
 *  4. Assemble the Insight with a fresh id, the chosen pattern key, the supporting
 *     references, and the injected generation timestamp (R4.5).
 *
 * Pure aside from the injected `now`/`newId`/`draft` seams; inputs are not mutated.
 */
export function generate(
  records: readonly ThemedRecord[],
  options: GenerateOptions,
): Insight | null {
  const candidates = eligiblePatterns([...records]);

  // Only patterns genuinely crossing the 3-record threshold may produce an
  // Insight; otherwise no Insight is generated (R4.6).
  const candidate = candidates.find(
    (c) => c.supporting.length >= INSIGHT_PATTERN_THRESHOLD,
  );
  if (candidate === undefined) {
    return null;
  }

  const draft = options.draft ?? defaultInsightDrafter;
  const rawDescription = draft({
    pattern: candidate.pattern,
    supporting: candidate.supporting,
    userId: options.userId,
  });

  // Unconditional non-diagnostic backstop: the stored description is guaranteed
  // free of any clinical conclusion expressible by the active lexicon (R4.4).
  const description = enforce(rawDescription, options.lexicon ?? {}).text;

  return {
    insight_id: options.newId(),
    user_id: options.userId,
    description,
    supporting_record_ids: [...candidate.supporting],
    pattern_key: patternKeyToString(candidate.pattern),
    generated_at: options.now(),
    user_response: "none",
  };
}
