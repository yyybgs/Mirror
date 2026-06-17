// Feature: life-emotion-companion, Property 42: AUTO-step failure halts the plan and writes a failure audit
//
// Property 42 (R15.17): when an AUTO step's executor returns {ok:false, error},
// the bounded execution loop of `executePlan`:
//   (a) concludes with outcome "halted_failure";
//   (b) HALTS the remainder — the executor is NOT invoked for any step after the
//       failing one;
//   (c) writes exactly one failure Audit_Record for the failing step, with
//       authorization "auto", outcome "failure", and failure_reason === the error;
//   (d) sets the failing step's state to "failed" and the plan's status to "failed";
//   (e) leaves the AUTO steps before the failing one as executed, each with a
//       success Audit_Record.
//
// Validates: Requirements 15.17

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ActionDescriptor, TaskPlan, TaskStep } from "@/types/index";
import { createState, DEFAULT_COST_CONFIG } from "@/cost/cost-governor";
import {
  executePlan,
  type ExecuteFn,
  type StepExecutionOutcome,
} from "./task-agent";

const NUM_RUNS = 100;

/** An arbitrary action descriptor; the classification flags are irrelevant here
 * because the step's `tier` is set directly to AUTO (the loop trusts the tier). */
const actionArb: fc.Arbitrary<ActionDescriptor> = fc.record({
  type: fc.string({ minLength: 1 }),
  outbound: fc.boolean(),
  external_facing: fc.boolean(),
  reversible: fc.boolean(),
  cost_incurring: fc.boolean(),
  emotional_decision: fc.boolean(),
});

/** A single planned AUTO step with a unique, position-derived id. */
function autoStepArb(index: number): fc.Arbitrary<TaskStep> {
  return fc.record({
    step_id: fc.constant(`step-${index}`),
    order: fc.constant(index),
    description: fc.string({ minLength: 1 }),
    action: actionArb,
    tier: fc.constant("AUTO" as const),
    state: fc.constant("planned" as const),
  });
}

/**
 * A plan whose leading run of steps are all planned AUTO steps, plus a
 * `failIndex` chosen among them. Every step up to and including `failIndex` is
 * AUTO and planned, so the loop will execute them in order until the failure.
 */
const scenarioArb = fc
  .integer({ min: 1, max: 12 })
  .chain((len) =>
    fc.record({
      steps: fc.tuple(
        ...Array.from({ length: len }, (_, i) => autoStepArb(i)),
      ),
      failIndex: fc.integer({ min: 0, max: len - 1 }),
      error: fc.string({ minLength: 1 }),
      planId: fc.constant("plan-1"),
      userId: fc.string({ minLength: 1 }),
      goalId: fc.string({ minLength: 1 }),
    }),
  );

describe("Property 42: AUTO-step failure halts the plan and writes a failure audit", () => {
  it("halts at the failing AUTO step, audits the failure, and never runs later steps", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        const { steps, failIndex, error, planId, userId, goalId } = scenario;

        const plan: TaskPlan = {
          plan_id: planId,
          user_id: userId,
          goal_id: goalId,
          steps: steps as TaskStep[],
          status: "planning",
          cursor: 0,
          created_at: 0,
          updated_at: 0,
        };

        // Spy executor: record every invoked step id; succeed before failIndex,
        // fail at failIndex. (No step after failIndex should ever be invoked.)
        const calledStepIds: string[] = [];
        const execute: ExecuteFn = async (step): Promise<StepExecutionOutcome> => {
          calledStepIds.push(step.step_id);
          const idx = (steps as TaskStep[]).findIndex(
            (s) => s.step_id === step.step_id,
          );
          if (idx === failIndex) {
            return { ok: false, error };
          }
          return { ok: true };
        };

        // Generous budget so the Cost_Governor never blocks execution.
        const cost = createState({
          ...DEFAULT_COST_CONFIG,
          maxCalls: 1000,
        });

        let auditId = 0;
        const result = await executePlan(plan, {
          execute,
          isCrisis: false,
          cost,
          newAuditId: () => `audit-${auditId++}`,
          now: () => 1000,
        });

        const failStepId = (steps as TaskStep[])[failIndex].step_id;

        // (a) The run concluded as a halted failure.
        expect(result.outcome).toBe("halted_failure");

        // (b) HALT: the executor was invoked for steps 0..failIndex only, in
        // order, and NOT for any step after failIndex (R15.17).
        const expectedCalls = (steps as TaskStep[])
          .slice(0, failIndex + 1)
          .map((s) => s.step_id);
        expect(calledStepIds).toEqual(expectedCalls);
        const stepsAfter = (steps as TaskStep[])
          .slice(failIndex + 1)
          .map((s) => s.step_id);
        for (const id of stepsAfter) {
          expect(calledStepIds).not.toContain(id);
        }

        // (c) Exactly one failure Audit_Record for the failing step, with the
        // expected authorization / outcome / failure_reason (R15.17).
        const failureAudits = result.audits.filter(
          (a) => a.outcome === "failure",
        );
        expect(failureAudits).toHaveLength(1);
        const failAudit = failureAudits[0];
        expect(failAudit.step_id).toBe(failStepId);
        expect(failAudit.authorization).toBe("auto");
        expect(failAudit.outcome).toBe("failure");
        expect(failAudit.failure_reason).toBe(error);

        // (d) The plan failed and the failing step's state is "failed".
        expect(result.plan.status).toBe("failed");
        const failStep = result.plan.steps.find(
          (s) => s.step_id === failStepId,
        );
        expect(failStep?.state).toBe("failed");

        // (e) Steps before failIndex executed: success audit + state "executed".
        for (let i = 0; i < failIndex; i += 1) {
          const beforeId = (steps as TaskStep[])[i].step_id;
          const successAudits = result.audits.filter(
            (a) => a.step_id === beforeId && a.outcome === "success",
          );
          expect(successAudits).toHaveLength(1);
          expect(successAudits[0].authorization).toBe("auto");

          const executedStep = result.plan.steps.find(
            (s) => s.step_id === beforeId,
          );
          expect(executedStep?.state).toBe("executed");
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
