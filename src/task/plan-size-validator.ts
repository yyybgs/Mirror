/**
 * PlanSizeValidator — pure, deterministic check that a Task_Plan's step count
 * falls within the permitted bounds (R15.1).
 *
 * The Task_Agent decomposes a Goal into an ordered Task_Plan of between 1 and 50
 * Task_Steps inclusive. A plan with zero steps is not a valid plan, and a plan
 * with more than 50 steps exceeds the bounded-autonomy cap. This module decides,
 * in isolation from any I/O or LLM side effects, whether a given step count is
 * within that inclusive [1, 50] range.
 */

/** Inclusive lower bound on the number of Task_Steps in a Task_Plan (R15.1). */
export const MIN_PLAN_SIZE = 1;

/** Inclusive upper bound on the number of Task_Steps in a Task_Plan (R15.1). */
export const MAX_PLAN_SIZE = 50;

/**
 * Returns `true` iff `size` is an integer within the inclusive range
 * [{@link MIN_PLAN_SIZE}, {@link MAX_PLAN_SIZE}] (R15.1).
 *
 * Non-integer values (including `NaN` and infinities) are not valid plan sizes
 * and yield `false`.
 *
 * Pure and deterministic: the output depends only on `size`.
 */
export function isValidSize(size: number): boolean {
  return (
    Number.isInteger(size) && size >= MIN_PLAN_SIZE && size <= MAX_PLAN_SIZE
  );
}
