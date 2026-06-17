// Feature: life-emotion-companion, Property 48: Task planning and execution calls are counted against the budget and blockable
//
// Property 48 (R15.11): each AUTO-step execution requests an execution-call
// budget from the Cost_Governor via `canCall` and, when allowed, records a
// `"task_agent"` call against the budget; when a call would exceed the budget
// the run halts BEFORE executing that step with outcome `"budget_blocked"` and
// no further step runs.
//
// With an all-AUTO plan of N steps run at a single fixed `now` (so every call
// falls in the same window) under a budget of M maxCalls (0..N) and an empty
// ledger:
//   (a) EXACTLY min(N, M) steps execute (the executor is called min(N, M)
//       times) and min(N, M) success Audit_Records are written;
//   (b) if M < N the run halts with outcome `"budget_blocked"` and no step at or
//       beyond index M executes; if M >= N the run `"completed"`;
//   (c) the returned cost's in-window count at `now` equals min(N, M) — exactly
//       the allowed calls were recorded — and never exceeds M.
//
// Validates: Requirements 15.11

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ActionDescriptor, TaskPlan, TaskStep } from "@/types/index";
import { countInWindow, createState } from "@/cost/cost-governor";
import { executePlan, type StepExecutionOutcome } from "./task-agent";

const NUM_RUNS = 100;

/** Fixed clock: every step executes at this instant, inside the budget window. */
const NOW = 1_000_000;

/** A benign AUTO action descriptor; the loop branches on `step.tier`. */
const ACTION: ActionDescriptor = {
  type: "noop",
  outbound: false,
  external_facing: false,
  reversible: true,
  cost_incurring: false,
  emotional_decision: false,
};

/** Build an all-AUTO Task_Plan of `n` planned steps with unique step ids. */
function allAutoPlan(n: number): TaskPlan {
  const steps: TaskStep[] = Array.from({ length: n }, (_, index) => ({
    step_id: `step-${index}`,
    order: index,
    description: `step ${index}`,
    action: { ...ACTION },
    tier: "AUTO" as const,
    state: "planned" as const,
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

describe("Property 48: execution calls are counted against the budget and blockable", () => {
  it("executes exactly min(N, M) AUTO steps and blocks the rest when the budget would be exceeded", async () => {
    await fc.assert(
      fc.asyncProperty(
        // N planned steps, and a budget M somewhere in 0..N.
        fc.integer({ min: 1, max: 20 }).chain((n) =>
          fc.record({
            n: fc.constant(n),
            m: fc.integer({ min: 0, max: n }),
          }),
        ),
        async ({ n, m }) => {
          const plan = allAutoPlan(n);
          const expected = Math.min(n, m);

          // Spy executor: records each step id it is asked to run, always succeeds.
          const executed: string[] = [];
          const execute = async (
            step: TaskStep,
          ): Promise<StepExecutionOutcome> => {
            executed.push(step.step_id);
            return { ok: true };
          };

          // Empty ledger; window comfortably covers the single fixed `now`.
          const cost = createState(
            { windowMs: Number.MAX_SAFE_INTEGER, maxCalls: m },
            [],
          );

          const result = await executePlan(plan, {
            execute,
            isCrisis: false,
            cost,
            newAuditId: (() => {
              let k = 0;
              return () => `audit-${k++}`;
            })(),
            now: () => NOW,
          });

          // (a) Exactly min(N, M) steps executed, in order, and that many
          // success audits written (R15.11, R15.12).
          expect(executed).toEqual(
            plan.steps.slice(0, expected).map((s) => s.step_id),
          );
          expect(result.audits).toHaveLength(expected);
          for (const audit of result.audits) {
            expect(audit.outcome).toBe("success");
          }

          // (b) Outcome reflects whether the budget blocked the run (R15.11).
          if (m < n) {
            expect(result.outcome).toBe("budget_blocked");
            // No step at or beyond the budget index M executed.
            expect(executed).toHaveLength(m);
            const blockedStepId = plan.steps[m].step_id;
            expect(executed).not.toContain(blockedStepId);
          } else {
            expect(result.outcome).toBe("completed");
          }

          // (c) The recorded calls within the window at `now` equal min(N, M)
          // and never exceed the configured limit M (R15.11).
          const recorded = countInWindow(result.cost, NOW);
          expect(recorded).toBe(expected);
          expect(recorded).toBeLessThanOrEqual(m);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
