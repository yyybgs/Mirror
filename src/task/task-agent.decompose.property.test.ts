// Feature: life-emotion-companion, Property 44: Plan decomposition respects the 1..50 bound and the no-valid-step case
//
// Property 44 (R15.1, R15.19): `createTaskAgent(...).decomposeGoal` honours the
// inclusive [1, 50] plan-size bound, counting only VALID proposals (non-empty
// step_id, non-whitespace description, non-empty action.type):
//   (1) When the number of valid proposals is in 1..50 — even when mixed with
//       invalid proposals — decomposeGoal returns a TaskPlan whose ordered steps
//       number exactly the valid count (each `order` sequential, each `tier`
//       classified), and the plan is persisted via putTaskPlan exactly once.
//   (2) When the valid count is 0 (empty list or all-invalid proposals) OR above
//       50, decomposeGoal returns { ok: false, reason: "not_decomposable" } and
//       NO plan is persisted (putTaskPlan is never called).
//
// Validates: Requirements 15.1, 15.19

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ActionDescriptor, Goal, RiskTier, TaskPlan } from "@/types/index";
import {
  createTaskAgent,
  isDecomposed,
  type ProposedStep,
  type TaskPlanStore,
} from "./task-agent";

const NUM_RUNS = 100;

/** The two defined risk tiers (R15.2). */
const TIERS: readonly RiskTier[] = ["AUTO", "APPROVAL_REQUIRED"];

/** A deterministic Goal — decomposition does not depend on its content here. */
const GOAL: Goal = {
  goal_id: "goal-1",
  user_id: "user-1",
  statement: "do the thing",
  source: "user",
  created_at: 1_000,
};

/** A spy store recording how many times a plan was persisted (R15.12). */
function makeSpyStore(): TaskPlanStore & { calls: TaskPlan[] } {
  const calls: TaskPlan[] = [];
  return {
    calls,
    async putTaskPlan(_userId: string, plan: TaskPlan): Promise<void> {
      calls.push(plan);
    },
  };
}

/** A stub gateway returning a fixed, generated proposal list (R15.1). */
function makeGateway(proposals: readonly ProposedStep[]) {
  return { decompose: async () => proposals };
}

/** Build an agent over the stub gateway + spy store with deterministic ids/clock. */
function makeAgent(proposals: readonly ProposedStep[]) {
  const store = makeSpyStore();
  const agent = createTaskAgent({
    gateway: makeGateway(proposals),
    store,
    newPlanId: () => "plan-1",
    now: () => 2_000,
  });
  return { agent, store };
}

/** An arbitrary action whose `type` is always non-empty (a valid action). */
const validActionArb: fc.Arbitrary<ActionDescriptor> = fc.record({
  type: fc.string().map((t) => `act-${t}`),
  outbound: fc.boolean(),
  external_facing: fc.boolean(),
  reversible: fc.boolean(),
  cost_incurring: fc.boolean(),
  emotional_decision: fc.boolean(),
  payload: fc.option(fc.string(), { nil: undefined }),
});

/**
 * A VALID proposal: non-empty step_id, non-whitespace description, and an action
 * with a non-empty `type`. Prefixes guarantee the non-empty / non-whitespace
 * invariants regardless of the generated suffix.
 */
const validProposalArb: fc.Arbitrary<ProposedStep> = fc.record({
  step_id: fc.string().map((s) => `id-${s}`),
  description: fc.string().map((d) => `desc-${d}`),
  action: validActionArb,
});

/**
 * An INVALID proposal: violates at least one validity rule — an empty step_id,
 * a whitespace-only description, or an action with an empty `type`.
 */
