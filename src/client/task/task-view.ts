/**
 * Task Review & Approval view-model — the framework-light client surface for
 * Mirror's autonomous-task review screen (R15.13, R15.14).
 *
 * When the User opens the task review view, Mirror shows the User's Task_Steps
 * grouped into planned / pending / executed (R15.13) and, per executed AUTO
 * action, offers an undo control exactly when that action is reversible
 * (R15.14). This module realizes that view without any UI framework and without
 * relying on the ambient DOM globals:
 *
 *  - {@link buildTaskModel} is a PURE projection of a {@link TaskPlan} (and any
 *    known {@link AuditRecord}s) into a {@link TaskReviewModel}. It groups the
 *    plan's steps with the canonical {@link groupSteps} partition (R15.13) and
 *    decides, for each executed step, whether an undo control is offered using
 *    {@link isUndoable} (R15.14). It performs no I/O and never mutates inputs.
 *
 *  - {@link createTaskReviewController} wires the four user controls — approve,
 *    reject, cancel, undo — to INJECTED Task_Agent control functions. The view
 *    never constructs executors or budgets itself; it simply delegates to the
 *    functions handed to it (which the caller binds to the real Task_Agent),
 *    folds the returned plan/audits back into its state, and re-derives the
 *    model for re-render. Handlers never throw: a failure from a delegate is
 *    surfaced as a `status: "error"` result, never an exception.
 *
 *  - {@link renderTaskReview} is a thin projector that writes the three step
 *    groups into a minimal structural container, marking which executed actions
 *    expose an undo control. It uses a structural element type so it type-checks
 *    regardless of whether the DOM lib is configured.
 *
 * The grouping and undo-offer computations live entirely in the pure functions
 * (delegating to the already-tested {@link groupSteps} / {@link isUndoable}), so
 * they are straightforward to exercise without a DOM or a live agent.
 */

import type {
  AuditRecord,
  PlanStatus,
  RiskTier,
  StepState,
  TaskPlan,
  TaskStep,
} from "@/types/index";
import type {
  ApprovalRequest,
  ApproveOutcome,
  ApproveResult,
  UndoResult,
} from "@/task/task-agent";
import { groupSteps, isUndoable } from "@/task/task-review-view";

// ---------------------------------------------------------------------------
// View-model shape (pure projection)
// ---------------------------------------------------------------------------

/**
 * The display projection of a single Task_Step in any group. Carries only the
 * fields the view needs, derived verbatim from the source {@link TaskStep}; the
 * underlying action's `type` is surfaced as {@link StepView.actionType} so the
 * renderer need not reach into the descriptor.
 */
export interface StepView {
  /** The step's stable primary key. */
  readonly step_id: string;
  /** Position within the ordered Task_Plan (R15.1). */
  readonly order: number;
  /** Human-readable description of the unit of work. */
  readonly description: string;
  /** The risk tier the Action_Registry assigned (R15.2). */
  readonly tier: RiskTier;
  /** The step's lifecycle state (R15.8). */
  readonly state: StepState;
  /** The kind of action the step performs (e.g. `"schedule_reminder"`). */
  readonly actionType: string;
}

/**
 * The display projection of an EXECUTED step. Extends {@link StepView} with the
 * undo decision (R15.14): {@link ExecutedStepView.undoable} is `true` exactly
 * when an undo control may be offered for this executed AUTO action, and
 * {@link ExecutedStepView.audit} is the Audit_Record backing that decision when
 * one is known.
 */
export interface ExecutedStepView extends StepView {
  /** Whether an undo control is offered for this executed action (R15.14). */
  readonly undoable: boolean;
  /** The Audit_Record for this executed step, when one is known. */
  readonly audit?: AuditRecord;
}

/**
 * The complete view-model backing the Task Review & Approval screen (R15.13,
 * R15.14): the plan's identity and status plus its steps partitioned into the
 * three display groups. Every step of the source plan appears in EXACTLY ONE of
 * the three group arrays (the partition guarantee inherited from
 * {@link groupSteps}). The `executed` group carries the per-step undo decision.
 */
export interface TaskReviewModel {
  /** The reviewed Task_Plan's primary key. */
  readonly planId: string;
  /** The plan's current lifecycle status (R15.12). */
  readonly status: PlanStatus;
  /** Upcoming / in-flight steps (`planned`, `executing`). */
  readonly planned: readonly StepView[];
  /** Steps blocking on the User for approval (`awaiting_approval`, `drafted`). */
  readonly pending: readonly StepView[];
  /** Concluded steps (`executed`, `failed`, `rejected`, `skipped`), with undo decisions. */
  readonly executed: readonly ExecutedStepView[];
  /** Whether the plan may still be cancelled (not in a terminal status). */
  readonly cancellable: boolean;
}

