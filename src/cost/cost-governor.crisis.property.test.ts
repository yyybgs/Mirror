// Feature: life-emotion-companion, Property 28: Crisis responses bypass the cost budget
//
// Property 28 (R11.4): Crisis safety overrides cost. When the input has been
// classified as a crisis (`isCrisis === true`), `canCall` always returns
// `allowed: true` regardless of how many calls have been recorded in the window
// — even when the in-window count is at or over `maxCalls` and a non-crisis call
// would therefore be prevented. Concretely, for any config/ledger/now:
//   (a) A crisis call is always allowed.
//   (b) When the budget is exhausted (in-window count >= maxCalls), the crisis
//       call is still allowed and its `bypassed` flag is true (it proceeded
//       solely because it is a crisis response).
//   (c) When the budget is exhausted, a non-crisis call at the same instant is
//       prevented, while the crisis call is allowed — demonstrating the bypass.
//
// Validates: Requirements 11.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canCall,
  countInWindow,
  createState,
  type CostConfig,
} from "./cost-governor";
import type { CallRecord } from "../types/index";

const NUM_RUNS = 100;

/** The seven non-crisis, budget-counted call sources (R11.3). */
const callerArb = fc.constantFrom<CallRecord["caller"]>(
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
 * `maxCalls` low (0..6) makes it feasible to drive the in-window count up to and
 * beyond the limit with a modest ledger, exercising the budget-exhausted case
 * the crisis bypass is meant to override.
 */
const configArb: fc.Arbitrary<CostConfig> = fc.record({
  windowMs: fc.integer({ min: 1, max: 1_000_000 }),
  maxCalls: fc.integer({ min: 0, max: 6 }),
});

/** A `now` reference time kept away from 0 so window math stays well-defined. */
const nowArb: fc.Arbitrary<number> = fc.integer({
  min: 2_000_000,
  max: 8_000_000,
});

/**
 * A general scenario: a config, a `now`, and a ledger whose call timestamps
 * straddle the window boundary relative to that `now` (drawn from
 * `[now - 2*windowMs, now + windowMs]`), so the in-window count genuinely varies
 * and may land below, at, or above the limit.
 */
const generalScenarioArb: fc.Arbitrary<{
  cfg: CostConfig;
  now: number;
  ledger: CallRecord[];
}> = fc
  .tuple(configArb, nowArb)
  .chain(([cfg, now]) =>
    fc
      .array(
        fc.record({
          caller: callerArb,
          at: fc.integer({
            min: now - 2 * cfg.windowMs,
            max: now + cfg.windowMs,
          }),
        }),
        { maxLength: 20 },
      )
      .map((ledger) => ({ cfg, now, ledger })),
  );

/**
 * A budget-exhausted scenario: a config and `now`, plus a ledger of calls all
 * placed INSIDE the inclusive window `[now - windowMs, now]` with length at or
 * over `maxCalls`. This guarantees the in-window count >= limit, so a non-crisis
 * call would be prevented and the crisis bypass is the only thing keeping the
 * call allowed.
 */
const exhaustedScenarioArb: fc.Arbitrary<{
  cfg: CostConfig;
  now: number;
  ledger: CallRecord[];
}> = fc
  .tuple(configArb, nowArb)
  .chain(([cfg, now]) =>
    fc
      .array(
        fc
          .integer({ min: now - cfg.windowMs, max: now })
          .chain((at) => callerArb.map((caller) => ({ caller, at }))),
        // At least `maxCalls` in-window calls so the budget is reached/exceeded.
        { minLength: cfg.maxCalls, maxLength: cfg.maxCalls + 8 },
      )
      .map((ledger) => ({ cfg, now, ledger })),
  );

describe("Property 28: Crisis responses bypass the cost budget", () => {
  it("(a) a crisis call is always allowed, for any config/ledger/now", () => {
    fc.assert(
      fc.property(generalScenarioArb, fc.context(), ({ cfg, now, ledger }, ctx) => {
        const state = createState(cfg, ledger);
        const inWindow = countInWindow(state, now);
        const decision = canCall(state, now, /* isCrisis */ true);

        ctx.log(`inWindow=${inWindow} limit=${cfg.maxCalls} bypassed=${decision.bypassed}`);

        // Crisis responses always proceed regardless of the budget (R11.4).
        expect(decision.allowed).toBe(true);

        // The reported window count/limit are consistent with the state.
        expect(decision.inWindowCount).toBe(inWindow);
        expect(decision.limit).toBe(cfg.maxCalls);

        // `bypassed` is true exactly when the call was over budget yet allowed.
        expect(decision.bypassed).toBe(inWindow >= cfg.maxCalls);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) when the budget is exhausted, the crisis call is allowed and flagged as bypassed", () => {
    fc.assert(
      fc.property(exhaustedScenarioArb, ({ cfg, now, ledger }) => {
        const state = createState(cfg, ledger);
        const inWindow = countInWindow(state, now);

        // Precondition: the window is genuinely at or over the limit.
        expect(inWindow).toBeGreaterThanOrEqual(cfg.maxCalls);

        const decision = canCall(state, now, /* isCrisis */ true);

        // Allowed despite an exhausted budget, and flagged as a crisis bypass.
        expect(decision.allowed).toBe(true);
        expect(decision.bypassed).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) a crisis call is allowed even when a non-crisis call would be prevented", () => {
    fc.assert(
      fc.property(exhaustedScenarioArb, ({ cfg, now, ledger }) => {
        const state = createState(cfg, ledger);

        const nonCrisis = canCall(state, now, /* isCrisis */ false);
        const crisis = canCall(state, now, /* isCrisis */ true);

        // The budget is exhausted, so the ordinary call is prevented...
        expect(nonCrisis.allowed).toBe(false);
        expect(nonCrisis.bypassed).toBe(false);

        // ...yet the crisis response still proceeds via the bypass (R11.4).
        expect(crisis.allowed).toBe(true);
        expect(crisis.bypassed).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("crisis bypass at exactly the limit and just over it (example)", () => {
    const cfg: CostConfig = { windowMs: 1000, maxCalls: 3 };
    const at = 10_000;
    const mk = (n: number): CallRecord[] =>
      Array.from({ length: n }, () => ({ caller: "conversation" as const, at }));

    // Exactly at the limit: non-crisis prevented, crisis bypassed.
    expect(canCall(createState(cfg, mk(3)), at, false).allowed).toBe(false);
    const atLimitCrisis = canCall(createState(cfg, mk(3)), at, true);
    expect(atLimitCrisis.allowed).toBe(true);
    expect(atLimitCrisis.bypassed).toBe(true);

    // Over the limit: still bypassed.
    const overCrisis = canCall(createState(cfg, mk(5)), at, true);
    expect(overCrisis.allowed).toBe(true);
    expect(overCrisis.bypassed).toBe(true);

    // Under the limit: crisis allowed but NOT a bypass (it was under budget).
    const underCrisis = canCall(createState(cfg, mk(1)), at, true);
    expect(underCrisis.allowed).toBe(true);
    expect(underCrisis.bypassed).toBe(false);
  });
});
