// Feature: life-emotion-companion, Property 40: The execution loop runs the leading AUTO prefix and pauses at the first APPROVAL_REQUIRED step without executing it
//
// Property 40 (R15.5, R15.6, R15.8, R15.9): `executePlan` walks a Task_Plan's
// ordered steps from the cursor and:
//   (a) executes the leading run of AUTO steps that precede the FIRST
//       APPROVAL_REQUIRED step — in order — and NEVER calls the executor for the
//       approval step itself or for any step after it (R15.5, R15.8);
//   (b) when an APPROVAL_REQUIRED step exists, pauses there: outcome is
//       `paused_for_approval`, the plan status is `pending_approval`, the paused
//       step's state is `awaiting_approval`, and the emitted approvalRequest
//       names that exact step — and that step is never executed (R15.6, R15.9);
//   (c) when NO APPROVAL_REQUIRED step exists, every AUTO step executes and the
//       outcome is `completed` (R15.8).
//
// Validates: Requirements 15.5, 15.6, 15.8, 15.9

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type {
  ActionDescriptor,
  RiskTier,
  TaskPlan,
  TaskStep,
} from "@/types/index";
import { createState } from "@/cost/cost-governor";
import { executePlan, type StepExecutionOutcome } from "./task-agent";

const NUM_RUNS = 100;

/** A benign action descriptor; the loop branches on `step.tier`, not the action. */
const ACTION: ActionDescriptor = {
  type: "noop",
  outbound: false,
  external_facing: false,
  reversible: true,
  cost_incurring: false,
  emotional_decision: false,
};

/**
 * Build an ordered Task_Plan from a sequence of tiers. Every step starts in the
 * `planned` state with a unique step id derived from its position, so executor
 * call tracking can be checked by identity.
 */
function planFromTiers(tiers: readonly RiskTier[]): TaskPlan {
  const steps: TaskStep[] = tiers.map((tier, index) => ({
    step_id: `step-${index}`,
    order: index,
    description: `step ${index}`,
    action: { ...ACTION },
    tier,
    state: "planned",
  }));
  return {
    plan_id: "plan-1",
    user_id: "user-1",
    goal_id: "goal-1",
    steps,
    status: "executing",
    cursor: 0,
    created_at: 0,
    updated_at: 0,
  };
}

/** A non-empty sequence of random tiers (length 1..15). */
const tiersArb: fc.Arbitrary<RiskTier[]> = fc.array(
  fc.constantFrom<RiskTier>("AUTO", "APPROVAL_REQUIRED"),
  { minLength: 1, maxLength: 15 },
);

describe("Property 40: AUTO-prefix runs, loop pauses at first APPROVAL_REQUIRED step", () => {
  it("executes the leading AUTO prefix in order and pauses without executing the approval step", async () => {
    await fc.assert(
      fc.asyncProperty(tiersArb, async (tiers) => {
        const plan = planFromTiers(tiers);

        // Spy executor: records each step id it is asked to run, always succeeds.
        const executed: string[] = [];
        const execute = async (step: TaskStep): Promise<StepExecutionOutcome> => {
          executed.push(step.step_id);
          return { ok: true };
        };

        const result = await executePlan(plan, {
          execute,
          isCrisis: false,
          // Generous budget: more than enough calls so the budget never blocks.
          cost: createState({ windowMs: Number.MAX_SAFE_INTEGER, maxCalls: 1000 }),
          newAuditId: (() => {
            let n = 0;
            return () => `audit-${n++}`;
          })(),
          now: () => 1_000,
        });

        const firstApprovalIndex = tiers.indexOf("APPROVAL_REQUIRED");
        const prefixEnd = firstApprovalIndex === -1 ? tiers.length : firstApprovalIndex;

        // (a) The executor was called for EXACTLY the AUTO steps before the first
        // APPROVAL_REQUIRED step, in order — and for nothing at/after it (R15.5, R15.8).
        const expectedExecutedIds = plan.steps
          .slice(0, prefixEnd)
          .map((s) => s.step_id);
        expect(executed).toEqual(expectedExecutedIds);

        if (firstApprovalIndex !== -1) {
          // (b) An approval step exists -> pause there (R15.6, R15.9).
          const approvalStepId = plan.steps[firstApprovalIndex].step_id;

          expect(result.outcome).toBe("paused_for_approval");
          expect(result.plan.status).toBe("pending_approval");
          expect(result.plan.cursor).toBe(firstApprovalIndex);

          const pausedStep = result.plan.steps[firstApprovalIndex];
          expect(pausedStep.state).toBe("awaiting_approval");

          expect(result.approvalRequest).toBeDefined();
          expect(result.approvalRequest?.step_id).toBe(approvalStepId);

          // The approval step was NEVER executed.
          expect(executed).not.toContain(approvalStepId);

          // The leading AUTO prefix did run and was recorded as executed.
          for (let i = 0; i < firstApprovalIndex; i += 1) {
            expect(result.plan.steps[i].state).toBe("executed");
          }
        } else {
          // (c) No approval step -> every AUTO step executed, run completed (R15.8).
          expect(result.outcome).toBe("completed");
          expect(executed).toEqual(plan.steps.map((s) => s.step_id));
          expect(result.approvalRequest).toBeUndefined();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
