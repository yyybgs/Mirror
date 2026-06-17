// Feature: life-emotion-companion, Property 15: Outreach respects the rolling 24-hour limit and suppresses repeats
//
// Property 15 (R6.2, R6.7): Proactive_Care's outreach decision honours the
// rolling 24-hour Care_Frequency_Limit and never re-initiates the same outreach
// within the current window. Concretely:
//   (a) `countInWindow(log, now)` counts EXACTLY the records whose `delivered_at`
//       lies in the inclusive interval `[now - CARE_WINDOW_MS, now]`, regardless
//       of each record's status (`delivered`, `dismissed`, or `ignored` all
//       count) (R6.2, R6.7).
//   (b) WHEN the in-window count has reached the configured `careFrequencyLimit`,
//       `shouldReachOut` returns `reachOut === false` with reason "at_limit",
//       even when the outreach would otherwise be due (R6.2).
//   (c) WHEN a `candidateFingerprint` matches the `pattern_fingerprint` of an
//       in-window outreach — and the decision would otherwise fire — `shouldReachOut`
//       returns `reachOut === false` with reason "duplicate" (R6.7).
//
// Validates: Requirements 6.2, 6.7

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { OutreachRecord } from "@/types/index";
import {
  CARE_WINDOW_MS,
  countInWindow,
  shouldReachOut,
  type CareSettings,
} from "./proactive-care";

const NUM_RUNS = 100;

/** Every persisted outreach status — all of which count toward the limit (R6.7). */
const statusArb = fc.constantFrom<OutreachRecord["status"]>(
  "delivered",
  "dismissed",
  "ignored",
);

/** Either outreach kind (R6.1, R6.6). */
const kindArb = fc.constantFrom<OutreachRecord["kind"]>("greeting", "insight");

/**
 * Build an OutreachRecord with a caller-chosen `delivered_at` and optional
 * fingerprint. The non-window-relevant identity fields are filled with stable
 * placeholders so the test focuses purely on timing, status, and fingerprint.
 */
function makeRecord(
  delivered_at: number,
  status: OutreachRecord["status"],
  kind: OutreachRecord["kind"],
  pattern_fingerprint?: string,
): OutreachRecord {
  return {
    outreach_id: `o-${delivered_at}-${Math.random().toString(36).slice(2, 8)}`,
    user_id: "u-1",
    delivered_at,
    kind,
    status,
    ...(pattern_fingerprint !== undefined ? { pattern_fingerprint } : {}),
  };
}

/**
 * A scenario that fixes `now` and generates outreach records whose timestamps
 * straddle the 24h boundary: some strictly inside `[now - CARE_WINDOW_MS, now]`,
 * some too old (before the window start), and some in the future (after `now`).
 * Each record also carries an independently chosen status, so the test can
 * confirm status never affects the count. The expected in-window count is
 * computed directly from the generators, independent of the implementation.
 */
const windowScenarioArb = fc
  .record({
    now: fc.integer({ min: CARE_WINDOW_MS + 1, max: 10 * CARE_WINDOW_MS }),
    // Offsets relative to `now`, split across the three regions.
    inWindowOffsets: fc.array(
      fc.integer({ min: 0, max: CARE_WINDOW_MS }),
      { maxLength: 12 },
    ),
    tooOldExtra: fc.array(
      fc.integer({ min: 1, max: CARE_WINDOW_MS }),
      { maxLength: 8 },
    ),
    futureExtra: fc.array(
      fc.integer({ min: 1, max: CARE_WINDOW_MS }),
      { maxLength: 8 },
    ),
    statuses: fc.array(statusArb, { minLength: 28, maxLength: 28 }),
    kinds: fc.array(kindArb, { minLength: 28, maxLength: 28 }),
  })
  .map(({ now, inWindowOffsets, tooOldExtra, futureExtra, statuses, kinds }) => {
    let i = 0;
    const next = (): { s: OutreachRecord["status"]; k: OutreachRecord["kind"] } => {
      const s = statuses[i % statuses.length];
      const k = kinds[i % kinds.length];
      i += 1;
      return { s, k };
    };

    const inWindow = inWindowOffsets.map((off) => {
      const { s, k } = next();
      // delivered_at in [now - CARE_WINDOW_MS, now] inclusive.
      return makeRecord(now - off, s, k);
    });
    const tooOld = tooOldExtra.map((extra) => {
      const { s, k } = next();
      // Strictly before the window start: now - CARE_WINDOW_MS - extra.
      return makeRecord(now - CARE_WINDOW_MS - extra, s, k);
    });
    const future = futureExtra.map((extra) => {
      const { s, k } = next();
      // Strictly after now.
      return makeRecord(now + extra, s, k);
    });

    const log = [...inWindow, ...tooOld, ...future];
    return { now, log, expectedInWindow: inWindow.length };
  });

