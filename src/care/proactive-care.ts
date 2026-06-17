/**
 * Proactive_Care — pure, deterministic outreach decision logic (R6).
 *
 * Mirror may initiate contact (a greeting or a reflected Insight) at appropriate
 * moments rather than only responding to the User (R6.1, R6.6). This module is
 * the side-effect-free decision core: it takes the current settings, the time of
 * the User's most recent interaction, the current time, the outreach log, and
 * whether the most-recent emotional state matches a configured trigger, and
 * decides whether outreach should fire now. All state (settings, `now`, the log)
 * is passed in, so the decision is fully deterministic and property-testable in
 * isolation from scheduling, storage, and the LLM.
 *
 * The decision enforces four constraints:
 *  - Outreach fires only WHERE Proactive_Care is enabled (R6.3); a disabled
 *    setting suppresses all outreach.
 *  - Outreach is due only when the elapsed time since the most recent interaction
 *    has reached the configured inactivity threshold (R6.1), OR the most-recent
 *    emotional state matches a configured trigger condition (R6.6).
 *  - Outreach is bounded by the Care_Frequency_Limit within a rolling 24-hour
 *    window (R6.2); EVERY delivered, dismissed, or ignored outreach in that
 *    window counts toward the limit (R6.2, R6.7).
 *  - The same outreach is not re-initiated within the current window: a candidate
 *    whose `pattern_fingerprint` matches one already in the window is suppressed
 *    (R6.7).
 */

import type { OutreachRecord } from "../types/index";

/** The length of the rolling outreach-frequency window: 24 hours (R6.2, R6.7). */
export const CARE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Milliseconds per hour, used to convert the inactivity threshold to a duration. */
const MS_PER_HOUR = 60 * 60 * 1000;

/**
 * The Proactive_Care configuration relevant to the outreach decision (R6.3, R6.1,
 * R6.2). This is the decision-relevant subset of the persisted {@link Settings}:
 *  - `enabled` mirrors `proactive_care_enabled` (R6.3, R6.4),
 *  - `inactivityThresholdHours` mirrors `inactivity_threshold_hours` (4..72,
 *    default 24) (R6.1), and
 *  - `careFrequencyLimit` mirrors `care_frequency_limit` (0..10, default 3) (R6.2).
 */
export interface CareSettings {
  /** WHERE false, no outreach is ever initiated (R6.3, R6.4). */
  enabled: boolean;
  /** Elapsed-inactivity threshold in hours; 4..72, default 24 (R6.1). */
  inactivityThresholdHours: number;
  /** Max outreach messages per rolling 24h window; 0..10, default 3 (R6.2, R6.4). */
  careFrequencyLimit: number;
}

/** Inputs to a single Proactive_Care outreach decision (R6.1-R6.3, R6.6, R6.7). */
export interface ReachOutInput {
  /** Current Proactive_Care configuration (R6.3, R6.1, R6.2). */
  settings: CareSettings;
  /** Timestamp (ms) of the User's most recent interaction (R6.1). */
  lastInteractionAt: number;
  /** The current time (ms); the rolling window ends here (R6.1, R6.2). */
  now: number;
  /**
   * The outreach log. Every record — whether `delivered`, `dismissed`, or
   * `ignored` — counts toward the Care_Frequency_Limit when it falls within the
   * rolling 24h window (R6.2, R6.7).
   */
  outreachLog: OutreachRecord[];
  /**
   * True iff the User's most-recently recorded emotional state matches a
   * configured trigger condition (R6.6). When true, outreach is "due" even if
   * the inactivity threshold has not yet been reached.
   */
  emotionTrigger: boolean;
  /**
   * The `pattern_fingerprint` of the outreach being considered. WHEN an outreach
   * with the same fingerprint already exists within the current 24h window, this
   * candidate is suppressed so the same outreach is not re-initiated (R6.7).
   * When omitted, no repeat suppression is applied.
   */
  candidateFingerprint?: string;
}

/** Why outreach did or did not fire — the structured outcome of the decision. */
export type CareReason =
  /** Proactive_Care is disabled (R6.3). */
  | "disabled"
  /** Neither the inactivity threshold nor an emotion trigger holds (R6.1, R6.6). */
  | "not_due"
  /** The Care_Frequency_Limit for the rolling window has been reached (R6.2). */
  | "at_limit"
  /** A matching `pattern_fingerprint` already exists in the window (R6.7). */
  | "duplicate"
  /** Due because the inactivity threshold has been reached (R6.1). */
  | "inactivity"
  /** Due because the most-recent emotional state matches a trigger (R6.6). */
  | "emotion_trigger";

