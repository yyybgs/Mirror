// Feature: life-emotion-companion, Property 47: Task review projection partitions every step exactly once
//
// Property 47 (R15.13): `groupSteps` projects a Task_Plan's ordered Task_Steps
// into the three display groups — planned, pending, executed — as a TRUE
// PARTITION:
//   (a) Exact coverage: concatenating planned ++ pending ++ executed yields the
//       same multiset (and same length) as the input. Every step appears in
//       EXACTLY ONE group; none is dropped and none is duplicated.
//   (b) Group correctness: each group contains only steps whose `state` maps to
//       that group (planned/executing -> planned; awaiting_approval/drafted ->
//       pending; executed/failed/rejected/skipped -> executed).
//   (c) Order preservation: within each group, steps retain their incoming order
//       (the subsequence of the input restricted to that group's states).
//
// Validates: Requirements 15.13

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ActionDescriptor, StepState, TaskStep } from "@/types/index";
import { groupSteps } from "./task-review-view";

const NUM_RUNS = 100;

/** All eight lifecycle states a Task_Step can occupy (R15.8). */
const ALL_STATES: readonly StepState[] = [
  "planned",
  "executing",
  "awaiting_approval",
  "drafted",
  "executed",
  "rejected",
  "failed",
  "skipped",
];

/** The expected display group for each state, mirroring the projection (R15.13). */
const EXPECTED_GROUP: Record<StepState, "planned" | "pending" | "executed"> = {
  planned: "planned",
  executing: "planned",
  awaiting_approval: "pending",
  drafted: "pending",
  executed: "executed",
  rejected: "executed",
  failed: "executed",
  skipped: "executed",
};

const actionArb: fc.Arbitrary<ActionDescriptor> = fc.record({
  type: fc.string(),
  outbound: fc.boolean(),
  external_facing: fc.boolean(),
  reversible: fc.boolean(),
  cost_incurring: fc.boolean(),
  emotional_decision: fc.boolean(),
});

/**
 * An arbitrary Task_Step whose `state` is drawn uniformly from all eight
 * StepState values, so generated arrays cover the full input space the
 * partition depends on. `step_id` is unique per step (via the array index,
 * applied below) so multiset comparison can distinguish individual steps.
 */
function stepArb(index: number): fc.Arbitrary<TaskStep> {
  return fc.record({
    step_id: fc.constant(`step-${index}`),
    order: fc.constant(index),
    description: fc.string(),
    action: actionArb,
    tier: fc.constantFrom("AUTO", "APPROVAL_REQUIRED"),
    state: fc.constantFrom(...ALL_STATES),
  });
}

/**
 * An arbitrary array of Task_Steps (length 0..30) with distinct step ids so the
 * partition's "exactly once" guarantee can be checked by identity, covering all
 * eight states across the generated population.
 */
const stepsArb: fc.Arbitrary<TaskStep[]> = fc
  .nat({ max: 30 })
  .chain((len) =>
    fc.tuple(...Array.from({ length: len }, (_, i) => stepArb(i))),
  )
  .map((steps) => steps as TaskStep[]);

describe("Property 47: Task review projection partitions every step exactly once", () => {
  it("(a) covers every step exactly once: concatenation equals the input multiset", () => {
    fc.assert(
      fc.property(stepsArb, (steps) => {
        const { planned, pending, executed } = groupSteps(steps);

        const combined = [...planned, ...pending, ...executed];
        // Same total count: nothing dropped, nothing duplicated.
        expect(combined.length).toBe(steps.length);

        // Same multiset by identity: each input step object appears exactly once
        // across the three groups.
        const inputIds = steps.map((s) => s.step_id).sort();
        const outputIds = combined.map((s) => s.step_id).sort();
        expect(outputIds).toEqual(inputIds);

        // Every output element is one of the original step references (no
        // fabricated steps), and each appears once.
        for (const step of combined) {
          expect(steps).toContain(step);
        }
        const seen = new Set(combined);
        expect(seen.size).toBe(combined.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) each group contains only states mapped to it", () => {
    fc.assert(
      fc.property(stepsArb, (steps) => {
        const groups = groupSteps(steps);

        for (const step of groups.planned) {
          expect(EXPECTED_GROUP[step.state]).toBe("planned");
        }
        for (const step of groups.pending) {
          expect(EXPECTED_GROUP[step.state]).toBe("pending");
        }
        for (const step of groups.executed) {
          expect(EXPECTED_GROUP[step.state]).toBe("executed");
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) preserves incoming order within each group", () => {
    fc.assert(
      fc.property(stepsArb, (steps) => {
        const groups = groupSteps(steps);

        const expectedPlanned = steps.filter((s) => EXPECTED_GROUP[s.state] === "planned");
        const expectedPending = steps.filter((s) => EXPECTED_GROUP[s.state] === "pending");
        const expectedExecuted = steps.filter((s) => EXPECTED_GROUP[s.state] === "executed");

        expect(groups.planned).toEqual(expectedPlanned);
        expect(groups.pending).toEqual(expectedPending);
        expect(groups.executed).toEqual(expectedExecuted);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
