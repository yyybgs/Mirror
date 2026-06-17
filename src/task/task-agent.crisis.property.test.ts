// Feature: life-emotion-companion, Property 41: Crisis suspends autonomous execution
//
// Property 41 (R15.10): A crisis suspends autonomous execution entirely. When
// `executePlan` is invoked with `deps.isCrisis === true`, for ANY Task_Plan —
// regardless of the mix of its steps' risk tiers and lifecycle states, its
// status, or its cursor — the bounded execution loop does NOT run:
//   (a) the injected action executor is NEVER called (no side effect occurs);
//   (b) the run concludes with outcome `"suspended_crisis"`;
//   (c) the returned plan deep-equals the input plan (it is returned unchanged);
//   (d) no Audit_Records are written (`audits` is empty);
//   (e) the Cost_Governor state is returned unchanged (the same input cost).
//
// Validates: Requirements 15.10

import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type {
  ActionDescriptor,
  PlanStatus,
  RiskTier,
  StepState,
  TaskPlan,
  TaskStep,
} from "@/types/index";
import {
  executePlan,
  type ExecuteFn,
  type ExecutePlanDeps,
} from "./task-agent";
import {
  createState,
  type CostConfig,
  type CostGovernorState,
} from "../cost/cost-governor";
import type { CallRecord } from "@/types/index";

const NUM_RUNS = 100;

/** Every defined risk tier, so generated plans freely mix AUTO and APPROVAL_REQUIRED steps (R15.2). */
const tierArb: fc.Arbitrary<RiskTier> = fc.constantFrom<RiskTier>(
  "AUTO",
  "APPROVAL_REQUIRED",
);

/** Every defined step lifecycle state, so generated plans mix step states freely (R15.8). */
const stepStateArb: fc.Arbitrary<StepState> = fc.constantFrom<StepState>(
  "planned",
  "executing",
  "awaiting_approval",
  "drafted",
  "executed",
  "rejected",
  "failed",
  "skipped",
);

/** Every defined plan status, so the crisis suspension is exercised from any plan posture. */
const planStatusArb: fc.Arbitrary<PlanStatus> = fc.constantFrom<PlanStatus>(
  "planning",
  "executing",
  "pending_approval",
  "halted",
  "completed",
  "cancelled",
  "failed",
);

/** An arbitrary ActionDescriptor spanning the full boolean-flag input space. */
const actionArb: fc.Arbitrary<ActionDescriptor> = fc.record(
  {
    type: fc.string(),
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
 * An arbitrary TaskStep with a freely-chosen tier and state (the `order` is set
 * by the plan generator to its index). This deliberately allows tiers/states
 * that would otherwise drive execution (e.g. AUTO + planned) so the test proves
 * the crisis short-circuit fires before any of that logic is reached.
 */
const stepArb: fc.Arbitrary<TaskStep> = fc.record({
  step_id: fc.string({ minLength: 1 }),
  order: fc.integer({ min: 0, max: 49 }),
  description: fc.string(),
  action: actionArb,
  tier: tierArb,
  state: stepStateArb,
});

/**
 * An arbitrary TaskPlan: 0..50 steps of any tier/state mix, any status, and a
 * cursor that may sit before, within, or past the step list. The empty-steps
 * case is intentionally permitted to confirm the crisis branch never even
 * inspects the loop bounds.
 */
const planArb: fc.Arbitrary<TaskPlan> = fc
  .record({
    plan_id: fc.string({ minLength: 1 }),
    user_id: fc.string({ minLength: 1 }),
    goal_id: fc.string({ minLength: 1 }),
    steps: fc.array(stepArb, { minLength: 0, maxLength: 12 }),
    status: planStatusArb,
    created_at: fc.integer({ min: 0, max: 8_000_000 }),
    updated_at: fc.integer({ min: 0, max: 8_000_000 }),
  })
  .chain((base) =>
    fc
      .integer({ min: -2, max: base.steps.length + 2 })
      .map((cursor) => ({
        ...base,
        // Normalize each step's `order` to its position for a well-formed plan.
        steps: base.steps.map((s, i) => ({ ...s, order: i })),
        cursor,
      })),
  );

/** A non-crisis caller for seeding the Cost_Governor ledger. */
const callerArb = fc.constantFrom<CallRecord["caller"]>(
  "conversation",
  "task_agent",
  "deliberation",
);

/** An arbitrary Cost_Governor state with a non-trivial config and seeded ledger. */
const costConfigArb: fc.Arbitrary<CostConfig> = fc.record({
  windowMs: fc.integer({ min: 1, max: 1_000_000 }),
  maxCalls: fc.integer({ min: 0, max: 10 }),
});

const costStateArb: fc.Arbitrary<CostGovernorState> = fc
  .tuple(
    costConfigArb,
    fc.array(
      fc.record({ caller: callerArb, at: fc.integer({ min: 0, max: 8_000_000 }) }),
      { maxLength: 12 },
    ),
  )
  .map(([config, ledger]) => createState(config, ledger));

describe("Property 41: Crisis suspends autonomous execution", () => {
  it("never executes any step and returns the plan, audits, and cost unchanged when isCrisis is true", async () => {
    await fc.assert(
      fc.asyncProperty(planArb, costStateArb, async (plan, cost) => {
        // A snapshot of the input plan taken BEFORE the call, used to prove the
        // returned plan is byte-for-byte unchanged (the input was not mutated).
        const planSnapshot: TaskPlan = structuredClone(plan);

        // A spy executor: it must NEVER be invoked during a crisis (R15.10).
        const execute: ExecuteFn = vi.fn(async () => ({ ok: true as const }));

        const deps: ExecutePlanDeps = {
          execute,
          isCrisis: true,
          cost,
          newAuditId: () => "audit-should-not-be-used",
          now: () => 1_000_000,
        };

        const result = await executePlan(plan, deps);

        // (a) No step executed — the injected executor was never called.
        expect(execute).not.toHaveBeenCalled();

        // (b) The run concluded as a crisis suspension.
        expect(result.outcome).toBe("suspended_crisis");

        // (c) The returned plan deep-equals the input (returned unchanged), and
        //     the input plan object itself was not mutated.
        expect(result.plan).toStrictEqual(planSnapshot);
        expect(plan).toStrictEqual(planSnapshot);

        // (d) No Audit_Records were written.
        expect(result.audits).toStrictEqual([]);

        // (e) The Cost_Governor state is the same input cost, unchanged.
        expect(result.cost).toBe(cost);
        expect(result.cost).toStrictEqual(cost);

        // No approval request is emitted when suspended for a crisis.
        expect(result.approvalRequest).toBeUndefined();
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
