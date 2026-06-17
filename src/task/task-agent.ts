/**
 * Task_Agent — goal decomposition (R15.1, R15.19, R15.2).
 *
 * The Task_Agent turns a {@link Goal} into an ordered {@link TaskPlan} of between
 * 1 and 50 {@link TaskStep}s inclusive and walks it through a bounded execution
 * loop. This module implements the FIRST stage of that pipeline — decomposition:
 *
 *  - A Goal is handed to a mockable {@link PlanGateway} (the non-deterministic LLM
 *    planner) which proposes an ordered list of step descriptors (R15.1).
 *  - Each proposed step's executable action is classified into exactly one risk
 *    tier — `AUTO` or `APPROVAL_REQUIRED` — by the Action_Registry's
 *    {@link classify}, never trusted from the planner (R15.2).
 *  - The proposals are validated and the resulting valid-step count is checked
 *    against the inclusive [1, 50] plan-size bound via {@link isValidSize}
 *    (R15.1). A count of 0 (no valid step) or above 50 is not a plan: in that
 *    case NO plan is created and the caller receives a `not_decomposable`
 *    result so it can tell the User the Goal could not be planned (R15.19).
 *  - When the bound holds, an ordered Task_Plan is assembled — each step given a
 *    sequential `order`, its classified `tier`, and the initial lifecycle state
 *    `"planned"` — and persisted through the injected store (R15.12). The
 *    bounded execution loop (a later stage) advances it from there.
 *
 * Determinism & isolation: all non-determinism is injected. The LLM proposal is
 * behind {@link PlanGateway}; the plan id and the timestamps come from injected
 * `newPlanId` and `now` providers; persistence is behind a narrow store seam.
 * Given the same proposals, ids, and clock, `decomposeGoal` produces the same
 * Task_Plan, so the assembly logic is fully reproducible under test.
 */

import type {
  ActionDescriptor,
  AuditRecord,
  Goal,
  StepState,
  TaskPlan,
  TaskStep,
} from "../types/index";
import {
  canCall,
  record as recordCall,
  type CostGovernorState,
} from "../cost/cost-governor";
import {
  enforce,
  type NonDiagnosticLexicon,
} from "../guard/non-diagnostic-guard";
import { classify } from "./action-registry";
import { isValidSize } from "./plan-size-validator";
import { isUndoable } from "./task-review-view";

/**
 * A single step descriptor proposed by the {@link PlanGateway}.
 *
 * The planner supplies only the intrinsic content of a step — a stable id, a
 * human-readable description, and the one executable action the step performs.
 * The Task_Agent derives the remaining {@link TaskStep} fields itself: it assigns
 * the `order` from the step's position, the `tier` from the Action_Registry, and
 * the initial `state` (`"planned"`). The planner is therefore never trusted to
 * self-classify an action's risk tier (R15.2).
 */
export interface ProposedStep {
  /** Stable primary key for the step (planner-assigned). */
  step_id: string;
  /** Human-readable description of the unit of work. */
  description: string;
  /** The single executable action this step performs (R15.1). */
  action: ActionDescriptor;
}

/**
 * The mockable LLM decomposition seam (R15.1, R15.19).
 *
 * `decompose` proposes the ordered step descriptors for a Goal. It returns an
 * empty array — or only invalid descriptors — when the Goal cannot be
 * decomposed into at least one valid Task_Step, which the Task_Agent surfaces as
 * `not_decomposable` (R15.19). Behind this interface sits a non-deterministic
 * LLM; the interface lets tests substitute a deterministic stub.
 */
export interface PlanGateway {
  decompose(goal: Goal): Promise<readonly ProposedStep[]>;
}

/**
 * The narrow persistence seam the Task_Agent needs to persist a created plan
 * (R15.12). Structurally satisfied by the Memory_Store's `putTaskPlan`.
 */
export interface TaskPlanStore {
  putTaskPlan(userId: string, plan: TaskPlan): Promise<void>;
}

