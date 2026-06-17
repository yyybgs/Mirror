/**
 * Proactive_Care scheduler — the deterministic shell that turns a single scheduled
 * Proactive_Care evaluation into a delivered outreach and a persisted
 * OutreachRecord (R6.1, R6.2).
 *
 * This module is the side-effecting orchestration layer around the pure decision
 * core in {@link shouldReachOut}. A scheduler tick calls
 * {@link evaluateAndDeliver} once: it asks the decision core whether Mirror should
 * reach out *now* (passing the current settings, the time of the User's most
 * recent interaction, the current time, the outreach log, whether the most-recent
 * emotional state matches a configured trigger, and the candidate outreach
 * fingerprint), and:
 *
 *  - WHEN the decision is to reach out, it delivers either a greeting or a
 *    reflected Insight — the `kind` chosen by the decision core (R6.1, R6.6) —
 *    and persists a matching {@link OutreachRecord} via the injected narrow store
 *    seam so the delivery counts toward the Care_Frequency_Limit on subsequent
 *    ticks (R6.2). It returns `{ delivered: true, record }`.
 *  - WHEN the decision is *not* to reach out, it performs no delivery and no
 *    persistence and returns `{ delivered: false, reason }`, surfacing the
 *    decision core's reason (disabled / not due / at limit / duplicate).
 *
 * The Care_Frequency_Limit (R6.2) is enforced entirely by {@link shouldReachOut}
 * via its rolling-24h-window count over the outreach log; the scheduler only has
 * to feed it the current log and persist newly delivered outreach so the count
 * stays accurate across ticks. The only effects — reading the clock, minting an
 * id, and writing the record — are isolated behind the injected `now`,
 * `newOutreachId`, and `store` seams, so a single evaluation is fully
 * deterministic and unit-testable given mocked dependencies.
 */

import {
  shouldReachOut,
  type CareReason,
  type CareSettings,
} from "@/care/proactive-care";
import type { Insight, OutreachRecord } from "@/types/index";

/**
 * The narrow persistence seam the scheduler depends on (R6.2). It exposes exactly
 * one operation — persist a delivered {@link OutreachRecord} — so the rolling
 * outreach window stays accurate on subsequent evaluations. Implementations may
 * be synchronous or asynchronous; the scheduler awaits the result either way.
 */
export interface OutreachStore {
  /** Persist a delivered outreach record to the Memory_Store (R6.2, R6.7). */
  putOutreachRecord(record: OutreachRecord): void | Promise<void>;
}

/**
 * The injected dependencies for one scheduled evaluation. Isolating the clock,
 * the id source, and the store behind seams keeps {@link evaluateAndDeliver}
 * deterministic and testable with mocks.
 */
export interface SchedulerDeps {
  /** Injected clock supplying the current time (ms); the rolling window ends here. */
  now: () => number;
  /** Injected id source supplying the new record's `outreach_id`. */
  newOutreachId: () => string;
  /** The persistence seam for the newly delivered outreach (R6.2). */
  store: OutreachStore;
}

/**
 * The state a single Proactive_Care evaluation reads (R6.1-R6.3, R6.6, R6.7).
 *
 * This mirrors the inputs of {@link shouldReachOut} except for `now`, which is
 * read from the injected clock so the scheduler controls time consistently for
 * both the decision and the persisted `delivered_at`.
 */
export interface EvaluationInput {
  /** The account this evaluation is for; written to the record's `user_id`. */
  userId: string;
  /** Current Proactive_Care configuration (R6.3, R6.1, R6.2). */
  settings: CareSettings;
  /** Timestamp (ms) of the User's most recent interaction (R6.1). */
  lastInteractionAt: number;
  /**
   * The outreach log — every delivered/dismissed/ignored record counts toward the
   * Care_Frequency_Limit when it falls within the rolling 24h window (R6.2, R6.7).
   */
  outreachLog: OutreachRecord[];
  /**
   * True iff the User's most-recently recorded emotional state matches a
   * configured trigger condition (R6.6). When true, the delivered outreach is a
   * reflected Insight rather than a greeting.
   */
  emotionTrigger: boolean;
  /**
   * The `pattern_fingerprint` of the outreach being considered (R6.7). When an
   * outreach with the same fingerprint already exists within the current window,
   * the decision core suppresses this candidate as a duplicate. When omitted, no
   * repeat suppression applies and the persisted record carries no fingerprint.
   */
  candidateFingerprint?: string;
  /**
   * The reflected Insight to deliver when the decision yields an `"insight"`
   * outreach (R6.6). Optional: when provided and the delivered `kind` is
   * `"insight"`, it is echoed back on the result so the caller can render it as
   * the outreach payload. Ignored for greetings.
   */
  reflectedInsight?: Insight;
}

