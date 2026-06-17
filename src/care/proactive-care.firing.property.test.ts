// Feature: life-emotion-companion, Property 14: Proactive care fires only when enabled, inactive past threshold, and under limit
//
// Property 14: For any care settings, most-recent-interaction time, current
// time, outreach log, emotion-trigger flag, and candidate fingerprint,
// `shouldReachOut` returns `reachOut: true` IF AND ONLY IF ALL of the following
// hold simultaneously:
//   1. Proactive_Care is enabled                                         (R6.3)
//   2. outreach is due — the elapsed time since the most recent interaction
//      has reached the inactivity threshold OR an emotion trigger holds   (R6.1, R6.6)
//   3. the in-window outreach count is strictly below the
//      Care_Frequency_Limit                                              (R6.6 ties R6.2)
//   4. the candidate's fingerprint does not already appear in the window  (R6.7 guard)
// In particular: a disabled setting always yields `reachOut: false` (R6.3), and
// a not-yet-due input always yields `reachOut: false` (R6.1, R6.6). The expected
// decision is computed independently of the module's internal control flow and
// compared against `shouldReachOut`.
//
// Validates: Requirements 6.1, 6.3, 6.6

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  shouldReachOut,
  CARE_WINDOW_MS,
  type CareSettings,
  type ReachOutInput,
} from "./proactive-care";
import type { OutreachRecord } from "../types/index";

/** Milliseconds per hour — recomputed in the test to stay independent of the module. */
const MS_PER_HOUR = 60 * 60 * 1000;

/**
 * Care settings spanning the enabled/disabled split and the documented ranges:
 * `inactivityThresholdHours` in 4..72 (R6.1) and `careFrequencyLimit` in 0..10
 * (R6.2). The limit floor of 0 is included so the "at limit" suppression path
 * (limit 0 suppresses everything) is exercised.
 */
const settings: fc.Arbitrary<CareSettings> = fc.record({
  enabled: fc.boolean(),
  inactivityThresholdHours: fc.integer({ min: 4, max: 72 }),
  careFrequencyLimit: fc.integer({ min: 0, max: 10 }),
});

/** A `now` reference kept well above the 24h window so older timestamps stay positive. */
const now: fc.Arbitrary<number> = fc.integer({
  min: 10 * CARE_WINDOW_MS,
  max: 20 * CARE_WINDOW_MS,
});

/** The pool of fingerprints used both in the log and as the candidate, so collisions occur. */
const fingerprintPool = ["fp-a", "fp-b", "fp-c"] as const;

const outreachStatus: fc.Arbitrary<OutreachRecord["status"]> =
  fc.constantFrom("delivered", "dismissed", "ignored");

const outreachKind: fc.Arbitrary<OutreachRecord["kind"]> = fc.constantFrom(
  "greeting",
  "insight",
);

/**
 * Build an outreach log whose `delivered_at` timestamps straddle the rolling
 * 24h window ending at `now`: each record is drawn from
 * `[now - 2*CARE_WINDOW_MS, now + CARE_WINDOW_MS]`, so some land inside the
 * inclusive window `[now - CARE_WINDOW_MS, now]` and some fall outside (too old
 * or future). Statuses vary across delivered/dismissed/ignored — all count
 * toward the limit (R6.2, R6.7) — and fingerprints are drawn from a small pool
 * so candidate collisions are reachable.
 */
function logFor(nowValue: number): fc.Arbitrary<OutreachRecord[]> {
  const delivered_at = fc.integer({
    min: nowValue - 2 * CARE_WINDOW_MS,
    max: nowValue + CARE_WINDOW_MS,
  });
  return fc.array(
    fc.record({
      outreach_id: fc.uuid(),
      user_id: fc.constant("user-1"),
      delivered_at,
      kind: outreachKind,
      pattern_fingerprint: fc.option(fc.constantFrom(...fingerprintPool), {
        nil: undefined,
      }),
      status: outreachStatus,
    }),
    { minLength: 0, maxLength: 15 },
  );
}

/**
 * A complete scenario. `lastInteractionAt` is drawn relative to `now` so that
 * the elapsed time straddles every possible 4..72h threshold: from "future"
 * (negative elapsed, never due) through "just now" up to ~80h ago (past any
 * threshold). Chaining off `now` guarantees the log window and the interaction
 * time are built against the same reference the decision is checked against.
 */
