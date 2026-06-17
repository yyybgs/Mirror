/**
 * Example tests for the Task Review & Approval UI controls (R15.13, R15.14).
 *
 * These are concrete, example-driven (not property) tests that exercise the
 * client surface in `task-view.ts`:
 *  - {@link buildTaskModel} — the pure planned / pending / executed partition
 *    (R15.13) and the per-executed-step undo decision (R15.14);
 *  - {@link renderTaskReview} — projection of the three groups and the undo
 *    control into a minimal structural container (no DOM globals);
 *  - {@link createTaskReviewController} — the approve / reject / cancel / undo
 *    handlers delegating to injected Task_Agent controls and folding results
 *    back into the model, never throwing (R15.13, R15.14, R15.18).
 *
 * Validates: Requirements 15.13, 15.14
 *  - R15.13: the task review view groups Task_Steps into pending / planned /
 *    executed; every step appears in exactly one group.
 *  - R15.14: a reversible, successfully executed AUTO action offers an undo
 *    control; non-reversible / non-AUTO / already-undone actions do not.
 */

import { describe, it, expect, vi } from "vitest";
import {
  buildTaskModel,
  renderTaskReview,
  createTaskReviewController,
  type TaskReviewControls,
  type TaskReviewContainer,
} from "@/client/task/task-view";
import type {
  ActionDescriptor,
  AuditRecord,
  PlanStatus,
  RiskTier,
  StepState,
  TaskPlan,
  TaskStep,
} from "@/types/index";
import type {
  ApproveResult,
  UndoResult,
} from "@/task/task-agent";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Build an ActionDescriptor with sensible defaults; override per test. */
function action(overrides: Partial<ActionDescriptor> = {}): ActionDescriptor {
  return {
    type: "schedule_reminder",
    outbound: false,
    external_facing: false,
    reversible: false,
    cost_incurring: false,
    emotional_decision: false,
    ...overrides,
  };
}

/** Build a TaskStep with the given id/order/state/tier and action overrides. */
function step(
  id: string,
  order: number,
  state: StepState,
  tier: RiskTier,
  actionOverrides: Partial<ActionDescriptor> = {},
): TaskStep {
  return {
    step_id: id,
    order,
    description: `Step ${id}`,
    action: action(actionOverrides),
    tier,
    state,
  };
}

/** Build a TaskPlan wrapping the given steps. */
function plan(steps: TaskStep[], status: PlanStatus = "executing"): TaskPlan {
  return {
    plan_id: "plan-1",
    user_id: "user-1",
    goal_id: "goal-1",
    steps,
    status,
    cursor: 0,
    created_at: 1_000,
    updated_at: 1_000,
  };
}

/** Build an AuditRecord for a step; override authorization/outcome/etc. */
function audit(
  id: string,
  stepId: string,
  overrides: Partial<AuditRecord> = {},
): AuditRecord {
  return {
    audit_id: id,
    user_id: "user-1",
    plan_id: "plan-1",
    step_id: stepId,
    action: action({ reversible: true }),
    executed_at: 2_000,
    authorization: "auto",
    outcome: "success",
    reversible: true,
    undone: false,
    ...overrides,
  };
}

/** A minimal structural container (no DOM globals). */
function container(): TaskReviewContainer {
  return { innerHTML: "" };
}

// ---------------------------------------------------------------------------
// R15.13 — grouping into planned / pending / executed
// ---------------------------------------------------------------------------

describe("buildTaskModel grouping (R15.13)", () => {
  it("partitions steps into planned / pending / executed with each step in exactly one group", () => {
    const steps: TaskStep[] = [
      step("s-planned", 0, "planned", "AUTO"),
      step("s-executing", 1, "executing", "AUTO"),
      step("s-await", 2, "awaiting_approval", "APPROVAL_REQUIRED"),
      step("s-drafted", 3, "drafted", "APPROVAL_REQUIRED"),
      step("s-executed", 4, "executed", "AUTO"),
      step("s-failed", 5, "failed", "AUTO"),
      step("s-rejected", 6, "rejected", "APPROVAL_REQUIRED"),
      step("s-skipped", 7, "skipped", "AUTO"),
    ];
    const model = buildTaskModel(plan(steps));

    expect(model.planned.map((s) => s.step_id)).toEqual([
      "s-planned",
      "s-executing",
    ]);
    expect(model.pending.map((s) => s.step_id)).toEqual([
      "s-await",
      "s-drafted",
    ]);
    expect(model.executed.map((s) => s.step_id)).toEqual([
      "s-executed",
      "s-failed",
      "s-rejected",
      "s-skipped",
    ]);

    // Every source step appears in exactly one group (partition guarantee).
    const all = [
      ...model.planned,
      ...model.pending,
      ...model.executed,
    ].map((s) => s.step_id);
    expect(all.slice().sort()).toEqual(steps.map((s) => s.step_id).sort());
    expect(new Set(all).size).toBe(steps.length);
  });

  it("renders all three groups with the right steps and counts", () => {
    const steps: TaskStep[] = [
      step("s-planned", 0, "planned", "AUTO"),
      step("s-await", 1, "awaiting_approval", "APPROVAL_REQUIRED"),
      step("s-executed", 2, "executed", "AUTO"),
    ];
    const el = container();
    renderTaskReview(el, buildTaskModel(plan(steps)));

    // All three group sections present, in order.
    expect(el.innerHTML).toContain('data-group="planned"');
    expect(el.innerHTML).toContain('data-group="pending"');
    expect(el.innerHTML).toContain('data-group="executed"');

    // Group titles carry the per-group counts.
    expect(el.innerHTML).toContain("Planned (1)");
    expect(el.innerHTML).toContain("Pending approval (1)");
    expect(el.innerHTML).toContain("Executed (1)");

    // Each step is rendered under its group.
    expect(el.innerHTML).toContain('data-step-id="s-planned"');
    expect(el.innerHTML).toContain('data-step-id="s-await"');
    expect(el.innerHTML).toContain('data-step-id="s-executed"');
  });
});

