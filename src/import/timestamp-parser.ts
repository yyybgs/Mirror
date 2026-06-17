/**
 * TimestampParser — pure, deterministic parsing of a Unified_Message's original
 * timestamp into epoch milliseconds (R14.12).
 *
 * The Import_Adapter stamps each derived Emotional_Event with the contributing
 * message's ORIGINAL timestamp rather than the import time (R14.3). Chat exports
 * carry timestamps in a variety of shapes, so this module accepts the common
 * forms and is otherwise conservative: when a value is missing or cannot be
 * confidently interpreted it returns `null`, and the caller skips that message
 * and counts it as skipped (R14.12) rather than guessing a wrong instant.
 *
 * This module is intentionally free of I/O and LLM side effects so it can be
 * reasoned about and tested in isolation. It is pure and deterministic: the
 * same input always yields the same result.
 */

/**
 * The kinds of raw timestamp values a chat export may carry for a single
 * message. `null`/`undefined`/empty/whitespace all represent a missing
 * timestamp (R14.12).
 */
export type TimestampInput = string | number | null | undefined;

/**
 * Boundary (in absolute value) used to disambiguate epoch SECONDS from epoch
 * MILLISECONDS for bare numeric inputs.
 *
 * Contemporary instants are ~1.7e9 in seconds and ~1.7e12 in milliseconds. A
 * threshold of 1e12 treats any magnitude below it as seconds (covering second
 * timestamps up to roughly the year 33658) and any magnitude at or above it as
 * milliseconds (covering millisecond timestamps from roughly the year 2001
 * onward). This is the conventional heuristic for chat-export epoch fields.
 */
const SECONDS_VS_MILLIS_THRESHOLD = 1e12;

/**
 * Matches a bare numeric string (an epoch value), with an optional sign and an
 * optional fractional part. Handled explicitly so a value like `"1000"` is read
 * as an epoch rather than being misinterpreted by `Date.parse` as a calendar
 * year.
 */
const NUMERIC_STRING = /^[+-]?\d+(?:\.\d+)?$/;

/**
 * Parses a raw timestamp into epoch milliseconds, or returns `null` when the
 * input is missing or unparseable (R14.12).
 *
 * Recognized forms:
 * - Missing — `null`, `undefined`, the empty string, or whitespace-only → `null`.
 * - Numeric epoch — a `number` or a bare numeric string. Magnitudes below
 *   {@link SECONDS_VS_MILLIS_THRESHOLD} are treated as SECONDS and scaled to
 *   milliseconds; larger magnitudes are treated as MILLISECONDS as-is.
 *   Fractional values are truncated to whole milliseconds. Non-finite numbers
 *   (`NaN`, `±Infinity`) are unparseable → `null`.
 * - Date-time strings — ISO 8601 and other forms accepted by the runtime's
 *   standard date parser (e.g. `"2021-01-01T08:30:00Z"`, `"2021-01-01 08:30"`).
 *   An unrecognized string yields `null`.
 *
 * The result is a finite number of milliseconds since the Unix epoch (which may
 * be negative for instants before 1970).
 */
export function parse(input: TimestampInput): number | null {
  // Missing timestamp (R14.12).
  if (input === null || input === undefined) {
    return null;
  }

  if (typeof input === "number") {
    return fromEpochNumber(input);
  }

  const trimmed = input.trim();
  if (trimmed === "") {
    // Whitespace-only / empty is a missing timestamp (R14.12).
    return null;
  }

  // A bare numeric string is an epoch value; resolve it before falling back to
  // calendar parsing so e.g. "1000" is not read as the year 1000.
  if (NUMERIC_STRING.test(trimmed)) {
    return fromEpochNumber(Number(trimmed));
  }

  // ISO 8601 and other common date-time strings.
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Normalizes a numeric epoch value to whole epoch milliseconds, disambiguating
 * seconds from milliseconds by magnitude. Returns `null` for non-finite input.
 */
function fromEpochNumber(value: number): number | null {
  if (!Number.isFinite(value)) {
    return null;
  }

  const millis =
    Math.abs(value) < SECONDS_VS_MILLIS_THRESHOLD ? value * 1000 : value;

  // Collapse fractional milliseconds to a whole-millisecond instant.
  return Math.trunc(millis);
}