/** Injected collaborators for the Task_Agent decomposition stage. */
export interface TaskAgentDeps {
  /** The mockable LLM planner (R15.1). */
  gateway: PlanGateway;
  /** Persistence for a successfully created Task_Plan (R15.12). */
  store: TaskPlanStore;
  /** Generates the new Task_Plan's primary key. Injected for determinism. */
  newPlanId: () => string;
  /** Monotonic clock (ms) stamping the plan's created/updated times. */
  now: () => number;
}

/**
 * The outcome of {@link TaskAgent.decomposeGoal}: either the created
 * {@link TaskPlan}, or a typed rejection when the Goal could not be planned
 * (R15.19). The rejection carries no plan — none is created or persisted.
 */
export type DecomposeResult =
  | TaskPlan
  | { readonly ok: false; readonly reason: "not_decomposable" };

/** The Task_Agent surface implemented by this module (decomposition stage). */
export interface TaskAgent {
  /**
   * Decompose a Goal into an ordered Task_Plan of 1..50 steps, or report that it
   * could not be planned (R15.1, R15.2, R15.19).
   */
  decomposeGoal(userId: string, goal: Goal): Promise<DecomposeResult>;
}

/** The shared `not_decomposable` rejection value (R15.19). */
const NOT_DECOMPOSABLE: { readonly ok: false; readonly reason: "not_decomposable" } = {
  ok: false,
  reason: "not_decomposable",
};

/**
 * Decide whether a proposed step is a *valid* Task_Step candidate (R15.19).
 *
 * A proposal counts toward the plan only when it carries a non-empty step id, a
 * non-empty (non-whitespace) description, and an action with a non-empty `type`.
 * Malformed proposals do not count, so a Goal whose only proposals are malformed
 * is treated as yielding zero valid steps — i.e. `not_decomposable`.
 */
function isValidProposal(step: ProposedStep): boolean {
  if (step === null || typeof step !== "object") {
    return false;
  }
  const hasId = typeof step.step_id === "string" && step.step_id.length > 0;
  const hasDescription =
    typeof step.description === "string" && step.description.trim().length > 0;
  const action = step.action;
  const hasAction =
    action !== null &&
    typeof action === "object" &&
    typeof action.type === "string" &&
    action.type.length > 0;
  return hasId && hasDescription && hasAction;
}

/**
 * Build the ordered, classified Task_Steps from validated proposals (R15.1,
 * R15.2). Each step takes its zero-based position as `order`, its tier from the
 * Action_Registry's {@link classify}, and the initial lifecycle state
 * `"planned"`. Pure: depends only on the proposals.
 */
function buildSteps(proposals: readonly ProposedStep[]): TaskStep[] {
  const planned: StepState = "planned";
  return proposals.map((proposal, index) => ({
    step_id: proposal.step_id,
    order: index,
    description: proposal.description,
    action: proposal.action,
    tier: classify(proposal.action),
    state: planned,
  }));
}

/**
 * Construct a {@link TaskAgent} bound to its injected collaborators.
 *
 * The returned `decomposeGoal`:
 *   1. asks the {@link PlanGateway} to propose step descriptors for the Goal;
 *   2. keeps only valid proposals (see {@link isValidProposal});
 *   3. rejects with `not_decomposable` when the valid-step count is outside the
 *      inclusive [1, 50] bound — covering both the no-valid-step case and an
 *      over-cap proposal of more than 50 steps — creating and persisting NO plan
 *      (R15.1, R15.19);
 *   4. otherwise assembles an ordered, tier-classified Task_Plan (status
 *      `"planning"`, cursor at the first step), persists it (R15.12), and
 *      returns it. The bounded execution loop advances the plan from here.
 */
