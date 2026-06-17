// Feature: life-emotion-companion, Property 49: Delete-all removes the user's task plans and audit records
//
// Property 49: For any two distinct users (userA, userB) whose Task_Plans and
// Audit_Records (alongside a couple of other records) are persisted through a
// single Memory_Store over a shared raw store, calling `deleteAll(userA)`
// permanently removes userA's task plans and audit records —
// `loadAll(userA).taskPlans` and `loadAll(userA).auditRecords` are both empty
// afterwards — while leaving userB's task plans and audit records entirely
// UNCHANGED.
//
// Validates: Requirements 15.15, 15.16

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MemoryStore, createInMemoryRawStore, createMemoryStore } from "./memory-store";
import type {
  AuditRecord,
  Entry,
  TaskPlan,
} from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so the store preserves them verbatim.
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });
const idArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 12 });

// A plan step with a tier and state, plus its action shape.
const stepArb: fc.Arbitrary<TaskPlan["steps"][number]> = fc.record({
  step_id: idArb,
  order: fc.nat(),
  description: fc.string(),
  action: fc.record({
    type: fc.string(),
    outbound: fc.boolean(),
    external_facing: fc.boolean(),
    reversible: fc.boolean(),
    cost_incurring: fc.boolean(),
    emotional_decision: fc.boolean(),
  }),
  tier: fc.constantFrom("AUTO", "APPROVAL_REQUIRED") as fc.Arbitrary<
    TaskPlan["steps"][number]["tier"]
  >,
  state: fc.constantFrom("planned", "executing", "executed") as fc.Arbitrary<
    TaskPlan["steps"][number]["state"]
  >,
});

// user_id is a placeholder; the put* surface binds it to the real account id.
const taskPlanArb: fc.Arbitrary<TaskPlan> = fc.record({
  plan_id: idArb,
  user_id: fc.constant(""),
  goal_id: idArb,
  steps: fc.array(stepArb, { minLength: 1, maxLength: 3 }),
  status: fc.constantFrom("planning", "executing", "completed") as fc.Arbitrary<
    TaskPlan["status"]
  >,
  cursor: fc.nat(),
  created_at: tsArb,
  updated_at: tsArb,
});

const auditRecordArb: fc.Arbitrary<AuditRecord> = fc.record({
  audit_id: idArb,
  user_id: fc.constant(""),
  plan_id: idArb,
  step_id: idArb,
  action: fc.record({
    type: fc.string(),
    outbound: fc.boolean(),
    external_facing: fc.boolean(),
    reversible: fc.boolean(),
    cost_incurring: fc.boolean(),
    emotional_decision: fc.boolean(),
  }),
  executed_at: tsArb,
  authorization: fc.constantFrom("auto", "approved") as fc.Arbitrary<
    AuditRecord["authorization"]
  >,
  outcome: fc.constantFrom("success", "failure") as fc.Arbitrary<
    AuditRecord["outcome"]
  >,
  reversible: fc.boolean(),
  undone: fc.boolean(),
});

// A couple of unrelated records to prove the sweep is account-scoped, not
// collection-scoped.
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: idArb,
  user_id: fc.constant(""),
  text: fc.string(),
  char_count: fc.nat(),
  created_at: tsArb,
  image_attachment_ids: fc.array(fc.string(), { maxLength: 4 }),
});

/** A per-user dataset focused on task plans and audit records (R15.15, R15.16). */
interface TaskDataset {
  taskPlans: TaskPlan[];
  auditRecords: AuditRecord[];
  entries: Entry[];
}

// Each list is unique-by-primary-id so puts never overwrite one another; at
// least one task plan and one audit record are present to exercise R15.15/15.16.
const datasetArb: fc.Arbitrary<TaskDataset> = fc.record({
  taskPlans: fc.uniqueArray(taskPlanArb, {
    selector: (p) => p.plan_id,
    minLength: 1,
    maxLength: 4,
  }),
  auditRecords: fc.uniqueArray(auditRecordArb, {
    selector: (a) => a.audit_id,
    minLength: 1,
    maxLength: 4,
  }),
  entries: fc.uniqueArray(entryArb, {
    selector: (e) => e.entry_id,
    maxLength: 3,
  }),
});

/** Persist a task-focused dataset for `userId` through `store`. */
async function persistDataset(
  store: MemoryStore,
  userId: string,
  data: TaskDataset,
): Promise<void> {
  for (const p of data.taskPlans) await store.putTaskPlan(userId, p);
  for (const ar of data.auditRecords) await store.putAuditRecord(userId, ar);
  for (const e of data.entries) await store.putEntry(userId, e);
}

describe("Property 49: Delete-all removes the user's task plans and audit records", () => {
  it("deleteAll(userA) empties userA's task plans and audit records, leaving userB's intact", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Two distinct account ids over one shared raw store.
        fc
          .tuple(
            fc.string({ minLength: 1, maxLength: 20 }),
            fc.string({ minLength: 1, maxLength: 20 }),
          )
          .filter(([a, b]) => a !== b),
        datasetArb,
        datasetArb,
        async ([userA, userB], dataA, dataB) => {
          const raw = createInMemoryRawStore();
          const store = createMemoryStore({ raw });

          await persistDataset(store, userA, dataA);
          await persistDataset(store, userB, dataB);

          // Capture userB's task plans / audit records before deletion.
          const beforeB = await store.loadAll(userB);

          await store.deleteAll(userA);

          // (a) userA's task plans and audit records are gone (R15.15, R15.16).
          const afterA = await store.loadAll(userA);
          expect(afterA.taskPlans).toEqual([]);
          expect(afterA.auditRecords).toEqual([]);

          // (b) userB's task plans and audit records are unchanged.
          const afterB = await store.loadAll(userB);
          expect(afterB.taskPlans).toEqual(beforeB.taskPlans);
          expect(afterB.auditRecords).toEqual(beforeB.auditRecords);

          // userB still has the records that were persisted for them.
          expect(afterB.taskPlans.length).toBe(dataB.taskPlans.length);
          expect(afterB.auditRecords.length).toBe(dataB.auditRecords.length);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
