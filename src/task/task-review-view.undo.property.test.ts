// Feature: life-emotion-companion, Property 46: Undo is offered exactly for reversible executed actions
//
// Property 46 (R15.14): TaskReviewView's `isUndoable` predicate decides, per
// executed action, whether an undo control may be offered. It is pure, total,
// and deterministic, returning `true` if and only if the action's descriptor is
// reversible. The predicate has two overloads:
//   (a) isUndoable(action: ActionDescriptor) === action.reversible
//   (b) isUndoable(audit: AuditRecord)       === audit.action.reversible
// The AuditRecord overload reads reversibility from the *recorded action
// descriptor* (audit.action.reversible), not from the audit row's own top-level
// `reversible` flag, so the generator deliberately lets those two diverge.
//
// Validates: Requirements 15.14

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ActionDescriptor, AuditRecord } from "@/types/index";
import { isUndoable } from "./task-review-view";

const NUM_RUNS = 100;

/**
 * An arbitrary ActionDescriptor spanning every combination of the five boolean
 * classification flags, an arbitrary `type`, and an optional `payload`. The
 * `reversible` flag — the sole input the predicate depends on — is freely
 * `fc.boolean()` so both outcomes are exercised.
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

/**
 * An arbitrary AuditRecord carrying an arbitrary action descriptor. The audit
 * row's own top-level `reversible` flag is generated independently of
 * `action.reversible` so the test confirms the predicate keys off the recorded
 * action descriptor, not the audit row's flag.
 */
const auditArb: fc.Arbitrary<AuditRecord> = fc.record(
  {
    audit_id: fc.string(),
    user_id: fc.string(),
    plan_id: fc.string(),
    step_id: fc.string(),
    action: actionArb,
    executed_at: fc.integer(),
    authorization: fc.constantFrom<AuditRecord["authorization"]>("auto", "approved"),
    outcome: fc.constantFrom<AuditRecord["outcome"]>("success", "failure"),
    failure_reason: fc.option(fc.string(), { nil: undefined }),
    reversible: fc.boolean(),
    undone: fc.boolean(),
  },
  {
    requiredKeys: [
      "audit_id",
      "user_id",
      "plan_id",
      "step_id",
      "action",
      "executed_at",
      "authorization",
      "outcome",
      "reversible",
      "undone",
    ],
  },
);

describe("Property 46: Undo is offered exactly for reversible executed actions", () => {
  it("isUndoable(action) === action.reversible for arbitrary ActionDescriptors", () => {
    fc.assert(
      fc.property(actionArb, (action) => {
        expect(isUndoable(action)).toBe(action.reversible);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("isUndoable(audit) === audit.action.reversible for arbitrary AuditRecords", () => {
    fc.assert(
      fc.property(auditArb, (audit) => {
        expect(isUndoable(audit)).toBe(audit.action.reversible);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("keys off the recorded action descriptor, not the audit row's own reversible flag", () => {
    // Force the audit row's top-level `reversible` to diverge from
    // `action.reversible`; the predicate must follow the action descriptor.
    const divergentArb: fc.Arbitrary<AuditRecord> = auditArb.map((audit) => ({
      ...audit,
      reversible: !audit.action.reversible,
    }));

    fc.assert(
      fc.property(divergentArb, (audit) => {
        expect(isUndoable(audit)).toBe(audit.action.reversible);
        expect(isUndoable(audit)).not.toBe(audit.reversible);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