/**
 * The outcome of one scheduled evaluation.
 *
 * On delivery, `record` is the persisted {@link OutreachRecord}, and
 * `reflectedInsight` carries the Insight payload when the delivered outreach was
 * an Insight and one was supplied. On no-delivery, `reason` is the decision
 * core's structured reason.
 */
export type EvaluationResult =
  | { delivered: true; record: OutreachRecord; reflectedInsight?: Insight }
  | { delivered: false; reason: CareReason };

/**
 * Run a single scheduled Proactive_Care evaluation and, when due, deliver and
 * persist the outreach (R6.1, R6.2, R6.6).
 *
 * Steps:
 *  1. Read the current time from the injected clock and ask {@link shouldReachOut}
 *     whether outreach should fire now — this enforces the enabled gate (R6.3),
 *     the inactivity / emotion-trigger due check (R6.1, R6.6), the
 *     Care_Frequency_Limit over the rolling 24h window (R6.2), and duplicate
 *     suppression (R6.7).
 *  2. WHEN the decision declines, return `{ delivered: false, reason }` without
 *     any side effect.
 *  3. WHEN the decision fires, assemble an {@link OutreachRecord} — a fresh id,
 *     the evaluation's user, the `kind` chosen by the decision core (a greeting,
 *     or a reflected Insight on an emotion trigger), `delivered_at` set to the
 *     evaluated `now`, the candidate `pattern_fingerprint`, and status
 *     `"delivered"` — persist it through the injected store so it counts toward
 *     the limit on later ticks (R6.2), and return `{ delivered: true, record }`
 *     (attaching the reflected Insight payload when the outreach is an Insight).
 *
 * Deterministic given the same input and mocked `now` / `newOutreachId` / `store`.
 * Inputs are not mutated.
 */
export async function evaluateAndDeliver(
  input: EvaluationInput,
  deps: SchedulerDeps,
): Promise<EvaluationResult> {
  const now = deps.now();

  const decision = shouldReachOut({
    settings: input.settings,
    lastInteractionAt: input.lastInteractionAt,
    now,
    outreachLog: input.outreachLog,
    emotionTrigger: input.emotionTrigger,
    candidateFingerprint: input.candidateFingerprint,
  });

  // No outreach is due/allowed this tick: no delivery, no persistence (R6.1-R6.3, R6.7).
  if (!decision.reachOut || decision.kind === undefined) {
    return { delivered: false, reason: decision.reason };
  }

  // Outreach fires: build the record for the kind the decision core chose — a
  // greeting (R6.1) or a reflected Insight on an emotion trigger (R6.6).
  const record: OutreachRecord = {
    outreach_id: deps.newOutreachId(),
    user_id: input.userId,
    delivered_at: now,
    kind: decision.kind,
    ...(input.candidateFingerprint !== undefined
      ? { pattern_fingerprint: input.candidateFingerprint }
      : {}),
    status: "delivered",
  };

  // Persist so the delivery counts toward the Care_Frequency_Limit window on
  // subsequent evaluations (R6.2, R6.7).
  await deps.store.putOutreachRecord(record);

  // Attach the reflected Insight payload when an Insight was delivered (R6.6).
  if (decision.kind === "insight" && input.reflectedInsight !== undefined) {
    return { delivered: true, record, reflectedInsight: input.reflectedInsight };
  }

  return { delivered: true, record };
}