export function createTaskAgent(deps: TaskAgentDeps): TaskAgent {
  const { gateway, store, newPlanId, now } = deps;

  return {
    async decomposeGoal(userId: string, goal: Goal): Promise<DecomposeResult> {
      const proposals = await gateway.decompose(goal);
      const validProposals = (proposals ?? []).filter(isValidProposal);

      // The 1..50 bound (R15.1) is the single gate: 0 valid steps (R15.19) and
      // any count above 50 both fail isValidSize, so no plan is created.
      if (!isValidSize(validProposals.length)) {
        return NOT_DECOMPOSABLE;
      }

      const timestamp = now();
      const plan: TaskPlan = {
        plan_id: newPlanId(),
        user_id: userId,
        goal_id: goal.goal_id,
        steps: buildSteps(validProposals),
        status: "planning",
        cursor: 0,
        created_at: timestamp,
        updated_at: timestamp,
      };

      await store.putTaskPlan(userId, plan);
      return plan;
    },
  };
}

/**
 * Type guard distinguishing a successful {@link DecomposeResult} (a created
 * {@link TaskPlan}) from the `not_decomposable` rejection (R15.19). Lets callers
 * branch without inspecting the discriminant directly.
 */
export function isDecomposed(result: DecomposeResult): result is TaskPlan {
  return !("ok" in result && result.ok === false);
}

// ---------------------------------------------------------------------------
// Bounded execution loop (R15.5, R15.6, R15.8-R15.12, R15.16, R15.17)
// ---------------------------------------------------------------------------

/**
 * The outcome of running the injected action executor for a single AUTO step.
 *
 * On success the executor may produce a free-text `report` (e.g. a generated
 * weekly emotion report or summary, R15.3); that text is a *generated report*
 * and is passed through the Non-Diagnostic Guard before it is retained or shown
 * (R15.16). On failure it returns a human-readable `error` describing why the
 * action could not complete, which becomes the Audit_Record's failure reason
 * (R15.17). Behind this seam sits the real side effect; tests substitute a
 * deterministic stub so the loop's decision logic is exercised without I/O.
 */
export type StepExecutionOutcome =
  | { readonly ok: true; readonly report?: string }
  | { readonly ok: false; readonly error: string };

/**
 * The injectable/mockable action executor (R15.5, R15.8, R15.17). Performs the
 * real side effect for an AUTO {@link TaskStep} and reports whether it
 * succeeded. It is only ever invoked for AUTO steps — APPROVAL_REQUIRED steps
 * are drafted, never executed, until the User approves them (R15.6).
 */
export type ExecuteFn = (step: TaskStep) => Promise<StepExecutionOutcome>;

/** Injected collaborators and state for one {@link executePlan} run. */
export interface ExecutePlanDeps {
  /** Performs the real side effect for an AUTO step (R15.5, R15.8). */
  execute: ExecuteFn;
  /**
   * Whether the Crisis_Detector currently classifies input as a crisis. When
   * true, autonomous execution is suspended entirely and no step runs (R15.10).
   */
  isCrisis: boolean;
  /**
   * The Cost_Governor budget state. Each AUTO-step execution requests budget and
   * records an allowed call against it; a call that would exceed the budget
   * halts the run before executing (R15.11).
   */
  cost: CostGovernorState;
  /** Generates a new Audit_Record primary key. Injected for determinism. */
  newAuditId: () => string;
  /** Monotonic clock (ms) stamping executions and audit records. Injected. */
  now: () => number;
  /**
   * Optional Non-Diagnostic Guard lexicon override applied to generated reports
   * and drafted action content (R15.16). Defaults to the standard lexicon.
   */
  lexicon?: Partial<NonDiagnosticLexicon>;
}

/** A request, naming the specific action, that the User must approve (R15.9). */
export interface ApprovalRequest {
  /** The Task_Plan the pending step belongs to. */
  plan_id: string;
  /** The APPROVAL_REQUIRED step awaiting the User's decision. */
  step_id: string;
  /**
   * The specific action being requested, with its drafted (guarded) content in
   * `payload`. Presented to the User; never executed without recorded approval
   * (R15.6, R15.9).
   */
  action: ActionDescriptor;
  /** Human-readable request text naming the specific action (R15.9, guarded R15.16). */
  message: string;
}