/** The structured decision returned by {@link shouldReachOut} (R6.1-R6.3, R6.6, R6.7). */
export interface CareDecision {
  /** True iff outreach should fire now under all four constraints. */
  reachOut: boolean;
  /** The deciding reason — the gate that fired, or why outreach was due. */
  reason: CareReason;
  /**
   * The kind of outreach to deliver when `reachOut` is true: a reflected Insight
   * when an emotion trigger holds (R6.6), otherwise a greeting (R6.1). Undefined
   * when `reachOut` is false.
   */
  kind?: OutreachRecord["kind"];
  /** The number of in-window outreach records counted against the limit (R6.2). */
  inWindowCount: number;
}

/**
 * Count every outreach in the rolling 24-hour window ending at `now`, i.e.
 * records whose `delivered_at` lies in the inclusive interval
 * `[now - CARE_WINDOW_MS, now]` (R6.2). EVERY outreach counts regardless of
 * status — `delivered`, `dismissed`, and `ignored` all count toward the
 * Care_Frequency_Limit (R6.7). Records outside the window (older than 24h or
 * stamped after `now`) are not counted. Pure and deterministic for the same
 * log and `now`.
 */
export function countInWindow(log: OutreachRecord[], now: number): number {
  const windowStart = now - CARE_WINDOW_MS;
  let count = 0;
  for (const record of log) {
    if (record.delivered_at >= windowStart && record.delivered_at <= now) {
      count += 1;
    }
  }
  return count;
}

/**
 * Decide whether a Proactive_Care outreach should fire now (R6.1-R6.3, R6.6, R6.7).
 *
 * The constraints are evaluated in order, and the first one that fails determines
 * the returned reason:
 *  1. Disabled — WHERE Proactive_Care is disabled, no outreach is initiated (R6.3).
 *  2. Not due — outreach is due only when the elapsed time since the most recent
 *     interaction has reached the inactivity threshold (R6.1) OR the most-recent
 *     emotional state matches a configured trigger (R6.6). When neither holds the
 *     outreach is not due.
 *  3. At limit — outreach is bounded by the Care_Frequency_Limit within the rolling
 *     24h window; when the in-window count has reached the limit no further outreach
 *     fires (R6.2). A limit of 0 therefore suppresses all outreach.
 *  4. Duplicate — when the candidate's `pattern_fingerprint` already appears on an
 *     in-window outreach, the same outreach is not re-initiated (R6.7).
 *
 * When all constraints pass, outreach fires: the `kind` is an Insight when an
 * emotion trigger holds (R6.6) and a greeting otherwise (R6.1). Pure and
 * deterministic for the same input.
 */
export function shouldReachOut(input: ReachOutInput): CareDecision {
  const { settings, lastInteractionAt, now, outreachLog, emotionTrigger } = input;
  const inWindowCount = countInWindow(outreachLog, now);

  // (R6.3) Disabled Proactive_Care never initiates outreach.
  if (!settings.enabled) {
    return { reachOut: false, reason: "disabled", inWindowCount };
  }

  // (R6.1, R6.6) Outreach is due on inactivity OR an emotion trigger.
  const inactivityThresholdMs = settings.inactivityThresholdHours * MS_PER_HOUR;
  const elapsed = now - lastInteractionAt;
  const pastInactivityThreshold = elapsed >= inactivityThresholdMs;
  const due = pastInactivityThreshold || emotionTrigger;
  if (!due) {
    return { reachOut: false, reason: "not_due", inWindowCount };
  }

  // (R6.2) Respect the Care_Frequency_Limit over the rolling 24h window.
  if (inWindowCount >= settings.careFrequencyLimit) {
    return { reachOut: false, reason: "at_limit", inWindowCount };
  }

  // (R6.7) Suppress a repeat of an outreach already delivered in the window.
  if (
    input.candidateFingerprint !== undefined &&
    hasFingerprintInWindow(outreachLog, now, input.candidateFingerprint)
  ) {
    return { reachOut: false, reason: "duplicate", inWindowCount };
  }

  // All constraints satisfied: fire outreach. An emotion trigger reflects an
  // Insight (R6.6); otherwise deliver a greeting (R6.1).
  return {
    reachOut: true,
    reason: emotionTrigger ? "emotion_trigger" : "inactivity",
    kind: emotionTrigger ? "insight" : "greeting",
    inWindowCount,
  };
}

/**
 * True iff an outreach with the given `pattern_fingerprint` falls within the
 * rolling 24h window ending at `now` (R6.7). Used to suppress re-initiating the
 * same outreach within the current window. Pure and deterministic.
 */
function hasFingerprintInWindow(
  log: OutreachRecord[],
  now: number,
  fingerprint: string,
): boolean {
  const windowStart = now - CARE_WINDOW_MS;
  for (const record of log) {
    if (
      record.pattern_fingerprint === fingerprint &&
      record.delivered_at >= windowStart &&
      record.delivered_at <= now
    ) {
      return true;
    }
  }
  return false;
}
