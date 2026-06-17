// Feature: life-emotion-companion, Property 45: Audit records are complete and accurate for every executed action
//
// Property 45 (R15.12): executePlan walks a Task_Plan from its cursor and, for
// every action it actually EXECUTES, writes exactly one Audit_Record. In
// executePlan only AUTO steps execute (APPROVAL_REQUIRED steps pause the loop
// and are drafted, never run). So for a plan of all-AUTO steps with a generous
// budget, no crisis, and a success-returning executor, the run completes and
// produces exactly one Audit_Record per step, each accurately describing the
// action it recorded:
//   - audit_id        — from the injected newAuditId provider (unique per record)
//   - user_id         — the plan's user_id
//   - plan_id         — the plan's plan_id
//   - step_id         — the executed step's id
//   - action          — deep-equals the executed step's action descriptor
//   - executed_at     — the injected `now`
//   - authorization   — "auto"
//   - outcome         — "success" (executor returned success)
//   - reversible      — the action's own `reversible` flag
//   - undone          — false (nothing undone yet)
//
// Validates: Requirements 15.12

import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type {
  ActionDescriptor,
  TaskPlan,
  TaskStep,
} from "@/types/index";
import { createState, type CostGovernorState } from "@/cost/cost-governor";
import {
  executePlan,
  type ExecutePlanDeps,
  type StepExecutionOutcome,
} from "./task-agent";

const NUM_RUNS = 100;

/** Fixed execution clock; every audit's executed_at must equal this value. */
const FIXED_NOW = 1_700_000_000_000;

/**
 * An arbitrary ActionDescriptor. The `reversible` flag — which each Audit_Record
 * must copy verbatim — is freely `fc.boolean()` so both outcomes are exercised.
 * A `payload` may be present; the success executor returns no report, so the
 * action is recorded unchanged and `action` deep-equality is meaningful.
 */
const actionArb: fc.Arbitrary<ActionDescriptor> = fc.record(
  {
    type: fc.string({ minLength: 1 }),
    outbound: fc.boolean(),
    external_facing: fc.boolean(),
    reversible: fc.boolean(),
    cost_incurring: fc.boolean(),
    emotional_decision: fc.boolean(),
    payload: fc.option(fc.string(), { nil: undefined }),
  },
  {
    requiredKeys: [
      "type",
      "outbound",
      "external_facing",
      "reversible",
      "cost_incurring",
      "emotional_decision",
    ],
  },
);

/**
 * An arbitrary AUTO Task_Plan whose every step is forced to tier "AUTO" and
 * state "planned" with a unique, ordered step_id, so the whole plan executes to
 * completion. 1..50 steps (the valid plan-size bound), cursor at 0.
 */
const autoPlanArb: fc.Arbitrary<TaskPlan> = fc
  .record({
    plan_id: fc.string({ minLength: 1 }),
    user_id: fc.string({ minLength: 1 }),
    goal_id: fc.string({ minLength: 1 }),
    actions: fc.array(actionArb, { minLength: 1, maxLength: 50 }),
    created_at: fc.integer({ min: 0 }),
  })
  .map(({ plan_id, user_id, goal_id, actions, created_at }): TaskPlan => {
    const steps: TaskStep[] = actions.map((action, index) => ({
      step_id: `step-${index}`,
      order: index,
      description: `step ${index}`,
      action,
      tier: "AUTO",
      state: "planned",
    }));
    return {
      plan_id,
      user_id,
      goal_id,
      steps,
      status: "planning",
      cursor: 0,
      created_at,
      updated_at: created_at,
    };
  });

/** A Cost_Governor state with budget generous enough for any 1..50-step plan. */
function generousBudget(): CostGovernorState {
  return createState({ windowMs: 60 * 60 * 1000, maxCalls: 1000 }, []);
}

/**
 * Build execute-plan deps: a spy executor that always succeeds with no report,
 * no crisis, a deterministic incrementing newAuditId, and the fixed clock.
 */
function makeDeps(): { deps: ExecutePlanDeps; execute: ReturnType<typeof vi.fn> } {
  const execute = vi.fn(
    async (): Promise<StepExecutionOutcome> => ({ ok: true }),
  );
  let counter = 0;
  const deps: ExecutePlanDeps = {
    execute: execute as unknown as ExecutePlanDeps["execute"],
    isCrisis: false,
    cost: generousBudget(),
    newAuditId: () => `audit-${counter++}`,
    now: () => FIXED_NOW,
  };
  return { deps, execute };
}

