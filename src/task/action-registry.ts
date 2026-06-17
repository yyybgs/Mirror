/**
 * Action_Registry — pure, total, deterministic risk-tier classifier (R15.2).
 *
 * Every executable action is assigned to exactly one of two risk tiers
 * (R15.2):
 *
 * - `"AUTO"` — neutral, transactional, reversible, and internal-only actions
 *   the Task_Agent may execute without User approval (R15.3, R15.5).
 * - `"APPROVAL_REQUIRED"` — outbound, external-facing, irreversible, or
 *   cost-incurring actions, which the Task_Agent may only prepare or draft
 *   until the User explicitly approves them (R15.4, R15.6).
 *
 * An action is classified `"AUTO"` iff it is reversible AND not outbound AND
 * not external-facing AND not cost-incurring AND not an Emotional_Decision;
 * otherwise it is `"APPROVAL_REQUIRED"`. An Emotional_Decision always forces
 * `"APPROVAL_REQUIRED"` regardless of the other flags (R15.7).
 *
 * The same classifier governs any action the User chooses to take after a
 * Reflection or Reflective_Suggestion: should that action be an
 * Emotional_Decision or be outbound, external-facing, irreversible, or
 * cost-incurring, it is routed onto the APPROVAL_REQUIRED path (R16.9).
 *
 * This module performs no I/O and has no side effects, so the classification
 * is total (defined for every ActionDescriptor) and deterministic (the same
 * descriptor always yields the same tier).
 */

import type { ActionDescriptor, RiskTier } from "../types/index";

/**
 * Classifies an executable action into exactly one risk tier (R15.2-R15.4,
 * R15.7, R16.9).
 *
 * Returns `"AUTO"` iff the action is reversible AND not outbound AND not
 * external-facing AND not cost-incurring AND not an Emotional_Decision;
 * otherwise returns `"APPROVAL_REQUIRED"`. An Emotional_Decision is always
 * `"APPROVAL_REQUIRED"` because the `emotional_decision` flag participates in
 * the AUTO conjunction as a negation (R15.7).
 *
 * Total and deterministic: depends only on the boolean flags of `action`.
 */
export function classify(action: ActionDescriptor): RiskTier {
  const isAuto =
    action.reversible &&
    !action.outbound &&
    !action.external_facing &&
    !action.cost_incurring &&
    !action.emotional_decision;

  return isAuto ? "AUTO" : "APPROVAL_REQUIRED";
}