// ---------------------------------------------------------------------------
// R15.14 — undo control offered only for reversible executed AUTO actions
// ---------------------------------------------------------------------------

describe("undo control (R15.14)", () => {
  it("marks a reversible executed AUTO step with a successful, not-undone audit as undoable and renders an Undo button", () => {
    const steps = [step("s1", 0, "executed", "AUTO", { reversible: true })];
    const audits = [
      audit("a1", "s1", {
        authorization: "auto",
        outcome: "success",
        reversible: true,
        undone: false,
      }),
    ];
    const model = buildTaskModel(plan(steps), audits);

    expect(model.executed).toHaveLength(1);
    expect(model.executed[0].undoable).toBe(true);
    expect(model.executed[0].audit?.audit_id).toBe("a1");

    const el = container();
    renderTaskReview(el, model);
    expect(el.innerHTML).toContain('data-undoable="true"');
    expect(el.innerHTML).toContain('data-undo-step-id="s1"');
  });

  it("does NOT offer undo for a non-reversible executed AUTO action", () => {
    const steps = [step("s1", 0, "executed", "AUTO", { reversible: false })];
    const audits = [
      audit("a1", "s1", {
        reversible: false,
        action: action({ reversible: false }),
      }),
    ];
    const model = buildTaskModel(plan(steps), audits);

    expect(model.executed[0].undoable).toBe(false);

    const el = container();
    renderTaskReview(el, model);
    expect(el.innerHTML).not.toContain('data-undoable="true"');
    expect(el.innerHTML).not.toContain("data-undo-step-id");
  });

  it("does NOT offer undo for a non-AUTO (approved) executed action", () => {
    const steps = [
      step("s1", 0, "executed", "APPROVAL_REQUIRED", { reversible: true }),
    ];
    const audits = [
      audit("a1", "s1", {
        authorization: "approved",
        outcome: "success",
        reversible: true,
      }),
    ];
    const model = buildTaskModel(plan(steps), audits);

    expect(model.executed[0].undoable).toBe(false);
    const el = container();
    renderTaskReview(el, model);
    expect(el.innerHTML).not.toContain('data-undoable="true"');
  });

  it("does NOT offer undo for an already-undone executed AUTO action", () => {
    const steps = [step("s1", 0, "executed", "AUTO", { reversible: true })];
    const audits = [
      audit("a1", "s1", {
        authorization: "auto",
        outcome: "success",
        reversible: true,
        undone: true,
      }),
    ];
    const model = buildTaskModel(plan(steps), audits);

    expect(model.executed[0].undoable).toBe(false);
    const el = container();
    renderTaskReview(el, model);
    expect(el.innerHTML).not.toContain('data-undoable="true"');
  });
});

// ---------------------------------------------------------------------------
// Controller — delegates to injected controls and folds results back
// ---------------------------------------------------------------------------

