/**
 * Cost_Governor — pure, deterministic budget enforcement for LLM calls (R11).
 *
 * The Cost_Governor bounds how many LLM calls may occur within a configurable
 * rolling time window (R11.1). Every LLM-backed action (Conversation_Engine,
 * Insight_Generator, Proactive_Care, Vision_Analyzer, Chat_Import derivation,
 * Task_Agent, Deliberation_Support) asks `canCall` before generating and, when
 * allowed and not a crisis response, records the call against the budget with
 * `record` (R11.3). A call that would exceed the budget is prevented (R11.2).
 *
 * Crisis safety overrides cost: when the Crisis_Detector has classified the
 * input as a crisis, the response presenting crisis resources is always allowed
 * regardless of the budget, and such crisis calls are NOT counted or recorded
 * against the budget (R11.4).
 *
 * This module is side-effect-free: state (the ledger of recorded calls plus the
 * configurable window/limit) is passed in and a new state is returned, so the
 * budget logic can be property-tested in isolation from storage and the LLM.
 */

import type { CallRecord } from "../types/index";

/** Configurable budget: at most `maxCalls` LLM calls per rolling `windowMs` window (R11.1). */
export interface CostConfig {
  /** Length of the rolling budget window in milliseconds (R11.1). */
  windowMs: number;
  /** Maximum number of recorded (non-crisis) calls permitted within the window (R11.1). */
  maxCalls: number;
}

/**
 * The Cost_Governor's persisted budget state: the immutable configuration plus
 * the ledger of allowed, non-crisis calls recorded against the budget (R11.3).
 * Crisis calls bypass the budget and never appear in the ledger (R11.4).
 */
export interface CostGovernorState {
  config: CostConfig;
  ledger: CallRecord[];
}

/** The outcome of a budget check (R11.1, R11.2, R11.4). */
export interface CallDecision {
  /** True iff the call may proceed: either under budget, or a crisis bypass (R11.2, R11.4). */
  allowed: boolean;
  /** True iff the call was allowed solely because it is a crisis response (R11.4). */
  bypassed: boolean;
  /** Number of recorded calls counted within the window at the time of the check (R11.1). */
  inWindowCount: number;
  /** The configured maximum for the window (R11.1). */
  limit: number;
}

/**
 * Default budget configuration. The window and limit are configurable per
 * deployment (R11.1); these values keep the MVP affordable while remaining
 * usable. They are intentionally overridable via {@link createState}.
 */
export const DEFAULT_COST_CONFIG: CostConfig = {
  windowMs: 60 * 60 * 1000, // 1 hour rolling window
  maxCalls: 100,
};

/**
 * Construct a Cost_Governor state. The ledger defaults to empty; callers may
 * seed it with previously persisted call records loaded from the Memory_Store.
 * Pure: returns a fresh state object and copies the provided ledger.
 */
export function createState(
  config: CostConfig = DEFAULT_COST_CONFIG,
  ledger: CallRecord[] = [],
): CostGovernorState {
  return { config, ledger: [...ledger] };
}

/**
 * Count the recorded calls that fall within the rolling window ending at `now`,
 * i.e. calls whose timestamp lies in the inclusive interval
 * `[now - config.windowMs, now]` (R11.1). Calls outside the window (older than
 * the window or stamped in the future relative to `now`) are not counted. Pure
 * and deterministic for the same state and `now`.
 */
export function countInWindow(state: CostGovernorState, now: number): number {
  const windowStart = now - state.config.windowMs;
  let count = 0;
  for (const call of state.ledger) {
    if (call.at >= windowStart && call.at <= now) {
      count += 1;
    }
  }
  return count;
}

/**
 * Decide whether an LLM call may proceed at time `now` (R11.1, R11.2, R11.4).
 *
 * A call is allowed iff:
 *  - `isCrisis` is true — a crisis response always proceeds regardless of the
 *    budget (R11.4); or
 *  - the number of recorded calls within the rolling window is strictly less
 *    than the configured `maxCalls` (R11.1). When the count has reached the
 *    limit, a non-crisis call is prevented (R11.2).
 *
 * Pure and deterministic for the same state, `now`, and `isCrisis`.
 */
export function canCall(
  state: CostGovernorState,
  now: number,
  isCrisis: boolean,
): CallDecision {
  const inWindowCount = countInWindow(state, now);
  const limit = state.config.maxCalls;
  const underBudget = inWindowCount < limit;
  return {
    allowed: isCrisis || underBudget,
    bypassed: isCrisis && !underBudget,
    inWindowCount,
    limit,
  };
}

/**
 * Record an allowed, non-crisis LLM call against the budget (R11.3), returning a
 * new state with the call appended to the ledger. Crisis responses bypass the
 * budget and MUST NOT be recorded (R11.4); callers record only the calls they
 * actually counted against the budget. Pure: the input state is not mutated.
 */
export function record(
  state: CostGovernorState,
  call: CallRecord,
): CostGovernorState {
  return { config: state.config, ledger: [...state.ledger, call] };
}