/**
 * How an {@link executePlan} run concluded:
 *  - `completed` — every remaining step was an AUTO step and all executed (R15.8);
 *  - `paused_for_approval` — the loop reached the FIRST APPROVAL_REQUIRED step,
 *    drafted it, and is awaiting the User's approval (R15.6, R15.9);
 *  - `halted_failure` — an AUTO step failed; the plan halted there (R15.17);
 *  - `budget_blocked` — an execution call would exceed the Cost_Governor budget,
 *    so the run halted before executing that step (R15.11);
 *  - `suspended_crisis` — a crisis is in effect; no step executed (R15.10).
 */
export type ExecutionOutcome =
  | "completed"
  | "paused_for_approval"
  | "halted_failure"
  | "budget_blocked"
  | "suspended_crisis";

/** The result of a single bounded execution-loop run (R15.8-R15.12, R15.17). */
export interface ExecutePlanResult {
  /**
   * The Task_Plan after this run. Returned unchanged when execution is suspended
   * for a crisis (R15.10); otherwise its `status`, `cursor`, affected step
   * `state`s, and `updated_at` reflect the run.
   */
  plan: TaskPlan;
  /** Every Audit_Record written during this run, in execution order (R15.12, R15.17). */
  audits: AuditRecord[];
  /** The Cost_Governor state after recording this run's execution calls (R15.11). */
  cost: CostGovernorState;
  /** How the run concluded. */
  outcome: ExecutionOutcome;
  /** Present iff `outcome === "paused_for_approval"`: the action to approve (R15.9). */
  approvalRequest?: ApprovalRequest;
}

/** Shallow-clone a step (and its action) so the input plan is never mutated. */
function cloneStep(step: TaskStep): TaskStep {
  return { ...step, action: { ...step.action } };
}

/**
 * Run the bounded execution loop over a {@link TaskPlan} from its current cursor
 * (R15.5, R15.6, R15.8-R15.12, R15.16, R15.17).
 *
 * Semantics, walking steps in order from `plan.cursor`:
 *  - **Crisis (R15.10):** if a crisis is in effect, autonomous execution is
 *    suspended entirely — no step executes and the plan is returned unchanged
 *    with outcome `suspended_crisis`.
 *  - **AUTO step (R15.3, R15.5, R15.8):** request an execution-call budget from
 *    the Cost_Governor; if it would exceed the budget the run halts before
 *    executing (`budget_blocked`, R15.11). Otherwise the allowed call is
 *    recorded, the action is executed via the injected executor, and the result
 *    observed: on success one Audit_Record is written (authorization `auto`,
 *    outcome `success`) and the loop proceeds; on failure a failure Audit_Record
 *    is written (outcome `failure`, with `failure_reason`) and the remainder is
 *    halted (`halted_failure`, R15.17). Any generated report passes the
 *    Non-Diagnostic Guard before being retained (R15.16).
 *  - **First APPROVAL_REQUIRED step (R15.4, R15.6, R15.7, R15.9):** the action is
 *    NOT executed. The plan status becomes `pending_approval`, the step state
 *    becomes `awaiting_approval`, the action is drafted only (its content passed
 *    through the Non-Diagnostic Guard, R15.16), and an {@link ApprovalRequest}
 *    naming the specific action is emitted. The loop stops there — the leading
 *    AUTO prefix has already run (R15.5).
 *
 * Pure given its injected dependencies: it mutates neither the input `plan` nor
 * the input `cost` state, returning fresh values instead. It never throws for a
 * recoverable executor failure; failures are captured as failure Audit_Records.
 */