/** Project a single {@link TaskStep} into its base {@link StepView}. Pure. */
function toStepView(step: TaskStep): StepView {
  return {
    step_id: step.step_id,
    order: step.order,
    description: step.description,
    tier: step.tier,
    state: step.state,
    actionType: step.action.type,
  };
}

/**
 * Find the Audit_Record that backs a step's executed outcome, if any. Prefers a
 * successful AUTO execution audit (the only kind that can be undone, R15.14);
 * falls back to the most recent audit for the step otherwise. Pure.
 */
function auditForStep(
  stepId: string,
  audits: readonly AuditRecord[],
): AuditRecord | undefined {
  let fallback: AuditRecord | undefined;
  for (const audit of audits) {
    if (audit.step_id !== stepId) {
      continue;
    }
    if (audit.authorization === "auto" && audit.outcome === "success") {
      // Prefer the latest successful AUTO audit (the undoable candidate).
      if (fallback === undefined || audit.executed_at >= (fallback.executed_at ?? 0)) {
        fallback = audit;
      }
    } else if (fallback === undefined) {
      fallback = audit;
    }
  }
  return fallback;
}

/**
 * Decide whether an undo control is offered for an executed step (R15.14).
 *
 * Undo is offered exactly for a reversible, successfully executed AUTO action.
 * When the backing Audit_Record is known, the decision mirrors the Task_Agent's
 * own undo eligibility — authorization `"auto"`, outcome `"success"`, not
 * already `undone`, and reversible per {@link isUndoable}. Without an audit, the
 * decision falls back to the step itself: an `executed` AUTO step whose action
 * descriptor is reversible. Pure and deterministic.
 */
function isUndoOffered(step: TaskStep, audit: AuditRecord | undefined): boolean {
  if (audit !== undefined) {
    return (
      audit.authorization === "auto" &&
      audit.outcome === "success" &&
      !audit.undone &&
      isUndoable(audit)
    );
  }
  return (
    step.tier === "AUTO" && step.state === "executed" && isUndoable(step.action)
  );
}

/**
 * Project a {@link TaskPlan} (and any known Audit_Records) into the pure
 * {@link TaskReviewModel} the view renders (R15.13, R15.14).
 *
 * Steps are partitioned into planned / pending / executed via the canonical
 * {@link groupSteps} — so every step appears in exactly one group and none is
 * dropped or duplicated (R15.13). For each executed step the undo control is
 * offered exactly when the action is a reversible, successfully executed AUTO
 * action (R15.14), decided by {@link isUndoOffered} against the matching
 * Audit_Record when supplied. Pure: neither the plan nor the audits are mutated.
 *
 * @param plan The Task_Plan under review.
 * @param audits Known Audit_Records for the plan's executed steps (optional).
 * @returns The view-model for {@link renderTaskReview} (or any UI layer).
 */
export function buildTaskModel(
  plan: TaskPlan,
  audits: readonly AuditRecord[] = [],
): TaskReviewModel {
  const groups = groupSteps(plan);

  const planned = groups.planned.map(toStepView);
  const pending = groups.pending.map(toStepView);
  const executed: ExecutedStepView[] = groups.executed.map((step) => {
    const audit = auditForStep(step.step_id, audits);
    return {
      ...toStepView(step),
      audit,
      undoable: isUndoOffered(step, audit),
    };
  });

  const terminal =
    plan.status === "completed" ||
    plan.status === "cancelled" ||
    plan.status === "failed";

  return {
    planId: plan.plan_id,
    status: plan.status,
    planned,
    pending,
    executed,
    cancellable: !terminal,
  };
}

// ---------------------------------------------------------------------------
// Control surface (delegates to injected Task_Agent functions)
// ---------------------------------------------------------------------------

/**
 * The Task_Agent control functions the view delegates to (R15.13, R15.14,
 * R15.18). The caller binds these to the real Task_Agent — closing over the
 * current plan, executor, Cost_Governor state, crisis flag, and reversal seam —
 * so the view itself never constructs executors or budgets:
 *
 *  - {@link TaskReviewControls.approve} approves the plan's pending
 *    APPROVAL_REQUIRED step and resumes the loop (R15.6, R15.9);
 *  - {@link TaskReviewControls.reject} discards the drafted action and halts the
 *    remainder (R15.18);
 *  - {@link TaskReviewControls.cancel} cancels the plan (R15.13);
 *  - {@link TaskReviewControls.undo} undoes a reversible executed AUTO action
 *    (R15.14).
 *
 * `reject` and `cancel` may be synchronous or asynchronous; the controller
 * awaits either form.
 */