const scenario: fc.Arbitrary<ReachOutInput> = fc
  .tuple(settings, now)
  .chain(([s, nowValue]) =>
    fc
      .record({
        lastInteractionAt: fc.integer({
          min: nowValue - 80 * MS_PER_HOUR,
          max: nowValue + 5 * MS_PER_HOUR,
        }),
        outreachLog: logFor(nowValue),
        emotionTrigger: fc.boolean(),
        candidateFingerprint: fc.option(
          fc.constantFrom(...fingerprintPool),
          { nil: undefined },
        ),
      })
      .map(
        ({
          lastInteractionAt,
          outreachLog,
          emotionTrigger,
          candidateFingerprint,
        }): ReachOutInput => ({
          settings: s,
          lastInteractionAt,
          now: nowValue,
          outreachLog,
          emotionTrigger,
          candidateFingerprint,
        }),
      ),
  );

/** Independently count outreach records inside the inclusive 24h window ending at `now`. */
function expectedInWindowCount(input: ReachOutInput): number {
  const windowStart = input.now - CARE_WINDOW_MS;
  return input.outreachLog.filter(
    (r) => r.delivered_at >= windowStart && r.delivered_at <= input.now,
  ).length;
}

/** Independently decide whether the candidate fingerprint already appears in the window. */
function expectedDuplicate(input: ReachOutInput): boolean {
  if (input.candidateFingerprint === undefined) return false;
  const windowStart = input.now - CARE_WINDOW_MS;
  return input.outreachLog.some(
    (r) =>
      r.pattern_fingerprint === input.candidateFingerprint &&
      r.delivered_at >= windowStart &&
      r.delivered_at <= input.now,
  );
}

/** Independently compute whether outreach should fire, from the requirements alone. */
function expectedReachOut(input: ReachOutInput): boolean {
  const enabled = input.settings.enabled;
  const thresholdMs = input.settings.inactivityThresholdHours * MS_PER_HOUR;
  const elapsed = input.now - input.lastInteractionAt;
  const due = elapsed >= thresholdMs || input.emotionTrigger;
  const underLimit =
    expectedInWindowCount(input) < input.settings.careFrequencyLimit;
  const notDuplicate = !expectedDuplicate(input);
  return enabled && due && underLimit && notDuplicate;
}

describe("Property 14: Proactive care fires only when enabled, inactive past threshold, and under limit", () => {
  it("reachOut matches the independently computed firing condition", () => {
    fc.assert(
      fc.property(scenario, fc.context(), (input, ctx) => {
        const decision = shouldReachOut(input);
        const expected = expectedReachOut(input);

        ctx.log(
          `enabled=${input.settings.enabled} elapsedH=${(
            (input.now - input.lastInteractionAt) /
            MS_PER_HOUR
          ).toFixed(1)} thresholdH=${input.settings.inactivityThresholdHours} ` +
            `emotion=${input.emotionTrigger} inWindow=${expectedInWindowCount(
              input,
            )} limit=${input.settings.careFrequencyLimit} dup=${expectedDuplicate(
              input,
            )} reachOut=${decision.reachOut}`,
        );

        // The decision fires exactly when all four constraints hold (R6.1, R6.3, R6.6).
        expect(decision.reachOut).toBe(expected);

        // The reported in-window count matches the independent count (R6.2 basis for R6.6).
        expect(decision.inWindowCount).toBe(expectedInWindowCount(input));
      }),
      { numRuns: 100 },
    );
  });

  it("disabled Proactive_Care never fires, regardless of due-ness or budget (R6.3)", () => {
    fc.assert(
      fc.property(scenario, (base) => {
        const input: ReachOutInput = {
          ...base,
          settings: { ...base.settings, enabled: false },
        };
        const decision = shouldReachOut(input);
        expect(decision.reachOut).toBe(false);
        expect(decision.reason).toBe("disabled");
      }),
      { numRuns: 100 },
    );
  });

  it("an enabled but not-yet-due input never fires (R6.1, R6.6)", () => {
    fc.assert(
      fc.property(scenario, (base) => {
        // Force "not due": no emotion trigger and last interaction is at `now`
        // (zero elapsed < any 4..72h threshold).
        const input: ReachOutInput = {
          ...base,
          settings: { ...base.settings, enabled: true },
          lastInteractionAt: base.now,
          emotionTrigger: false,
        };
        const decision = shouldReachOut(input);
        expect(decision.reachOut).toBe(false);
        expect(decision.reason).toBe("not_due");
      }),
      { numRuns: 100 },
    );
  });

  it("fires when enabled, due, under limit, and non-duplicate (example)", () => {
    const input: ReachOutInput = {
      settings: {
        enabled: true,
        inactivityThresholdHours: 24,
        careFrequencyLimit: 3,
      },
      lastInteractionAt: 0,
      now: 25 * MS_PER_HOUR, // 25h elapsed > 24h threshold -> due by inactivity
      outreachLog: [],
      emotionTrigger: false,
      candidateFingerprint: "fp-a",
    };
    const decision = shouldReachOut(input);
    expect(decision.reachOut).toBe(true);
    expect(decision.reason).toBe("inactivity");
    expect(decision.kind).toBe("greeting");
  });
});
