/**
 * EntryValidator — pure, deterministic validation of a user-submitted Entry's
 * text (R1.2, R1.3, R1.4).
 *
 * This module is intentionally free of I/O and LLM side effects so it can be
 * property-tested in isolation. The client calls `validate` before submission;
 * the Memory_Store is only mutated for inputs that validate `ok: true`.
 *
 * Character counting is by Unicode CODE POINT, not UTF-16 code unit
 * (`String.prototype.length`), so astral-plane characters (emoji, many CJK
 * extension characters, etc.) each count as exactly 1 character (R1.2).
 */

/**
 * Result of validating Entry text.
 *
 * - `ok: true`  — 1..5000 code points AND at least one non-whitespace char.
 * - `ok: false` — rejected; `reason` is `"empty"` (zero code points or only
 *   whitespace) or `"too_long"` (more than 5000 code points). `charCount`
 *   always reports the current code-point count so the UI can surface it
 *   (R1.4) and retain the entered text.
 */
export type EntryValidationResult =
  | { ok: true; charCount: number }
  | { ok: false; reason: "empty" | "too_long"; charCount: number };

/** Inclusive lower bound on accepted Entry length, in Unicode code points (R1.2). */
export const MIN_ENTRY_CODE_POINTS = 1;

/** Inclusive upper bound on accepted Entry length, in Unicode code points (R1.2, R1.4). */
export const MAX_ENTRY_CODE_POINTS = 5000;

/**
 * Counts the number of Unicode code points in `text`.
 *
 * Uses iteration over the string (the string iterator yields one code point at
 * a time, combining surrogate pairs) rather than `text.length`, which counts
 * UTF-16 code units and would over-count astral-plane characters (R1.2).
 */
export function countCharacters(text: string): number {
  let count = 0;
  // The string iterator advances by code point, not by UTF-16 code unit.
  for (const _codePoint of text) {
    count++;
  }
  return count;
}

/**
 * Returns `true` iff `text` contains at least one non-whitespace code point.
 *
 * A wholly-whitespace string (or the empty string) has no content and is
 * rejected as `"empty"` (R1.3).
 */
function hasNonWhitespace(text: string): boolean {
  // `\s` covers Unicode whitespace categories used by the spec's "whitespace".
  return /\S/u.test(text);
}

/**
 * Validates Entry `text` against the length and content rules (R1.2-R1.4).
 *
 * Accepts iff the code-point count is within [1, 5000] inclusive AND the text
 * contains at least one non-whitespace character.
 *
 * Rejection precedence: a string with no non-whitespace content is reported as
 * `"empty"` (the content gate, R1.3) before the length gate; an over-length
 * string carrying content is reported as `"too_long"` (R1.4). The reported
 * `charCount` is always the current Unicode code-point count.
 */
export function validate(text: string): EntryValidationResult {
  const charCount = countCharacters(text);

  if (!hasNonWhitespace(text)) {
    // Zero code points or only whitespace -> content is required (R1.3).
    return { ok: false, reason: "empty", charCount };
  }

  if (charCount > MAX_ENTRY_CODE_POINTS) {
    // Has content but exceeds the maximum length (R1.4).
    return { ok: false, reason: "too_long", charCount };
  }

  // 1..5000 code points AND at least one non-whitespace char (R1.2).
  return { ok: true, charCount };
}
