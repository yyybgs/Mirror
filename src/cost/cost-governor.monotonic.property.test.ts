// Feature: life-emotion-companion, Property 27: Allowed calls are counted monotonically against the budget
//
// Property 27 (R11.3): When an allowed, non-crisis LLM call is recorded against
// the Cost_Governor budget, the call is appended to the ledger and counted
// against the budget window. Concretely:
//   (a) `record` grows the ledger by exactly one entry, ending with the recorded
//       call (pure append).
//   (b) When the recorded call's timestamp lies within the rolling window ending
//       at `now`, the in-window count at `now` increases by exactly one.
//   (c) `record` does not mutate its input state (pure function).
//   (d) Recording a sequence of calls is monotonic: the in-window count at a
//       fixed `now` never decreases as calls are appended, and increases by
//       exactly one for each appended call that falls within the window.
//
// Validates: Requirements 11.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallRecord } from "@/types/index";
import {
  createState,
  countInWindow,
  record,
  type CostConfig,
} from "./cost-governor";

const NUM_RUNS = 100;

/** The seven budget-counted call sources (R11.3). */
const callerArb = fc.constantFrom<CallRecord["caller"]>(
  "conversation",
  "insight",
  "proactive_care",
  "vision",
  "import",
  "task_agent",
  "deliberation",
);

/** An arbitrary timestamp on the budget timeline. */
const tsArb = fc.integer({ min: 0, max: 10_000_000 });

/** An arbitrary recorded call with any caller and any timestamp. */
const callArb: fc.Arbitrary<CallRecord> = fc.record({
  caller: callerArb,
  at: tsArb,
});

/**
 * A scenario fixing a rolling window of length `windowMs` ending at `now`, a
 * pre-existing ledger of arbitrary calls (some may fall inside the window, some
 * outside), and a freshly generated call whose timestamp is guaranteed to fall
 * INSIDE the window `[now - windowMs, now]`. This lets the test assert the exact
 * +1 in-window delta regardless of what the pre-existing ledger looks like.
 */
const inWindowScenarioArb = fc
  .record({
    windowMs: fc.integer({ min: 1, max: 1_000_000 }),
    now: fc.integer({ min: 2_000_000, max: 8_000_000 }),
    existing: fc.array(callArb, { maxLength: 25 }),
    caller: callerArb,
  })
  .chain(({ windowMs, now, existing, caller }) =>
    fc
      .integer({ min: now - windowMs, max: now })
      .map((at) => ({ windowMs, now, existing, newCall: { caller, at } })),
  );

/** A deep, comparable snapshot of a ledger so mutation can be detected. */
function snapshot(ledger: readonly CallRecord[]): CallRecord[] {
  return ledger.map((c) => ({ caller: c.caller, at: c.at }));
}

describe("Property 27: Allowed calls are counted monotonically against the budget", () => {
  it("recording an in-window call grows the ledger by one and increments the in-window count by exactly one", () => {
    fc.assert(
      fc.property(inWindowScenarioArb, ({ windowMs, now, existing, newCall }) => {
        const config: CostConfig = { windowMs, maxCalls: 100 };
        const state = createState(config, existing);

        const countBefore = countInWindow(state, now);
        const next = record(state, newCall);

        // (a) Ledger grows by exactly one and ends with the recorded call.
        expect(next.ledger.length).toBe(state.ledger.length + 1);
        expect(next.ledger[next.ledger.length - 1]).toEqual(newCall);

        // (b) The in-window count at `now` increases by exactly one.
        expect(countInWindow(next, now)).toBe(countBefore + 1);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("record is pure: the input state and its ledger are not mutated", () => {
    fc.assert(
      fc.property(inWindowScenarioArb, ({ windowMs, now, existing, newCall }) => {
        const config: CostConfig = { windowMs, maxCalls: 100 };
        const state = createState(config, existing);

        const ledgerBefore = snapshot(state.ledger);
        const lengthBefore = state.ledger.length;
        const countBefore = countInWindow(state, now);

        const next = record(state, newCall);

        // (c) The input state is untouched by record.
        expect(state.ledger.length).toBe(lengthBefore);
        expect(snapshot(state.ledger)).toEqual(ledgerBefore);
        expect(countInWindow(state, now)).toBe(countBefore);

        // The new state is a distinct array (append produced a fresh ledger).
        expect(next.ledger).not.toBe(state.ledger);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("recording a sequence of in-window calls keeps the count non-decreasing and increments it by exactly one each step", () => {
    const seqScenarioArb = fc
      .record({
        windowMs: fc.integer({ min: 1, max: 1_000_000 }),
        now: fc.integer({ min: 2_000_000, max: 8_000_000 }),
        existing: fc.array(callArb, { maxLength: 15 }),
      })
      .chain(({ windowMs, now, existing }) =>
        fc
          .array(
            fc
              .integer({ min: now - windowMs, max: now })
              .chain((at) => callerArb.map((caller) => ({ caller, at }))),
            { minLength: 1, maxLength: 20 },
          )
          .map((sequence) => ({ windowMs, now, existing, sequence })),
      );

    fc.assert(
      fc.property(seqScenarioArb, ({ windowMs, now, existing, sequence }) => {
        const config: CostConfig = { windowMs, maxCalls: 1000 };
        let state = createState(config, existing);

        let prevCount = countInWindow(state, now);
        for (const call of sequence) {
          state = record(state, call);
          const count = countInWindow(state, now);

          // (d) Each in-window append increments the count by exactly one,
          // which is in particular non-decreasing.
          expect(count).toBe(prevCount + 1);
          expect(count).toBeGreaterThanOrEqual(prevCount);
          prevCount = count;
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("recording any call (in- or out-of-window) never decreases the in-window count", () => {
    const anySeqScenarioArb = fc.record({
      windowMs: fc.integer({ min: 1, max: 1_000_000 }),
      now: tsArb,
      existing: fc.array(callArb, { maxLength: 15 }),
      sequence: fc.array(callArb, { minLength: 1, maxLength: 20 }),
    });

    fc.assert(
      fc.property(
        anySeqScenarioArb,
        ({ windowMs, now, existing, sequence }) => {
          const config: CostConfig = { windowMs, maxCalls: 1000 };
          let state = createState(config, existing);

          let prevCount = countInWindow(state, now);
          for (const call of sequence) {
            state = record(state, call);
            const count = countInWindow(state, now);

            // (d) Appending a call can only keep or raise the in-window count;
            // it can never remove a previously counted call.
            expect(count).toBeGreaterThanOrEqual(prevCount);
            prevCount = count;
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