describe("Property 45: Audit records are complete and accurate for every executed action", () => {
  it("writes exactly one accurate Audit_Record per executed AUTO step", async () => {
    await fc.assert(
      fc.asyncProperty(autoPlanArb, async (plan) => {
        const { deps } = makeDeps();
        const result = await executePlan(plan, deps);

        // Every AUTO step executes to completion under a generous budget.
        expect(result.outcome).toBe("completed");

        // (a) exactly one Audit_Record per executed step.
        expect(result.audits).toHaveLength(plan.steps.length);

        // (b) each audit accurately describes its step, in execution order.
        result.audits.forEach((audit, i) => {
          const step = plan.steps[i];
          expect(audit.user_id).toBe(plan.user_id);
          expect(audit.plan_id).toBe(plan.plan_id);
          expect(audit.step_id).toBe(step.step_id);
          expect(audit.action).toEqual(step.action);
          expect(audit.authorization).toBe("auto");
          expect(audit.outcome).toBe("success");
          expect(audit.failure_reason).toBeUndefined();
          expect(audit.reversible).toBe(step.action.reversible);
          expect(audit.undone).toBe(false);
          expect(audit.executed_at).toBe(FIXED_NOW);
        });

        // (c) audit_ids are unique across the run.
        const ids = result.audits.map((a) => a.audit_id);
        expect(new Set(ids).size).toBe(ids.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("records audits only for the executed AUTO prefix when the loop pauses at an approval step", async () => {
    // A plan of N AUTO steps followed by exactly one APPROVAL_REQUIRED step.
    // The loop executes the AUTO prefix then pauses — so there must be exactly
    // N audits, one per executed AUTO step, and none for the unexecuted step.
    const mixedPlanArb: fc.Arbitrary<TaskPlan> = fc
      .record({
        plan_id: fc.string({ minLength: 1 }),
        user_id: fc.string({ minLength: 1 }),
        goal_id: fc.string({ minLength: 1 }),
        autoActions: fc.array(actionArb, { minLength: 1, maxLength: 20 }),
        approvalAction: actionArb,
        created_at: fc.integer({ min: 0 }),
      })
      .map(
        ({
          plan_id,
          user_id,
          goal_id,
          autoActions,
          approvalAction,
          created_at,
        }): TaskPlan => {
          const autoSteps: TaskStep[] = autoActions.map((action, index) => ({
            step_id: `step-${index}`,
            order: index,
            description: `step ${index}`,
            action,
            tier: "AUTO" as const,
            state: "planned" as const,
          }));
          const approvalStep: TaskStep = {
            step_id: `step-${autoActions.length}`,
            order: autoActions.length,
            description: "approval step",
            action: approvalAction,
            tier: "APPROVAL_REQUIRED",
            state: "planned",
          };
          return {
            plan_id,
            user_id,
            goal_id,
            steps: [...autoSteps, approvalStep],
            status: "planning",
            cursor: 0,
            created_at,
            updated_at: created_at,
          };
        },
      );

    await fc.assert(
      fc.asyncProperty(mixedPlanArb, async (plan) => {
        const { deps } = makeDeps();
        const result = await executePlan(plan, deps);

        const autoCount = plan.steps.filter((s) => s.tier === "AUTO").length;

        // Loop pauses at the first APPROVAL_REQUIRED step.
        expect(result.outcome).toBe("paused_for_approval");

        // One audit per executed AUTO step; none for the unexecuted approval step.
        expect(result.audits).toHaveLength(autoCount);

        result.audits.forEach((audit, i) => {
          const step = plan.steps[i];
          expect(step.tier).toBe("AUTO");
          expect(audit.step_id).toBe(step.step_id);
          expect(audit.action).toEqual(step.action);
          expect(audit.authorization).toBe("auto");
          expect(audit.outcome).toBe("success");
          expect(audit.reversible).toBe(step.action.reversible);
          expect(audit.undone).toBe(false);
          expect(audit.executed_at).toBe(FIXED_NOW);
        });

        const ids = result.audits.map((a) => a.audit_id);
        expect(new Set(ids).size).toBe(ids.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