export async function executePlan(
  plan: TaskPlan,
  deps: ExecutePlanDeps,
): Promise<ExecutePlanResult> {
  const { execute, isCrisis, newAuditId, now, lexicon } = deps;
  const guard = (text: string): string => enforce(text, lexicon ?? {}).text;

  // R15.10: a crisis suspends autonomous execution entirely. No step runs and
  // the plan is returned exactly as received.
  if (isCrisis) {
    return {
      plan,
      audits: [],
      cost: deps.cost,
      outcome: "suspended_crisis",
    };
  }

  const steps = plan.steps.map(cloneStep);
  const audits: AuditRecord[] = [];
  let cost = deps.cost;
  let lastTouch = plan.updated_at;
  const start = Math.min(Math.max(plan.cursor, 0), steps.length);

  for (let i = start; i < steps.length; i += 1) {
    const step = steps[i];

    // R15.4/R15.6/R15.7/R15.9: pause at the FIRST APPROVAL_REQUIRED step. Draft
    // only — never execute without recorded approval.
    if (step.tier === "APPROVAL_REQUIRED") {
      const at = now();
      lastTouch = at;

      const draftedPayload: string | undefined =
        typeof step.action.payload === "string"
          ? guard(step.action.payload)
          : undefined;
      step.action = { ...step.action, payload: draftedPayload };
      step.state = "awaiting_approval";

      const message = guard(
        `Approval required to ${step.action.type} (step: ${step.description}).`,
      );
      const approvalRequest: ApprovalRequest = {
        plan_id: plan.plan_id,
        step_id: step.step_id,
        action: { ...step.action },
        message,
      };

      const pendingPlan: TaskPlan = {
        ...plan,
        steps,
        status: "pending_approval",
        cursor: i,
        updated_at: at,
      };
      return {
        plan: pendingPlan,
        audits,
        cost,
        outcome: "paused_for_approval",
        approvalRequest,
      };
    }

    // AUTO step (R15.3, R15.5): budget-check, then execute and observe (R15.8).
    const at = now();
    const decision = canCall(cost, at, false);
    if (!decision.allowed) {
      // R15.11: the execution call would exceed the budget — halt before running.
      const blockedPlan: TaskPlan = {
        ...plan,
        steps,
        status: "executing",
        cursor: i,
        updated_at: at,
      };
      return {
        plan: blockedPlan,
        audits,
        cost,
        outcome: "budget_blocked",
      };
    }
    // R15.11: record the allowed execution call against the budget.
    cost = recordCall(cost, { caller: "task_agent", at });
    lastTouch = at;

    const stepState: StepState = "executing";
    step.state = stepState;
    const result = await execute(step);

    if (result.ok) {
      // R15.16: any generated report passes the Non-Diagnostic Guard before it
      // is retained on the executed step.
      if (typeof result.report === "string") {
        step.action = { ...step.action, payload: guard(result.report) };
      }
      // R15.12: one success Audit_Record per executed AUTO action.
      audits.push({
        audit_id: newAuditId(),
        user_id: plan.user_id,
        plan_id: plan.plan_id,
        step_id: step.step_id,
        action: { ...step.action },
        executed_at: at,
        authorization: "auto",
        outcome: "success",
        reversible: step.action.reversible,
        undone: false,
      });
      step.state = "executed";
      continue;
    }

    // R15.17: AUTO-step failure — write a failure Audit_Record and halt the rest.
    audits.push({
      audit_id: newAuditId(),
      user_id: plan.user_id,
      plan_id: plan.plan_id,
      step_id: step.step_id,
      action: { ...step.action },
      executed_at: at,
      authorization: "auto",
      outcome: "failure",
      failure_reason: result.error,
      reversible: step.action.reversible,
      undone: false,
    });
    step.state = "failed";

    const failedPlan: TaskPlan = {
      ...plan,
      steps,
      status: "failed",
      cursor: i,
      updated_at: at,
    };
    return {
      plan: failedPlan,
      audits,
      cost,
      outcome: "halted_failure",
    };
  }

  // R15.8: every remaining step was AUTO and all executed — the plan is complete.
  const completedPlan: TaskPlan = {
    ...plan,
    steps,
    status: "completed",
    cursor: steps.length,
    updated_at: lastTouch,
  };
  return {
    plan: completedPlan,
    audits,
    cost,
    outcome: "completed",
  };
}