export interface TaskReviewControls {
  /** Approve the pending step named by `stepId` and resume the loop (R15.6, R15.9). */
  approve(stepId: string): Promise<ApproveResult> | ApproveResult;
  /** Reject the drafted step named by `stepId`, halting the remainder (R15.18). */
  reject(stepId: string): Promise<TaskPlan> | TaskPlan;
  /** Cancel the plan so the loop will not advance it further (R15.13). */
  cancel(): Promise<TaskPlan> | TaskPlan;
  /** Undo a previously executed, reversible AUTO action (R15.14). */
  undo(audit: AuditRecord): Promise<UndoResult> | UndoResult;
}

/** How a control handler concluded. `"error"` means the delegate threw. */
export type ControlStatus = "ok" | "error";

/**
 * The result of a single control handler. It always carries the plan and the
 * freshly re-derived {@link TaskReviewModel} so the caller can re-render
 * immediately, regardless of outcome. Failures are surfaced via
 * {@link ControlResult.status} = `"error"` and {@link ControlResult.error};
 * the handler never throws.
 */
export interface ControlResult {
  /** `"ok"` when the delegate completed; `"error"` when it threw. */
  readonly status: ControlStatus;
  /** The plan after this control (unchanged from current state on error). */
  readonly plan: TaskPlan;
  /** The re-derived view-model for re-render. */
  readonly model: TaskReviewModel;
  /** Human-readable failure message, present iff `status === "error"`. */
  readonly error?: string;
  /** Present for {@link TaskReviewController.approve}: how the approval concluded. */
  readonly outcome?: ApproveOutcome;
  /** Present when an approval paused again on the next step (R15.9). */
  readonly approvalRequest?: ApprovalRequest;
  /** Present for {@link TaskReviewController.undo}: the typed undo result (R15.14). */
  readonly undo?: UndoResult;
}

/**
 * A stateful view controller that holds the current plan and known audits,
 * delegates each user action to the injected Task_Agent control functions, and
 * re-derives the view-model after every action for re-render.
 */
export interface TaskReviewController {
  /** The current Task_Plan being reviewed. */
  getPlan(): TaskPlan;
  /** The Audit_Records known to the controller so far. */
  getAudits(): readonly AuditRecord[];
  /** The current view-model derived from the plan and audits. */
  getModel(): TaskReviewModel;
  /** Approve the pending step and fold the resumed plan/audits back in (R15.6, R15.9). */
  approve(stepId: string): Promise<ControlResult>;
  /** Reject the drafted step and adopt the halted plan (R15.18). */
  reject(stepId: string): Promise<ControlResult>;
  /** Cancel the plan and adopt the cancelled plan (R15.13). */
  cancel(): Promise<ControlResult>;
  /** Undo a reversible executed AUTO action, updating its audit (R15.14). */
  undo(audit: AuditRecord): Promise<ControlResult>;
}

/** Extract a human-readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : "Unknown error";
}

/**
 * Create a {@link TaskReviewController} bound to its injected Task_Agent control
 * functions (R15.13, R15.14, R15.18).
 *
 * The controller owns the current plan and the accumulating set of known
 * Audit_Records. Each handler delegates to the matching injected function, folds
 * the returned plan and any new audits into its state, and returns a
 * {@link ControlResult} carrying the re-derived model so the caller can
 * re-render. No handler throws: any error from a delegate is caught and reported
 * as `status: "error"` while the controller's state is left unchanged.
 *
 * @param initialPlan The Task_Plan to review.
 * @param controls The injected Task_Agent control functions.
 * @param initialAudits Any Audit_Records already known for the plan (optional).
 */