describe("Property 15: Outreach respects the rolling 24-hour limit and suppresses repeats", () => {
  it("(a) countInWindow counts exactly the records in [now - 24h, now] regardless of status", () => {
    fc.assert(
      fc.property(windowScenarioArb, ({ now, log, expectedInWindow }) => {
        expect(countInWindow(log, now)).toBe(expectedInWindow);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(a') boundary records exactly at now and now - 24h are counted; one tick outside is not", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: CARE_WINDOW_MS + 1, max: 10 * CARE_WINDOW_MS }),
        statusArb,
        kindArb,
        (now, status, kind) => {
          const atNow = makeRecord(now, status, kind);
          const atStart = makeRecord(now - CARE_WINDOW_MS, status, kind);
          const justBefore = makeRecord(now - CARE_WINDOW_MS - 1, status, kind);
          const justAfter = makeRecord(now + 1, status, kind);

          // Both inclusive boundaries count; the two ticks outside do not.
          expect(countInWindow([atNow, atStart], now)).toBe(2);
          expect(countInWindow([justBefore, justAfter], now)).toBe(0);
          expect(
            countInWindow([atNow, atStart, justBefore, justAfter], now),
          ).toBe(2);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) when the in-window count reaches the limit, an otherwise-due outreach is suppressed with reason 'at_limit'", () => {
    // Scenario: enabled, due (inactivity and/or emotion trigger), with exactly
    // `limit` in-window records plus arbitrary out-of-window noise. The decision
    // must be blocked at the frequency limit.
    const atLimitArb = fc
      .record({
        now: fc.integer({ min: CARE_WINDOW_MS + 1, max: 10 * CARE_WINDOW_MS }),
        limit: fc.integer({ min: 1, max: 10 }),
        inactivityThresholdHours: fc.integer({ min: 4, max: 72 }),
        emotionTrigger: fc.boolean(),
        statuses: fc.array(statusArb, { minLength: 10, maxLength: 10 }),
        kinds: fc.array(kindArb, { minLength: 10, maxLength: 10 }),
        noiseOld: fc.array(
          fc.integer({ min: 1, max: CARE_WINDOW_MS }),
          { maxLength: 6 },
        ),
      })
      .chain((base) =>
        // Place exactly `limit` records inside the window.
        fc
          .array(fc.integer({ min: 0, max: CARE_WINDOW_MS }), {
            minLength: base.limit,
            maxLength: base.limit,
          })
          .map((inOffsets) => ({ ...base, inOffsets })),
      );

    fc.assert(
      fc.property(atLimitArb, (sc) => {
        const inWindow = sc.inOffsets.map((off, idx) =>
          makeRecord(
            sc.now - off,
            sc.statuses[idx % sc.statuses.length],
            sc.kinds[idx % sc.kinds.length],
          ),
        );
        const noise = sc.noiseOld.map((extra, idx) =>
          makeRecord(
            sc.now - CARE_WINDOW_MS - extra,
            sc.statuses[idx % sc.statuses.length],
            sc.kinds[idx % sc.kinds.length],
          ),
        );
        const outreachLog = [...inWindow, ...noise];

        const settings: CareSettings = {
          enabled: true,
          inactivityThresholdHours: sc.inactivityThresholdHours,
          careFrequencyLimit: sc.limit,
        };
        // lastInteractionAt well past the threshold so the outreach is due.
        const lastInteractionAt =
          sc.now - sc.inactivityThresholdHours * 60 * 60 * 1000 - 1;

        const decision = shouldReachOut({
          settings,
          lastInteractionAt,
          now: sc.now,
          outreachLog,
          emotionTrigger: sc.emotionTrigger,
        });

        expect(decision.inWindowCount).toBe(sc.limit);
        expect(decision.inWindowCount).toBeGreaterThanOrEqual(
          settings.careFrequencyLimit,
        );
        expect(decision.reachOut).toBe(false);
        expect(decision.reason).toBe("at_limit");
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) when a candidateFingerprint matches an in-window outreach and the decision would otherwise fire, it is suppressed with reason 'duplicate'", () => {
    // Scenario: enabled, due, strictly under the limit (so the limit gate does
    // not fire), with one in-window record carrying the candidate fingerprint.
    const duplicateArb = fc
      .record({
        now: fc.integer({ min: CARE_WINDOW_MS + 1, max: 10 * CARE_WINDOW_MS }),
        inactivityThresholdHours: fc.integer({ min: 4, max: 72 }),
        emotionTrigger: fc.boolean(),
        fingerprint: fc.string({ minLength: 1, maxLength: 16 }),
        matchOffset: fc.integer({ min: 0, max: CARE_WINDOW_MS }),
        matchStatus: statusArb,
        matchKind: kindArb,
        // Extra non-matching in-window records, kept small so we stay under limit.
        extraInWindow: fc.array(
          fc.record({
            off: fc.integer({ min: 0, max: CARE_WINDOW_MS }),
            status: statusArb,
            kind: kindArb,
          }),
          { maxLength: 3 },
        ),
      })
      .map((base) => {
        const matchRecord = makeRecord(
          base.now - base.matchOffset,
          base.matchStatus,
          base.matchKind,
          base.fingerprint,
        );
        const extras = base.extraInWindow.map((e) =>
          // Give extras a clearly different fingerprint so only the intended
          // record matches the candidate.
          makeRecord(base.now - e.off, e.status, e.kind, `other-${base.fingerprint}`),
        );
        const outreachLog = [...extras, matchRecord];
        // Limit strictly greater than the in-window count so "at_limit" can't fire.
        const careFrequencyLimit = outreachLog.length + 1;
        return { ...base, outreachLog, careFrequencyLimit };
      });

    fc.assert(
      fc.property(duplicateArb, (sc) => {
        const settings: CareSettings = {
          enabled: true,
          inactivityThresholdHours: sc.inactivityThresholdHours,
          careFrequencyLimit: sc.careFrequencyLimit,
        };
        const lastInteractionAt =
          sc.now - sc.inactivityThresholdHours * 60 * 60 * 1000 - 1;

        const baseInput = {
          settings,
          lastInteractionAt,
          now: sc.now,
          outreachLog: sc.outreachLog,
          emotionTrigger: sc.emotionTrigger,
        };

        // Sanity: without the candidate fingerprint the decision fires (it is
        // enabled, due, and under the limit), so the duplicate gate is the only
        // thing that changes the outcome below.
        const wouldFire = shouldReachOut(baseInput);
        expect(wouldFire.reachOut).toBe(true);

        // With the matching candidate fingerprint, outreach is suppressed.
        const decision = shouldReachOut({
          ...baseInput,
          candidateFingerprint: sc.fingerprint,
        });
        expect(decision.reachOut).toBe(false);
        expect(decision.reason).toBe("duplicate");
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