const invalidProposalArb: fc.Arbitrary<ProposedStep> = fc.oneof(
  // empty step_id
  fc.record({
    step_id: fc.constant(""),
    description: fc.string().map((d) => `desc-${d}`),
    action: validActionArb,
  }),
  // whitespace-only (or empty) description
  fc.record({
    step_id: fc.string().map((s) => `id-${s}`),
    description: fc.constantFrom("", " ", "   ", "\t", "\n", " \t\n "),
    action: validActionArb,
  }),
  // empty action.type
  fc.record({
    step_id: fc.string().map((s) => `id-${s}`),
    description: fc.string().map((d) => `desc-${d}`),
    action: validActionArb.map((a) => ({ ...a, type: "" })),
  }),
);

/**
 * Shuffle a fixed set of items into an arbitrary order so valid and invalid
 * proposals are genuinely interleaved. The valid count is preserved regardless
 * of order, since validity is per-element.
 */
function shuffleArb<T>(items: readonly T[]): fc.Arbitrary<T[]> {
  if (items.length === 0) {
    return fc.constant([]);
  }
  return fc
    .array(fc.double({ min: 0, max: 1, noNaN: true }), {
      minLength: items.length,
      maxLength: items.length,
    })
    .map((keys) =>
      items
        .map((item, i) => ({ item, key: keys[i] }))
        .sort((a, b) => a.key - b.key)
        .map((x) => x.item),
    );
}

describe("Property 44: Plan decomposition respects the 1..50 bound and the no-valid-step case", () => {
  it("(1) valid count in 1..50 (mixed with invalid) yields a TaskPlan of exactly that many ordered, classified steps, persisted once", async () => {
    const arb = fc
      .tuple(
        fc.array(validProposalArb, { minLength: 1, maxLength: 50 }),
        fc.array(invalidProposalArb, { maxLength: 12 }),
      )
      .chain(([valids, invalids]) =>
        shuffleArb([...valids, ...invalids]).map((proposals) => ({
          proposals,
          validCount: valids.length,
        })),
      );

    await fc.assert(
      fc.asyncProperty(arb, async ({ proposals, validCount }) => {
        const { agent, store } = makeAgent(proposals);
        const result = await agent.decomposeGoal(GOAL.user_id, GOAL);

        expect(isDecomposed(result)).toBe(true);
        if (!isDecomposed(result)) {
          return;
        }
        // Exactly one step per valid proposal (R15.1).
        expect(result.steps.length).toBe(validCount);
        // Ordered sequentially with a classified tier (R15.1, R15.2).
        result.steps.forEach((step, index) => {
          expect(step.order).toBe(index);
          expect(TIERS).toContain(step.tier);
          expect(step.state).toBe("planned");
        });
        // Persisted exactly once (R15.12).
        expect(store.calls.length).toBe(1);
        expect(store.calls[0]).toBe(result);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(2a) zero valid proposals (empty or all-invalid) yields not_decomposable and persists nothing", async () => {
    const arb = fc.array(invalidProposalArb, { maxLength: 20 });

    await fc.assert(
      fc.asyncProperty(arb, async (proposals) => {
        const { agent, store } = makeAgent(proposals);
        const result = await agent.decomposeGoal(GOAL.user_id, GOAL);

        expect(isDecomposed(result)).toBe(false);
        expect(result).toEqual({ ok: false, reason: "not_decomposable" });
        // No plan persisted (R15.19).
        expect(store.calls.length).toBe(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(2b) more than 50 valid proposals exceeds the cap: not_decomposable, persists nothing", async () => {
    const arb = fc
      .tuple(
        fc.array(validProposalArb, { minLength: 51, maxLength: 80 }),
        fc.array(invalidProposalArb, { maxLength: 12 }),
      )
      .chain(([valids, invalids]) => shuffleArb([...valids, ...invalids]));

    await fc.assert(
      fc.asyncProperty(arb, async (proposals) => {
        const { agent, store } = makeAgent(proposals);
        const result = await agent.decomposeGoal(GOAL.user_id, GOAL);

        expect(isDecomposed(result)).toBe(false);
        expect(result).toEqual({ ok: false, reason: "not_decomposable" });
        // Over-cap proposals create no plan (R15.1, R15.19).
        expect(store.calls.length).toBe(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
