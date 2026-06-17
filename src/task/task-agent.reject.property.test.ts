// Feature: life-emotion-companion, Property 43: User rejection discards the drafted action and halts the remainder
//
// Property 43 (R15.18): `reject(plan, stepId)` rejects a drafted
// APPROVAL_REQUIRED step and halts the remainder of the plan:
//   (a) the target step's state becomes `rejected` and its drafted
//       `action.payload` is discarded (cleared to undefined);
//   (b) the plan moves to status `halted` with the cursor parked on the
//       rejected step's index;
//   (c) every OTHER step is left untouched — the remainder is neither executed
//       nor altered, so each non-target step deep-equals its input;
//   (d) the input plan object is never mutated.
// It is a no-op (returns the plan unchanged) when `stepId` names no step, or
// when the named step is an AUTO step rather than an APPROVAL_REQUIRED draft.
//
// Validates: Requirements 15.18

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type {
  ActionDescriptor,
  RiskTier,
  StepState,
  TaskPlan,
  TaskStep,
} from "@/types/index";
import { reject } from "./task-agent";

const NUM_RUNS = 100;

/** The drafted states an APPROVAL_REQUIRED step can hold while awaiting a decision. */
const DRAFT_STATES = ["awaiting_approval", "drafted", "planned"] as const;

/**
 * An ActionDescriptor arbitrary. The boolean flags are irrelevant to `reject`
 * (it branches on tier/state), but a non-empty `payload` is what gets discarded,
 * so we always seed one for drafted approval steps via the step generator below.
 */
const actionArb = (payload: string | undefined): fc.Arbitrary<ActionDescriptor> =>
  fc.record({
    type: fc.string({ minLength: 1, maxLength: 12 }),
    outbound: fc.boolean(),
    external_facing: fc.boolean(),
    reversible: fc.boolean(),
    cost_incurring: fc.boolean(),
    emotional_decision: fc.boolean(),
  }).map((a) => (payload === undefined ? a : { ...a, payload }));

/**
 * Generate a single Task_Step at a given order. `kind` selects the shape:
 *  - "draft": an APPROVAL_REQUIRED step in a drafted state WITH a payload set
 *    (a valid reject target);
 *  - "auto": an AUTO step (never a valid reject target);
 *  - "other-approval": an APPROVAL_REQUIRED step in a non-draft state.
 */
function stepArb(
  index: number,
  kind: "draft" | "auto" | "other-approval",
): fc.Arbitrary<TaskStep> {
  const base = (
    tier: RiskTier,
    state: fc.Arbitrary<StepState>,
    action: fc.Arbitrary<ActionDescriptor>,
  ): fc.Arbitrary<TaskStep> =>
    fc.record({ state, action }).map(({ state: s, action: a }) => ({
      step_id: `step-${index}`,
      order: index,
      description: `step ${index}`,
      action: a,
      tier,
      state: s,
    }));

  if (kind === "draft") {
    return base(
      "APPROVAL_REQUIRED",
      fc.constantFrom<StepState>(...DRAFT_STATES),
      actionArb(`drafted content ${index}`),
    );
  }
  if (kind === "auto") {
    return base(
      "AUTO",
      fc.constantFrom<StepState>("planned", "executing", "executed"),
      actionArb(undefined),
    );
  }
  // A non-draft APPROVAL_REQUIRED step (e.g. already executed/rejected/failed).
  return base(
    "APPROVAL_REQUIRED",
    fc.constantFrom<StepState>("executed", "rejected", "failed", "skipped"),
    actionArb(undefined),
  );
}

/**
 * Generate a TaskPlan that contains at least one drafted APPROVAL_REQUIRED step,
 * along with the index of the chosen reject target. Other steps are an arbitrary
 * mix of AUTO and non-draft approval steps so the "remainder untouched" check
 * exercises varied neighbours.
 */
const planWithTargetArb: fc.Arbitrary<{ plan: TaskPlan; targetIndex: number }> = fc
  .array(fc.constantFrom("auto", "other-approval", "draft") as fc.Arbitrary<
    "auto" | "other-approval" | "draft"
  >, { minLength: 1, maxLength: 12 })
  .chain((kinds) => {
    // Ensure at least one draft target exists by forcing a random position to "draft".
    return fc.nat({ max: kinds.length - 1 }).chain((forced) => {
      const withDraft = kinds.map((k, i) => (i === forced ? "draft" : k));
      const draftIndices = withDraft
        .map((k, i) => (k === "draft" ? i : -1))
        .filter((i) => i >= 0);
      return fc
        .tuple(
          fc.tuple(...withDraft.map((k, i) => stepArb(i, k))),
          fc.constantFrom(...draftIndices),
        )
        .map(([steps, targetIndex]) => ({
          plan: {
            plan_id: "plan-1",
            user_id: "user-1",
            goal_id: "goal-1",
            steps: steps as TaskStep[],
            status: "pending_approval" as const,
            cursor: 0,
            created_at: 0,
            updated_at: 0,
          },
          targetIndex,
        }));
    });
  });

/** Deep structural clone for the "input not mutated" comparison. */
function snapshot(plan: TaskPlan): string {
  return JSON.stringify(plan);
}

describe("Property 43: rejection discards the drafted action and halts the remainder", () => {
  it("clears the target draft, halts the plan, and leaves every other step untouched", () => {
    fc.assert(
      fc.property(planWithTargetArb, ({ plan, targetIndex }) => {
        const targetId = plan.steps[targetIndex].step_id;
        const before = snapshot(plan);

        const result = reject(plan, targetId);

        // (a) The target step is rejected and its drafted payload is discarded.
        const rejected = result.steps[targetIndex];
        expect(rejected.state).toBe("rejected");
        expect(rejected.action.payload).toBeUndefined();

        // (b) The plan is halted with the cursor on the rejected step.
        expect(result.status).toBe("halted");
        expect(result.cursor).toBe(targetIndex);

        // (c) Every OTHER step is unchanged — deep-equal to the input step.
        for (let i = 0; i < plan.steps.length; i += 1) {
          if (i === targetIndex) continue;
          expect(result.steps[i]).toEqual(plan.steps[i]);
        }

        // (d) The input plan object was not mutated.
        expect(snapshot(plan)).toBe(before);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("is a no-op for an unknown stepId or a non-draft (AUTO) step", () => {
    fc.assert(
      fc.property(
        planWithTargetArb,
        fc.string({ minLength: 1, maxLength: 8 }),
        ({ plan }, unknownSuffix) => {
          const before = snapshot(plan);

          // Unknown stepId -> plan returned unchanged (same reference, no mutation).
          const unknownId = `missing-${unknownSuffix}`;
          // Guard against the (astronomically unlikely) collision with a real id.
          if (!plan.steps.some((s) => s.step_id === unknownId)) {
            const unchanged = reject(plan, unknownId);
            expect(unchanged).toBe(plan);
          }

          // AUTO step (if any) -> not rejectable, plan returned unchanged.
          const autoStep = plan.steps.find((s) => s.tier === "AUTO");
          if (autoStep) {
            const noop = reject(plan, autoStep.step_id);
            expect(noop).toBe(plan);
          }

          // The input plan was not mutated by any no-op call.
          expect(snapshot(plan)).toBe(before);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
