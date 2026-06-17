/**
 * Insight selection — pure, deterministic dismissal handling and candidate
 * filtering for the gentle reflection of Insights (R5.3).
 *
 * WHERE the User dismisses (or indicates disagreement with) an Insight, Mirror
 * records the User's response and SHALL continue without repeating the dismissed
 * Insight "in the same form" (R5.3). This module is the side-effect-free core of
 * that behaviour, split into two pure functions:
 *
 *  - {@link recordDismissal} stamps an Insight as dismissed: it sets
 *    `user_response` to `"dismissed"` and ensures the Insight carries a
 *    `dismissal_fingerprint` — the suppression key that captures the Insight's
 *    "form" (R5.3). The input Insight is never mutated; a new record is returned.
 *
 *  - {@link selectCandidates} filters a list of candidate Insights to be
 *    presented, excluding any candidate whose `dismissal_fingerprint` matches the
 *    fingerprint of a previously dismissed Insight, so a dismissed Insight is not
 *    re-presented in the same form (R5.3).
 *
 * The "form" of an Insight is captured by its {@link computeDismissalFingerprint}
 * — a deterministic function of the pattern the Insight is about (`pattern_key`)
 * and its normalized observation text (`description`). Two Insights that describe
 * the same pattern in the same words share a fingerprint and are therefore
 * treated as the same form; an Insight about a different pattern, or re-phrased
 * differently, gets a distinct fingerprint and may still be presented.
 *
 * Everything here is pure: no I/O, no LLM, no mutation of inputs, and fully
 * deterministic for the same arguments — so it can be property-tested in
 * isolation (Property 11).
 */

import type { Insight } from "@/types/index";

/**
 * Separator joining the fingerprint components. Chosen as a control character
 * unlikely to appear in `pattern_key` or `description`, so distinct
 * (pattern_key, description) pairs cannot collide by concatenation alone.
 */
const FINGERPRINT_SEPARATOR = "\u0000";

/**
 * Compute the `dismissal_fingerprint` capturing an Insight's "form" (R5.3).
 *
 * The fingerprint is a deterministic, normalized function of the pattern the
 * Insight is about (`pattern_key`) and its observation text (`description`).
 * Normalization trims surrounding whitespace, collapses internal whitespace runs
 * to a single space, and lower-cases the text, so Insights that differ only in
 * incidental whitespace or letter casing are recognized as the same form. The
 * components are joined by a separator that cannot appear in normal text, so two
 * different (pattern_key, description) pairs never collide.
 *
 * Pure and deterministic: the same Insight content always yields the same
 * fingerprint, and the input is never mutated.
 */
export function computeDismissalFingerprint(
  insight: Pick<Insight, "pattern_key" | "description">,
): string {
  const pattern = normalize(insight.pattern_key);
  const description = normalize(insight.description);
  return `${pattern}${FINGERPRINT_SEPARATOR}${description}`;
}

/**
 * Record the User's dismissal of an Insight (R5.3).
 *
 * Returns a new Insight that is identical to `insight` except that its
 * `user_response` is set to `"dismissed"` and it carries a
 * `dismissal_fingerprint`. An explicit `fingerprint` may be supplied; otherwise
 * the Insight's existing `dismissal_fingerprint` is preserved if present, and
 * failing that one is computed from the Insight's form via
 * {@link computeDismissalFingerprint}. The input Insight is never mutated.
 */
export function recordDismissal(insight: Insight, fingerprint?: string): Insight {
  const dismissal_fingerprint =
    fingerprint ?? insight.dismissal_fingerprint ?? computeDismissalFingerprint(insight);
  return {
    ...insight,
    user_response: "dismissed",
    dismissal_fingerprint,
  };
}

/**
 * Select the Insights eligible to be presented, excluding any candidate that
 * repeats a previously dismissed Insight in the same form (R5.3).
 *
 * A suppression set of fingerprints is built from `dismissed`: every Insight in
 * `dismissed` whose `user_response` is `"dismissed"` contributes its
 * `dismissal_fingerprint` (or, if absent, a fingerprint computed from its form
 * via {@link computeDismissalFingerprint}). A candidate is excluded when its own
 * fingerprint — its `dismissal_fingerprint` if set, otherwise one computed from
 * its form — is in that suppression set.
 *
 * Surviving candidates are returned in their original input order, with the
 * input arrays never mutated. Pure and deterministic for the same inputs.
 */
export function selectCandidates(
  candidates: readonly Insight[],
  dismissed: readonly Insight[],
): Insight[] {
  const suppressed = new Set<string>();
  for (const insight of dismissed) {
    if (insight.user_response !== "dismissed") {
      continue;
    }
    suppressed.add(fingerprintOf(insight));
  }

  return candidates.filter((candidate) => !suppressed.has(fingerprintOf(candidate)));
}

/**
 * The fingerprint of an Insight for suppression purposes: its stored
 * `dismissal_fingerprint` when present, otherwise one derived from its form.
 */
function fingerprintOf(insight: Insight): string {
  return insight.dismissal_fingerprint ?? computeDismissalFingerprint(insight);
}

/**
 * Normalize a text component for fingerprinting: trim, collapse internal
 * whitespace to single spaces, and lower-case. Deterministic and pure.
 */
function normalize(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}
