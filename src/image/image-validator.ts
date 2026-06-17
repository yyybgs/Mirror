/**
 * ImageAttachmentValidator — pure, deterministic validation of the set of
 * Image_Attachments a User attaches to an Entry (R13.1, R13.2).
 *
 * An attachment set is acceptable iff ALL three constraints hold:
 *   1. count   — at most 9 Image_Attachments per Entry (R13.1).
 *   2. size    — every Image_Attachment is at most 10 megabytes (R13.1).
 *   3. format  — every Image_Attachment's format is one of JPEG, PNG, GIF,
 *                or WebP (R13.1).
 *
 * On failure the validator enumerates every violated constraint (so the caller
 * can surface exactly what went wrong) and produces a single message naming the
 * per-Entry count limit (9), the per-image size limit (10MB), and the accepted
 * formats (R13.2). The caller rejects the submission and leaves the Memory_Store
 * unchanged for any set that does not validate `ok: true` (R13.2).
 *
 * This module is intentionally free of I/O and side effects so it can be
 * property-tested in isolation. Validation accepts a loose candidate shape
 * (`format: string`) because the format being checked is precisely the
 * untrusted input that may fall outside the accepted set.
 */

import type { ImageFormat } from "../types/index.js";

/** Inclusive upper bound on Image_Attachments per Entry (R13.1, R13.2). */
export const MAX_IMAGES_PER_ENTRY = 9;

/**
 * Inclusive upper bound on a single Image_Attachment's size, in bytes (R13.1).
 *
 * 10 megabytes is interpreted as 10 mebibytes (10 × 1024 × 1024 = 10485760
 * bytes); an attachment is oversize only when it strictly exceeds this value.
 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Human-readable rendering of {@link MAX_IMAGE_BYTES} used in the message (R13.2). */
export const MAX_IMAGE_SIZE_LABEL = "10MB";

/** The accepted Image_Attachment formats, in disclosure order (R13.1, R13.2). */
export const ACCEPTED_IMAGE_FORMATS: readonly ImageFormat[] = [
  "jpeg",
  "png",
  "gif",
  "webp",
];

/**
 * The minimal shape the validator needs from a candidate Image_Attachment.
 *
 * `format` is typed as `string` (not `ImageFormat`) because the format is the
 * untrusted value under test and may be outside the accepted set (R13.2).
 */
export interface CandidateImageAttachment {
  format: string;
  bytes: number;
}

/**
 * A single violated constraint, carrying enough detail for the caller to point
 * at exactly what failed. `indices` are 0-based positions into the input array.
 */
export type ImageValidationViolation =
  | { kind: "too_many"; count: number; limit: number }
  | { kind: "oversize"; indices: number[]; limit: number }
  | { kind: "bad_format"; indices: number[]; accepted: readonly ImageFormat[] };

/**
 * Result of validating an attachment set.
 *
 * - `ok: true`  — ≤9 images AND each ≤10MB AND every format accepted.
 * - `ok: false` — at least one constraint violated; `violations` enumerates
 *   every violated constraint and `message` names the count limit (9), the
 *   size limit (10MB), and the accepted formats (R13.2).
 */
export type ImageValidationResult =
  | { ok: true }
  | { ok: false; violations: ImageValidationViolation[]; message: string };

/**
 * Returns `true` iff `format` is one of the accepted Image_Attachment formats.
 */
function isAcceptedFormat(format: string): format is ImageFormat {
  return (ACCEPTED_IMAGE_FORMATS as readonly string[]).includes(format);
}

/**
 * Builds the rejection message naming the per-Entry count limit, the per-image
 * size limit, and the accepted formats (R13.2). The text is fixed (independent
 * of which specific constraints were violated) so it always communicates all
 * three limits to the User.
 */
function buildRejectionMessage(): string {
  const formats = ACCEPTED_IMAGE_FORMATS.map((f) => f.toUpperCase()).join(", ");
  return (
    `Each Entry accepts at most ${MAX_IMAGES_PER_ENTRY} images, ` +
    `each no larger than ${MAX_IMAGE_SIZE_LABEL}, ` +
    `in one of these formats: ${formats}.`
  );
}

/**
 * Validates the set of Image_Attachments for a single Entry (R13.1, R13.2).
 *
 * Accepts iff the count is ≤ {@link MAX_IMAGES_PER_ENTRY} AND every attachment
 * is ≤ {@link MAX_IMAGE_BYTES} AND every attachment's format is in
 * {@link ACCEPTED_IMAGE_FORMATS}. An empty set is accepted (a text-only Entry,
 * R13.1).
 *
 * On failure, returns every violated constraint (`too_many`, `oversize` with
 * the offending indices, `bad_format` with the offending indices) plus a single
 * message naming the count limit, the size limit, and the accepted formats. The
 * function is pure and deterministic.
 */
export function validate(
  attachments: readonly CandidateImageAttachment[],
): ImageValidationResult {
  const violations: ImageValidationViolation[] = [];

  // Constraint 1: per-Entry count (R13.1).
  if (attachments.length > MAX_IMAGES_PER_ENTRY) {
    violations.push({
      kind: "too_many",
      count: attachments.length,
      limit: MAX_IMAGES_PER_ENTRY,
    });
  }

  // Constraints 2 & 3: per-image size and format (R13.1).
  const oversizeIndices: number[] = [];
  const badFormatIndices: number[] = [];
  attachments.forEach((attachment, index) => {
    if (attachment.bytes > MAX_IMAGE_BYTES) {
      oversizeIndices.push(index);
    }
    if (!isAcceptedFormat(attachment.format)) {
      badFormatIndices.push(index);
    }
  });

  if (oversizeIndices.length > 0) {
    violations.push({
      kind: "oversize",
      indices: oversizeIndices,
      limit: MAX_IMAGE_BYTES,
    });
  }

  if (badFormatIndices.length > 0) {
    violations.push({
      kind: "bad_format",
      indices: badFormatIndices,
      accepted: ACCEPTED_IMAGE_FORMATS,
    });
  }

  if (violations.length === 0) {
    return { ok: true };
  }

  return { ok: false, violations, message: buildRejectionMessage() };
}
