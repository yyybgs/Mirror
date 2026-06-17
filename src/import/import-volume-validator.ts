/**
 * ImportVolumeValidator — pure, deterministic enforcement of the per-import
 * volume caps for a Chat_Import operation (R14.6).
 *
 * A single import is accepted iff it carries no more than 10000 Unified_Message
 * records AND no more than 25 megabytes of total input data. When either cap is
 * exceeded the import is rejected; the caller leaves the Memory_Store unchanged
 * and surfaces the returned `message`, which always states both the message and
 * size limits (R14.6).
 *
 * This module performs no I/O and has no side effects so it can be reasoned
 * about and tested in isolation. Both caps are evaluated independently, so a
 * single input may violate one or both at once.
 */

/** Inclusive upper bound on Unified_Message records accepted in one import (R14.6). */
export const MAX_IMPORT_MESSAGES = 10000;

/**
 * Inclusive upper bound on total input size accepted in one import, in bytes
 * (R14.6). 25 megabytes expressed as 25 * 1024 * 1024 = 26_214_400 bytes.
 */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

/**
 * A cap that an import can exceed.
 *
 * - `"too_many_messages"` — more than {@link MAX_IMPORT_MESSAGES} records.
 * - `"too_large"`         — more than {@link MAX_IMPORT_BYTES} total bytes.
 */
export type ImportVolumeViolation = "too_many_messages" | "too_large";

/**
 * Result of validating an import's volume.
 *
 * - `ok: true`  — both caps are satisfied.
 * - `ok: false` — at least one cap is exceeded. `reasons` enumerates every
 *   violated cap (message cap first when both are exceeded), and `message`
 *   states both per-import limits for display (R14.6).
 */
export type ImportVolumeResult =
  | { ok: true }
  | { ok: false; reasons: ImportVolumeViolation[]; message: string };

/**
 * Human-readable statement of both per-import limits, surfaced on rejection
 * (R14.6). Stated unconditionally so the user always sees both caps regardless
 * of which one(s) they crossed.
 */
const LIMITS_MESSAGE =
  `Imports are limited to ${MAX_IMPORT_MESSAGES} messages and 25MB of total ` +
  `data per import. This file exceeds the limit and was not imported.`;

/**
 * Validates an import's volume against the per-import caps (R14.6).
 *
 * Accepts iff `messageCount <= MAX_IMPORT_MESSAGES` AND
 * `totalBytes <= MAX_IMPORT_BYTES`. On rejection, `reasons` lists every cap that
 * was exceeded and `message` states both limits.
 *
 * Pure and deterministic: the output depends only on the two numeric inputs.
 */
export function validate(
  messageCount: number,
  totalBytes: number,
): ImportVolumeResult {
  const reasons: ImportVolumeViolation[] = [];

  if (messageCount > MAX_IMPORT_MESSAGES) {
    reasons.push("too_many_messages");
  }
  if (totalBytes > MAX_IMPORT_BYTES) {
    reasons.push("too_large");
  }

  if (reasons.length > 0) {
    return { ok: false, reasons, message: LIMITS_MESSAGE };
  }

  return { ok: true };
}