export function createTaskReviewController(
  initialPlan: TaskPlan,
  controls: TaskReviewControls,
  initialAudits: readonly AuditRecord[] = [],
): TaskReviewController {
  let plan: TaskPlan = initialPlan;
  let audits: AuditRecord[] = [...initialAudits];

  const model = (): TaskReviewModel => buildTaskModel(plan, audits);

  /** Merge newly produced audits, de-duplicating by `audit_id` (last wins). */
  const mergeAudits = (incoming: readonly AuditRecord[]): void => {
    for (const audit of incoming) {
      const index = audits.findIndex((a) => a.audit_id === audit.audit_id);
      if (index >= 0) {
        audits[index] = audit;
      } else {
        audits.push(audit);
      }
    }
  };

  const ok = (extra: Omit<ControlResult, "status" | "plan" | "model">): ControlResult => ({
    status: "ok",
    plan,
    model: model(),
    ...extra,
  });

  const fail = (error: unknown): ControlResult => ({
    status: "error",
    plan,
    model: model(),
    error: errorMessage(error),
  });

  return {
    getPlan: () => plan,
    getAudits: () => audits,
    getModel: model,

    async approve(stepId: string): Promise<ControlResult> {
      try {
        const result = await controls.approve(stepId);
        plan = result.plan;
        mergeAudits(result.audits);
        return ok({ outcome: result.outcome, approvalRequest: result.approvalRequest });
      } catch (error) {
        return fail(error);
      }
    },

    async reject(stepId: string): Promise<ControlResult> {
      try {
        plan = await controls.reject(stepId);
        return ok({});
      } catch (error) {
        return fail(error);
      }
    },

    async cancel(): Promise<ControlResult> {
      try {
        plan = await controls.cancel();
        return ok({});
      } catch (error) {
        return fail(error);
      }
    },

    async undo(audit: AuditRecord): Promise<ControlResult> {
      try {
        const result = await controls.undo(audit);
        plan = result.plan;
        if (result.ok) {
          mergeAudits([result.audit]);
        }
        return ok({ undo: result });
      } catch (error) {
        return fail(error);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Rendering (minimal structural element types — no DOM-global reliance)
// ---------------------------------------------------------------------------

/**
 * The minimal structural surface {@link renderTaskReview} needs from its target
 * container. Declared locally (rather than relying on `HTMLElement`) so this
 * module type-checks regardless of whether the DOM lib is configured. Any object
 * exposing a writable `innerHTML` string — including a real DOM element —
 * satisfies this contract.
 */
export interface TaskReviewContainer {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
}

/** Escape a string for safe interpolation into HTML attribute/text contexts. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Render one step's list item; executed items may carry an undo control. */
function renderStepItem(step: StepView | ExecutedStepView): string {
  const undoable = "undoable" in step && step.undoable;
  const undoControl = undoable
    ? `<button class="mirror-task__undo" type="button" data-undo-step-id="${escapeHtml(
        step.step_id,
      )}">Undo</button>`
    : "";
  return [
    `<li class="mirror-task__step" data-step-id="${escapeHtml(step.step_id)}"`,
    ` data-state="${escapeHtml(step.state)}" data-tier="${escapeHtml(step.tier)}"`,
    undoable ? ' data-undoable="true"' : "",
    ">",
    `<span class="mirror-task__step-desc">${escapeHtml(step.description)}</span>`,
    `<span class="mirror-task__step-action">${escapeHtml(step.actionType)}</span>`,
    undoControl,
    "</li>",
  ].join("");
}

/** Render a single named group as a titled list (empty groups still render). */
function renderGroup(
  key: string,
  title: string,
  steps: readonly (StepView | ExecutedStepView)[],
): string {
  const items = steps.map(renderStepItem).join("");
  return [
    `<section class="mirror-task__group" data-group="${escapeHtml(key)}">`,
    `<h3 class="mirror-task__group-title">${escapeHtml(title)} (${steps.length})</h3>`,
    `<ul class="mirror-task__steps">${items}</ul>`,
    "</section>",
  ].join("");
}

/**
 * Render the Task Review & Approval view into a minimal structural container
 * (R15.13, R15.14).
 *
 * Lists the three step groups — planned, pending, executed — in order, and marks
 * each executed step that offers an undo control (`data-undoable="true"` with an
 * accompanying Undo button keyed by `data-undo-step-id`). The function builds
 * the markup as a string and assigns it to the container's `innerHTML`; it
 * touches no DOM globals, so it runs anywhere a {@link TaskReviewContainer} is
 * supplied (a real element, or a test stub). Returns the same container for
 * chaining; the input model is never mutated.
 *
 * @param container A structural element to render into.
 * @param model The view-model produced by {@link buildTaskModel}.
 * @returns The same `container`.
 */
export function renderTaskReview(
  container: TaskReviewContainer,
  model: TaskReviewModel,
): TaskReviewContainer {
  const cancelControl = model.cancellable
    ? `<button class="mirror-task__cancel" type="button" data-cancel-plan-id="${escapeHtml(
        model.planId,
      )}">Cancel plan</button>`
    : "";

  container.innerHTML = [
    `<div class="mirror-task" data-plan-id="${escapeHtml(model.planId)}" data-status="${escapeHtml(
      model.status,
    )}">`,
    '<header class="mirror-task__header">',
    `<h2 class="mirror-task__title">Task review</h2>`,
    cancelControl,
    "</header>",
    renderGroup("planned", "Planned", model.planned),
    renderGroup("pending", "Pending approval", model.pending),
    renderGroup("executed", "Executed", model.executed),
    "</div>",
  ].join("");

  return container;
}