// ---------------------------------------------------------------------------
// Approve / Reject / Cancel / Undo control surface (R15.13, R15.14, R15.18)
// ---------------------------------------------------------------------------

/**
 * How an {@link approve} call concluded. It mirrors {@link ExecutionOutcome}
 * (the approved action is executed and the loop resumes, so the same terminal
 * outcomes apply) and adds `not_approvable` for the case where the named step is
 * not the plan's pending APPROVAL_REQUIRED step — a no-op that changes nothing.
 */
export type ApproveOutcome = ExecutionOutcome | "not_approvable";

/**
 * The result of approving a pending APPROVAL_REQUIRED step (R15.6, R15.9,
 * R15.12). Shares the {@link ExecutePlanResult} shape: the updated plan, every
 * Audit_Record written (the `"approved"` execution audit first, then any audits
 * from resuming the loop), the Cost_Governor state after this run, the outcome,
 * and — when resumption pauses again — the next {@link ApprovalRequest}.
 */
export interface ApproveResult {
  /** The Task_Plan after approving the step and resuming the loop. */
  plan: TaskPlan;
  /** Audit_Records written: the approved execution first, then resumed-run audits. */
  audits: AuditRecord[];
  /** The Cost_Governor state after recording this run's execution calls (R15.11). */
  cost: CostGovernorState;
  /** How the approval (and any subsequent resumption) concluded. */
  outcome: ApproveOutcome;
  /** Present iff `outcome === "paused_for_approval"`: the next action to approve (R15.9). */
  approvalRequest?: ApprovalRequest;
}

/**
 * Approve the plan's pending APPROVAL_REQUIRED step, execute it under explicit
 * authorization, then resume the bounded loop from the next step (R15.6, R15.9,
 * R15.12).
 *
 * The step named by `stepId` must be the plan's current pending approval step —
 * the plan is `pending_approval`, the step is APPROVAL_REQUIRED and
 * `awaiting_approval`. Otherwise this is a no-op returning `not_approvable` with
 * the plan, cost, and audits unchanged.
 *
 * When approvable:
 *  - **Crisis (R15.10):** if a crisis is in effect the approved action is NOT
 *    executed; the plan is returned unchanged with outcome `suspended_crisis`.
 *  - **Budget (R15.11):** the execution call is requested from the Cost_Governor;
 *    if it would exceed the budget the action is not executed and the plan stays
 *    `pending_approval` with outcome `budget_blocked`.
 *  - **Failure (R15.17):** if the approved action fails, a failure Audit_Record
 *    (authorization `"approved"`) is written, the step is `failed`, the plan
 *    halts (`halted_failure`).
 *  - **Success:** any generated report passes the Non-Diagnostic Guard (R15.16),
 *    a success Audit_Record (authorization `"approved"`) is written, the step is
 *    `executed`, and {@link executePlan} resumes from the next step — so the
 *    outcome and any further approval pause flow through naturally.
 *
 * Pure given its injected dependencies: it mutates neither the input `plan` nor
 * the input cost state, and never throws for a recoverable executor failure.
 */
