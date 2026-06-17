// Feature: life-emotion-companion, Property 39: Action tier classification is total, deterministic, and tier-correct
//
// Property 39 (R15.2, R15.3, R15.4, R15.7, R16.9): The Action_Registry's
// `classify` is a pure, total, deterministic function over the boolean flags of
// an ActionDescriptor:
//   (a) Total: for any ActionDescriptor it returns one of the two defined risk
//       tiers, "AUTO" or "APPROVAL_REQUIRED" (R15.2).
//   (b) Deterministic: classifying the same descriptor twice yields the same
//       tier; classifying two structurally-equal descriptors yields equal tiers.
//   (c) Tier-correct: the result is "AUTO" iff the action is reversible AND not
//       outbound AND not external-facing AND not cost-incurring AND not an
//       Emotional_Decision; otherwise "APPROVAL_REQUIRED" (R15.3, R15.4).
//   (d) An Emotional_Decision always forces "APPROVAL_REQUIRED" regardless of
//       every other flag (R15.7, R16.9).
//
// Validates: Requirements 15.2, 15.3, 15.4, 15.7, 16.9

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ActionDescriptor, RiskTier } from "@/types/index";
import { classify } from "./action-registry";

const NUM_RUNS = 100;

/** The two defined risk tiers (R15.2). */
const TIERS: readonly RiskTier[] = ["AUTO", "APPROVAL_REQUIRED"];

/**
 * An arbitrary ActionDescriptor covering every combination of the five
 * classification flags (each freely `fc.boolean()`), an arbitrary action
 * `type`, and an optional `payload`. This intelligently spans the full
 * 2^5 = 32 boolean input space the classifier depends on.
 */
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
  { requiredKeys: ["type", "outbound", "external_facing", "reversible", "cost_incurring", "emotional_decision"] },
);

/** Reference oracle for the expected tier, mirroring the AUTO conjunction. */
function expectedTier(a: ActionDescriptor): RiskTier {
  const isAuto =
    a.reversible &&
    !a.outbound &&
    !a.external_facing &&
    !a.cost_incurring &&
    !a.emotional_decision;
  return isAuto ? "AUTO" : "APPROVAL_REQUIRED";
}

describe("Property 39: Action tier classification is total, deterministic, and tier-correct", () => {
  it("(a) is total: always returns one of the two defined risk tiers", () => {
    fc.assert(
      fc.property(actionArb, (action) => {
        expect(TIERS).toContain(classify(action));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) is deterministic: same input yields the same output across two calls", () => {
    fc.assert(
      fc.property(actionArb, (action) => {
        const first = classify(action);
        const second = classify(action);
        expect(second).toBe(first);

        // Structurally-equal descriptors classify identically.
        const clone: ActionDescriptor = { ...action };
        expect(classify(clone)).toBe(first);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(c) is tier-correct: AUTO iff reversible && !outbound && !external_facing && !cost_incurring && !emotional_decision", () => {
    fc.assert(
      fc.property(actionArb, (action) => {
        const tier = classify(action);
        expect(tier).toBe(expectedTier(action));

        const isAuto =
          action.reversible &&
          !action.outbound &&
          !action.external_facing &&
          !action.cost_incurring &&
          !action.emotional_decision;
        expect(tier === "AUTO").toBe(isAuto);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("(d) an Emotional_Decision always forces APPROVAL_REQUIRED regardless of other flags", () => {
    const emotionalArb: fc.Arbitrary<ActionDescriptor> = actionArb.map(
      (action) => ({ ...action, emotional_decision: true }),
    );

    fc.assert(
      fc.property(emotionalArb, (action) => {
        expect(classify(action)).toBe("APPROVAL_REQUIRED");
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
