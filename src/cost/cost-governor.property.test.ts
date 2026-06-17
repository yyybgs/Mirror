// Feature: life-emotion-companion, Property 26: Cost budget is enforced within the window
//
// Property 26: For any call ledger, window, and maximum-call limit, when the
// input is NOT a crisis, `canCall` returns `allowed: false` if and only if the
// number of recorded calls within the rolling window is at or above the limit;
// otherwise it returns `allowed: true`. Equivalently, a non-crisis call is
// allowed iff `countInWindow(state, now) < maxCalls`, and prevented once the
// in-window count has reached `maxCalls`.
//
// Validates: Requirements 11.1, 11.2

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canCall,
  countInWindow,
  createState,
  type CostConfig,
} from "./cost-governor";
import type { CallRecord } from "../types/index";

/** The set of non-crisis budget-governed callers (R11.3). */
const caller: fc.Arbitrary<CallRecord["caller"]> = fc.constantFrom(
  "conversation",
  "insight",
  "proactive_care",
  "vision",
  "import",
  "task_agent",
  "deliberation",
);

/**
 * A budget configuration with a positive window and a small maximum. Keeping
 * `maxCalls` low (0..8) makes it feasible to actually reach and exceed the
 * limit with a modestly sized ledger, so the boundary (count == limit) is
 * exercised rather than always sitting far under budget.
 */
const config: fc.Arbitrary<CostConfig> = fc.record({
  windowMs: fc.integer({ min: 1, max: 1_000_000 }),
  maxCalls: fc.integer({ min: 0, max: 8 }),
});

/**
 * A `now` reference time, kept well away from 0 so timestamps both before the
 * window start and after `now` (future) can be generated to land calls outside
 * the window.
 */
const now: fc.Arbitrary<number> = fc.integer({
  min: 2_000_000,
  max: 5_000_000,
});

/**
 * Build a ledger whose call timestamps straddle the window boundary relative to
 * `now`: each call's `at` is drawn from `[now - 2*windowMs, now + windowMs]`,
 * so some calls fall inside the inclusive window `[now - windowMs, now]` and
 * some fall outside it (too old, or stamped in the future). This guarantees the
 * property is tested against ledgers where the in-window count differs from the
 * raw ledger length.
 */
function ledgerFor(
  windowMs: number,
  nowValue: number,
): fc.Arbitrary<CallRecord[]> {
  const at = fc.integer({
    min: nowValue - 2 * windowMs,
    max: nowValue + windowMs,
  });
  return fc.array(
    fc.record({ caller, at }),
    { minLength: 0, maxLength: 20 },
  );
}

/**
 * A combined scenario: a config, a `now`, and a ledger whose timestamps straddle
 * the window boundary relative to that `now`. Chaining ensures the ledger's
 * timestamp range is built from the very `windowMs`/`now` it will be checked
 * against, so in-window and out-of-window calls genuinely coexist.
 */
const scenario: fc.Arbitrary<{
  cfg: CostConfig;
  nowValue: number;
  ledger: CallRecord[];
}> = fc
  .tuple(config, now)
  .chain(([cfg, nowValue]) =>
    ledgerFor(cfg.windowMs, nowValue).map((ledger) => ({
      cfg,
      nowValue,
      ledger,
    })),
  );

describe("Property 26: Cost budget is enforced within the window", () => {
  it("a non-crisis call is allowed iff the in-window count is below the limit", () => {
    fc.assert(
      fc.property(scenario, fc.context(), ({ cfg, nowValue, ledger }, ctx) => {
        const state = createState(cfg, ledger);
        const inWindow = countInWindow(state, nowValue);
        const decision = canCall(state, nowValue, /* isCrisis */ false);

        ctx.log(
          `inWindow=${inWindow} limit=${cfg.maxCalls} allowed=${decision.allowed}`,
        );

        // The decision reports the same count the property reasons about.
        expect(decision.inWindowCount).toBe(inWindow);
        expect(decision.limit).toBe(cfg.maxCalls);

        // Core biconditional: allowed iff strictly under the limit;
        // prevented exactly when the count has reached/exceeded maxCalls.
        expect(decision.allowed).toBe(inWindow < cfg.maxCalls);
        expect(decision.allowed).toBe(!(inWindow >= cfg.maxCalls));

        // A non-crisis decision is never a crisis bypass.
        expect(decision.bypassed).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it("uses the simpler ledger generator directly (boundary-focused)", () => {
    fc.assert(
      fc.property(
        config,
        now,
        // Generate a ledger sized relative to a fixed reference, then place
        // every call inside the window so the in-window count equals length,
        // letting us drive the count up to and past the limit deterministically.
        fc.array(caller, { minLength: 0, maxLength: 12 }),
        (cfg, nowValue, callers) => {
          // All calls land at `now` (inside the inclusive window).
          const ledger: CallRecord[] = callers.map((c) => ({
            caller: c,
            at: nowValue,
          }));
          const state = createState(cfg, ledger);
          const decision = canCall(state, nowValue, false);

          expect(decision.inWindowCount).toBe(ledger.length);
          expect(decision.allowed).toBe(ledger.length < cfg.maxCalls);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("prevents the call exactly at the limit and allows it just under (example)", () => {
    const cfg: CostConfig = { windowMs: 1000, maxCalls: 3 };
    const at = 10_000;
    const mk = (n: number): CallRecord[] =>
      Array.from({ length: n }, () => ({ caller: "conversation", at }));

    // Two in-window calls: under the limit of 3 -> allowed.
    expect(canCall(createState(cfg, mk(2)), at, false).allowed).toBe(true);
    // Three in-window calls: at the limit -> prevented.
    expect(canCall(createState(cfg, mk(3)), at, false).allowed).toBe(false);
    // Four in-window calls: over the limit -> prevented.
    expect(canCall(createState(cfg, mk(4)), at, false).allowed).toBe(false);
  });

  it("calls outside the window do not count toward the limit (example)", () => {
    const cfg: CostConfig = { windowMs: 1000, maxCalls: 1 };
    const nowValue = 10_000;
    // One stale call (before window start) + one future call: both out of window.
    const ledger: CallRecord[] = [
      { caller: "conversation", at: nowValue - cfg.windowMs - 1 }, // too old
      { caller: "insight", at: nowValue + 1 }, // future
    ];
    const decision = canCall(createState(cfg, ledger), nowValue, false);
    expect(decision.inWindowCount).toBe(0);
    expect(decision.allowed).toBe(true);
  });
});