export async function approve(
  plan: TaskPlan,
  stepId: string,
  deps: ExecutePlanDeps,
): Promise<ApproveResult> {
  const { execute, isCrisis, newAuditId, now, lexicon } = deps;
  const guard = (text: string): string => enforce(text, lexicon ?? {}).text;

  const index = plan.steps.findIndex((s) => s.step_id === stepId);
  const target = index >= 0 ? plan.steps[index] : undefined;
  const approvable =
    target !== undefined &&
    plan.status === "pending_approval" &&
    target.tier === "APPROVAL_REQUIRED" &&
    target.state === "awaiting_approval";

  // Not the plan's pending approval step — change nothing (R15.6).
  if (!approvable) {
    return { plan, audits: [], cost: deps.cost, outcome: "not_approvable" };
  }

  // R15.10: a crisis suspends execution — the approved action is not executed.
  if (isCrisis) {
    return { plan, audits: [], cost: deps.cost, outcome: "suspended_crisis" };
  }

  const steps = plan.steps.map(cloneStep);
  const step = steps[index];
  const at = now();

  // R15.11: budget-check the approved execution call before running it.
  const decision = canCall(deps.cost, at, false);
  if (!decision.allowed) {
    const blockedPlan: TaskPlan = {
      ...plan,
      steps,
      status: "pending_approval",
      cursor: index,
      updated_at: at,
    };
    return { plan: blockedPlan, audits: [], cost: deps.cost, outcome: "budget_blocked" };
  }
  const cost = recordCall(deps.cost, { caller: "task_agent", at });

  step.state = "executing";
  const result = await execute(step);

  if (!result.ok) {
    // R15.17: approved action failed — write a failure Audit_Record and halt.
    const failureAudit: AuditRecord = {
      audit_id: newAuditId(),
      user_id: plan.user_id,
      plan_id: plan.plan_id,
      step_id: step.step_id,
      action: { ...step.action },
      executed_at: at,
      authorization: "approved",
      outcome: "failure",
      failure_reason: result.error,
      reversible: step.action.reversible,
      undone: false,
    };
    step.state = "failed";
    const failedPlan: TaskPlan = {
      ...plan,
      steps,
      status: "failed",
      cursor: index,
      updated_at: at,
    };
    return { plan: failedPlan, audits: [failureAudit], cost, outcome: "halted_failure" };
  }

  // R15.16: a generated report passes the Non-Diagnostic Guard before retention.
  if (typeof result.report === "string") {
    step.action = { ...step.action, payload: guard(result.report) };
  }
  // R15.12: one success Audit_Record for the approved (explicitly authorized) action.
  const approvalAudit: AuditRecord = {
    audit_id: newAuditId(),
    user_id: plan.user_id,
    plan_id: plan.plan_id,
    step_id: step.step_id,
    action: { ...step.action },
    executed_at: at,
    authorization: "approved",
    outcome: "success",
    reversible: step.action.reversible,
    undone: false,
  };
  step.state = "executed";

  // Resume the bounded loop from the step after the approved one (R15.8). The
  // Cost_Governor state already reflects the approval call.
  const resumedPlan: TaskPlan = {
    ...plan,
    steps,
    status: "executing",
    cursor: index + 1,
    updated_at: at,
  };
  const resumed = await executePlan(resumedPlan, { ...deps, cost });

  return {
    plan: resumed.plan,
    audits: [approvalAudit, ...resumed.audits],
    cost: resumed.cost,
    outcome: resumed.outcome,
    approvalRequest: resumed.approvalRequest,
  };
}

/**
 * Reject the plan's drafted APPROVAL_REQUIRED step and halt the remainder
 * (R15.18).
 *
 * The named step's drafted action is discarded — its drafted `payload` content
 * is cleared and the step is marked `rejected` — and the action is therefore
 * never executed. The plan is moved to the `halted` status with its cursor on
 * the rejected step: the remaining steps are left untouched (still `planned`)
 * and stay unexecuted until a new instruction resumes the plan. The input plan
 * is never mutated.
 *
 * A no-op (returns the plan unchanged) when `stepId` names no step, or when the
 * named step is not an APPROVAL_REQUIRED step awaiting/holding a draft — there
 * is nothing to reject.
 */