describe("createTaskReviewController control folding (R15.13, R15.14, R15.18)", () => {
  it("approve delegates, adopts the resumed plan, merges audits, and re-derives the model", async () => {
    // Plan paused awaiting approval on an APPROVAL_REQUIRED step.
    const initial = plan(
      [step("s1", 0, "awaiting_approval", "APPROVAL_REQUIRED")],
      "pending_approval",
    );

    // After approval: the step executed, plan completed, a new audit produced.
    const resumedPlan = plan(
      [step("s1", 0, "executed", "APPROVAL_REQUIRED")],
      "completed",
    );
    const newAudit = audit("a-approved", "s1", { authorization: "approved" });
    const approveResult: ApproveResult = {
      plan: resumedPlan,
      audits: [newAudit],
      cost: { window: [] } as unknown as ApproveResult["cost"],
      outcome: "completed",
    };

    const controls: TaskReviewControls = {
      approve: vi.fn(async () => approveResult),
      reject: vi.fn(async () => initial),
      cancel: vi.fn(async () => initial),
      undo: vi.fn(async () => ({ ok: false }) as unknown as UndoResult),
    };

    const controller = createTaskReviewController(initial, controls);
    const result = await controller.approve("s1");

    expect(controls.approve).toHaveBeenCalledWith("s1");
    expect(result.status).toBe("ok");
    expect(result.outcome).toBe("completed");
    expect(result.plan).toBe(resumedPlan);
    expect(controller.getPlan()).toBe(resumedPlan);
    // Merged audit is now known to the controller and reflected in the model.
    expect(controller.getAudits().map((a) => a.audit_id)).toContain("a-approved");
    expect(result.model.status).toBe("completed");
    expect(result.model.executed.map((s) => s.step_id)).toEqual(["s1"]);
  });

  it("reject delegates and adopts the halted plan (R15.18)", async () => {
    const initial = plan(
      [step("s1", 0, "awaiting_approval", "APPROVAL_REQUIRED")],
      "pending_approval",
    );
    const haltedPlan = plan(
      [step("s1", 0, "rejected", "APPROVAL_REQUIRED")],
      "halted",
    );
    const controls: TaskReviewControls = {
      approve: vi.fn(),
      reject: vi.fn(async () => haltedPlan),
      cancel: vi.fn(),
      undo: vi.fn(),
    };

    const controller = createTaskReviewController(initial, controls);
    const result = await controller.reject("s1");

    expect(controls.reject).toHaveBeenCalledWith("s1");
    expect(result.status).toBe("ok");
    expect(result.plan).toBe(haltedPlan);
    expect(controller.getPlan().status).toBe("halted");
    expect(result.model.status).toBe("halted");
  });

  it("cancel delegates and adopts the cancelled plan (R15.13)", async () => {
    const initial = plan([step("s1", 0, "planned", "AUTO")], "executing");
    const cancelledPlan = plan([step("s1", 0, "planned", "AUTO")], "cancelled");
    const controls: TaskReviewControls = {
      approve: vi.fn(),
      reject: vi.fn(),
      cancel: vi.fn(async () => cancelledPlan),
      undo: vi.fn(),
    };

    const controller = createTaskReviewController(initial, controls);
    const result = await controller.cancel();

    expect(controls.cancel).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("ok");
    expect(result.plan).toBe(cancelledPlan);
    expect(controller.getModel().status).toBe("cancelled");
    // A cancelled (terminal) plan is no longer cancellable.
    expect(result.model.cancellable).toBe(false);
  });

  it("undo delegates and updates the audit's undone flag in the model (R15.14)", async () => {
    const initial = plan(
      [step("s1", 0, "executed", "AUTO", { reversible: true })],
      "executing",
    );
    const startAudit = audit("a1", "s1", {
      authorization: "auto",
      outcome: "success",
      reversible: true,
      undone: false,
    });
    const undoneAudit: AuditRecord = { ...startAudit, undone: true };
    const undoResult: UndoResult = {
      ok: true,
      audit: undoneAudit,
      plan: initial,
    };
    const controls: TaskReviewControls = {
      approve: vi.fn(),
      reject: vi.fn(),
      cancel: vi.fn(),
      undo: vi.fn(async () => undoResult),
    };

    const controller = createTaskReviewController(initial, controls, [startAudit]);
    // Before undo, the executed step offers an undo control.
    expect(controller.getModel().executed[0].undoable).toBe(true);

    const result = await controller.undo(startAudit);

    expect(controls.undo).toHaveBeenCalledWith(startAudit);
    expect(result.status).toBe("ok");
    expect(result.undo).toBe(undoResult);
    // The merged audit now reads undone, so undo is no longer offered.
    expect(controller.getAudits().find((a) => a.audit_id === "a1")?.undone).toBe(
      true,
    );
    expect(result.model.executed[0].undoable).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Controller — never throws; surfaces delegate failures as status "error"
// ---------------------------------------------------------------------------

describe("createTaskReviewController never throws", () => {
  it("returns status 'error' with unchanged plan/model when a control throws", async () => {
    const initial = plan(
      [step("s1", 0, "awaiting_approval", "APPROVAL_REQUIRED")],
      "pending_approval",
    );
    const boom = new Error("delegate exploded");
    const controls: TaskReviewControls = {
      approve: vi.fn(async () => {
        throw boom;
      }),
      reject: vi.fn(async () => {
        throw boom;
      }),
      cancel: vi.fn(async () => {
        throw boom;
      }),
      undo: vi.fn(async () => {
        throw boom;
      }),
    };

    const controller = createTaskReviewController(initial, controls);
    const before = controller.getPlan();

    const approveRes = await controller.approve("s1");
    expect(approveRes.status).toBe("error");
    expect(approveRes.error).toBe("delegate exploded");
    expect(approveRes.plan).toBe(before);
    expect(approveRes.model.status).toBe(before.status);

    const rejectRes = await controller.reject("s1");
    expect(rejectRes.status).toBe("error");
    expect(controller.getPlan()).toBe(before);

    const cancelRes = await controller.cancel();
    expect(cancelRes.status).toBe("error");
    expect(controller.getPlan()).toBe(before);

    const undoRes = await controller.undo(audit("a1", "s1"));
    expect(undoRes.status).toBe("error");
    expect(controller.getPlan()).toBe(before);
  });
});
