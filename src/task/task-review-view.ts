/**
 * TaskReviewView — pure, deterministic projections backing the Task Review &
 * Approval view (R15.13, R15.14).
 *
 * When the User opens the task review view, Mirror shows the User's Task_Steps
 * grouped for display and decides, per executed action, whether an undo control
 * may be offered:
 *  - `groupSteps` partitions a Task_Plan's ordered Task_Steps into three display
 *    groups — planned, pending, and executed — such that every step appears in
 *    EXACTLY ONE group and no step is dropped or duplicated (R15.13, Property 47);
 *  - `isUndoable` reports whether an executed action may be undone, which holds
 *    if and only if the action's descriptor is reversible (R15.14, Property 46).
 *
 * Both functions are pure, total, and deterministic over already-loaded records:
 * no I/O, no LLM, no mutation of their inputs. Group membership is derived from
 * each step's `state` via an exhaustive mapping (see `groupForState`) so the
 * partition is total — every one of the eight `StepState` values lands in
 * exactly one bucket — and the TypeScript compiler enforces exhaustiveness, so a
 * newly added state cannot silently fall through unclassified.
 */

import type { ActionDescriptor, AuditRecord, StepState, TaskPlan, TaskStep } from "@/types/index";

/**
 * The task-review projection (R15.13): a Task_Plan's steps partitioned into the
 * three display groups. Every step of the source plan appears in exactly one of
 * these arrays, preserving the plan's original step order within each group.
 */
export interface StepGroups {
  /**
   * Steps that are not yet acted upon and are not blocking on the User:
   * `planned` (queued for the execution loop) and `executing` (an AUTO step
   * currently in flight, R15.8). These are the upcoming/active steps.
   */
  planned: TaskStep[];
  /**
   * Steps blocking on the User for an APPROVAL_REQUIRED decision (R15.9):
   * `awaiting_approval` (an approval request has been presented) and `drafted`
   * (the action has been prepared while approval is pending, R15.6).
   */
  pending: TaskStep[];
  /**
   * Steps that have reached a terminal outcome and will not be acted on again:
   * `executed` (completed, R15.12), `failed` (an AUTO step that halted the plan,
   * R15.17), `rejected` (the User declined an APPROVAL_REQUIRED action, R15.18),
   * and `skipped` (passed over). These are the concluded steps.
   */
  executed: TaskStep[];
}

/** The display-group key a `StepState` maps to. */
type GroupKey = keyof StepGroups;

/**
 * The single, total mapping from a step's lifecycle `state` to its display group
 * (R15.13). Every one of the eight `StepState` values is assigned to exactly one
 * group, so the resulting projection is a true partition:
 *
 *  - `planned`, `executing`            -> "planned"  (upcoming / in flight)
 *  - `awaiting_approval`, `drafted`    -> "pending"  (blocking on the User)
 *  - `executed`, `failed`, `rejected`, `skipped` -> "executed" (concluded)
 *
 * The `switch` is exhaustive: with no `default` branch and a `never`-typed final
 * assertion, adding a new `StepState` becomes a compile error until it is placed
 * in a group, guaranteeing the partition stays total.
 */
function groupForState(state: StepState): GroupKey {
  switch (state) {
    case "planned":
    case "executing":
      return "planned";
    case "awaiting_approval":
    case "drafted":
      return "pending";
    case "executed":
    case "failed":
    case "rejected":
    case "skipped":
      return "executed";
    default: {
      // Exhaustiveness guard: if a new StepState is introduced, this line fails
      // to type-check until the new state is classified above.
      const unreachable: never = state;
      return unreachable;
    }
  }
}

/**
 * Partition a Task_Plan's Task_Steps into their planned / pending / executed
 * display groups (R15.13).
 *
 * Accepts either a `TaskPlan` (the steps of which are projected) or a readonly
 * array of `TaskStep`s directly. Each step is placed in exactly one group based
 * solely on its `state`, via the total `groupForState` mapping, so every step
 * appears once and no step is dropped or duplicated (Property 47). Steps retain
 * their incoming order within each group; the inputs are never mutated.
 */
export function groupSteps(input: TaskPlan | readonly TaskStep[]): StepGroups {
  const steps: readonly TaskStep[] = Array.isArray(input) ? input : (input as TaskPlan).steps;
  const groups: StepGroups = { planned: [], pending: [], executed: [] };

  for (const step of steps) {
    groups[groupForState(step.state)].push(step);
  }

  return groups;
}

/**
 * Decide whether an executed action may be undone (R15.14).
 *
 * Returns `true` if and only if the action's descriptor is reversible
 * (Property 46). Reversible actions are exactly the neutral, internal-only AUTO
 * actions the Action_Registry permits Mirror to perform autonomously (R15.3), so
 * offering undo on reversibility alone matches "an executed AUTO action is
 * reversible". Accepts either an `ActionDescriptor` directly or an `AuditRecord`
 * (from which the recorded action descriptor is read). Pure and deterministic;
 * it does not perform the undo or touch the record's `undone` flag.
 */
export function isUndoable(action: ActionDescriptor): boolean;
export function isUndoable(audit: AuditRecord): boolean;
export function isUndoable(input: ActionDescriptor | AuditRecord): boolean {
  const action: ActionDescriptor = "action" in input ? input.action : input;
  return action.reversible;
}