export function reject(plan: TaskPlan, stepId: string): TaskPlan {
  const index = plan.steps.findIndex((s) => s.step_id === stepId);
  if (index < 0) {
    return plan;
  }
  const target = plan.steps[index];
  const rejectable =
    target.tier === "APPROVAL_REQUIRED" &&
    (target.state === "awaiting_approval" ||
      target.state === "drafted" ||
      target.state === "planned");
  if (!rejectable) {
    return plan;
  }

  const steps = plan.steps.map(cloneStep);
  const step = steps[index];
  // Discard the drafted action content and mark the step rejected (R15.18).
  step.action = { ...step.action, payload: undefined };
  step.state = "rejected";

  // Halt the remainder: no further steps execute until a new instruction.
  return {
    ...plan,
    steps,
    status: "halted",
    cursor: index,
  };
}

/**
 * Cancel a pending Task_Plan (R15.13).
 *
 * Moves an active plan (`planning`, `executing`, `pending_approval`, or
 * `halted`) to the `cancelled` status so the execution loop will not advance it
 * further. Steps are left as-is — in particular already-`executed` steps and
 * their persisted Audit_Records are untouched, preserving the audit trail. A
 * no-op for a plan already in a terminal status (`completed`, `cancelled`, or
 * `failed`). The input plan is never mutated.
 */
export function cancel(plan: TaskPlan): TaskPlan {
  const terminal =
    plan.status === "completed" ||
    plan.status === "cancelled" ||
    plan.status === "failed";
  if (terminal) {
    return plan;
  }
  return { ...plan, status: "cancelled" };
}

/** Optional collaborators for {@link undo}. */
export interface UndoDeps {
  /**
   * Performs the real reversal side effect for a reversible AUTO action. When
   * provided, the Audit_Record's `undone` flag is only set if the reversal
   * succeeds; when omitted, the undo is treated as applied (the flag is set).
   * Behind this seam sits the actual reversal; tests substitute a stub.
   */
  reverse?: (audit: AuditRecord) => Promise<StepExecutionOutcome>;
}

/**
 * The result of an {@link undo} attempt. On success it carries the Audit_Record
 * with its `undone` flag set; on refusal it carries the original (unchanged)
 * Audit_Record and a typed reason. The plan is returned for caller convenience.
 */
export type UndoResult =
  | { readonly ok: true; readonly audit: AuditRecord; readonly plan: TaskPlan }
  | {
      readonly ok: false;
      readonly reason: "not_undoable" | "already_undone" | "reversal_failed";
      readonly audit: AuditRecord;
      readonly plan: TaskPlan;
    };

/**
 * Undo a previously executed action (R15.14).
 *
 * Undo applies ONLY to a reversible, successfully executed AUTO action — the
 * Audit_Record's `authorization` is `"auto"`, its `outcome` is `"success"`, and
 * its action descriptor is reversible (see {@link isUndoable}). For such a
 * record the reversal side effect is applied (via the optional injected
 * `reverse`) and the Audit_Record's `undone` flag is set to `true`, returned in
 * a fresh record without mutating the input.
 *
 * For a non-reversible action, a non-AUTO (approved) action, or a failed
 * execution, this is a refusal (`not_undoable`) that leaves `undone` unchanged
 * (R15.14). An already-undone record is refused with `already_undone`. When a
 * provided `reverse` reports failure, the record is left unchanged with
 * `reversal_failed`. Never throws for these recoverable cases.
 */
export async function undo(
  plan: TaskPlan,
  audit: AuditRecord,
  deps: UndoDeps = {},
): Promise<UndoResult> {
  // R15.14: only a reversible, successfully executed AUTO action is undoable.
  const eligible =
    audit.authorization === "auto" &&
    audit.outcome === "success" &&
    isUndoable(audit);
  if (!eligible) {
    return { ok: false, reason: "not_undoable", audit, plan };
  }
  if (audit.undone) {
    return { ok: false, reason: "already_undone", audit, plan };
  }

  if (deps.reverse) {
    const outcome = await deps.reverse(audit);
    if (!outcome.ok) {
      return { ok: false, reason: "reversal_failed", audit, plan };
    }
  }

  const undoneAudit: AuditRecord = { ...audit, undone: true };
  return { ok: true, audit: undoneAudit, plan };
}
