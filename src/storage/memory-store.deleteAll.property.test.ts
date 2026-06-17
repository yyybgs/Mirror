// Feature: life-emotion-companion, Property 20: Delete-all removes exactly one user's data
//
// Property 20: For any two distinct users (userA, userB) whose records are
// persisted across many collections through a single Memory_Store over a shared
// raw store, calling `deleteAll(userA)` permanently and completely removes
// userA's data across EVERY collection — `loadAll(userA)` afterwards returns an
// empty snapshot (every list collection empty; singleton collections null;
// settings fall back to the per-user default) — while leaving userB's data
// entirely UNCHANGED: `loadAll(userB)` is byte-for-byte identical before and
// after the deletion. Because account-scoped keys end with a `:` delimiter, a
// user whose id is merely a leading substring of another's is not swept.
//
// Validates: Requirements 8.2, 13.11, 14.11

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MemoryStore, createInMemoryRawStore } from "./memory-store";
import { defaultSettings } from "../settings/settings";
import type {
  AuditRecord,
  EmotionalEvent,
  Entry,
  ImageAttachment,
  ImportBatch,
  Insight,
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  TaskPlan,
  UserProfile,
} from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so the store preserves them verbatim.
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });
const idArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 12 });
const themesArb: fc.Arbitrary<string[]> = fc.array(fc.string(), { maxLength: 4 });

// user_id is a placeholder in the generators; the put* surface binds it to the
// real account id.
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: idArb,
  user_id: fc.constant(""),
  text: fc.string(),
  char_count: fc.nat(),
  created_at: tsArb,
  image_attachment_ids: fc.array(fc.string(), { maxLength: 4 }),
});

const imageAttachmentArb: fc.Arbitrary<ImageAttachment> = fc.record({
  attachment_id: idArb,
  entry_id: idArb,
  user_id: fc.constant(""),
  format: fc.constantFrom("jpeg", "png", "gif", "webp") as fc.Arbitrary<
    ImageAttachment["format"]
  >,
  bytes: fc.nat(),
  storage_ref: fc.string(),
  processed: fc.boolean(),
  created_at: tsArb,
});

const emotionalEventArb: fc.Arbitrary<EmotionalEvent> = fc.record({
  event_id: idArb,
  entry_id: idArb,
  user_id: fc.constant(""),
  emotion: fc.record({
    label: fc.string(),
    valence: fc.double({ min: -1, max: 1, noNaN: true }),
    themes: themesArb,
  }),
  provenance: fc.constantFrom("text", "image", "import") as fc.Arbitrary<
    EmotionalEvent["provenance"]
  >,
  recorded_at: tsArb,
});

const relationalMemoryArb: fc.Arbitrary<RelationalMemory> = fc.record({
  relation_id: idArb,
  user_id: fc.constant(""),
  person_key: fc.string(),
  display_name: fc.string(),
  themes: themesArb,
  supporting_entry_ids: fc.array(fc.string(), { maxLength: 4 }),
  first_seen_at: tsArb,
  last_updated_at: tsArb,
});

const insightArb: fc.Arbitrary<Insight> = fc.record({
  insight_id: idArb,
  user_id: fc.constant(""),
  description: fc.string(),
  supporting_record_ids: fc.array(fc.string(), { minLength: 3, maxLength: 5 }),
  pattern_key: fc.string(),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<Insight["user_response"]>,
});

const importBatchArb: fc.Arbitrary<ImportBatch> = fc.record({
  batch_id: idArb,
  user_id: fc.constant(""),
  format: fc.constantFrom("txt", "csv", "json", "html") as fc.Arbitrary<
    ImportBatch["format"]
  >,
  imported_count: fc.nat(),
  skipped_count: fc.nat(),
  derived_event_ids: fc.array(fc.string(), { maxLength: 4 }),
  derived_relation_ids: fc.array(fc.string(), { maxLength: 4 }),
  created_at: tsArb,
});

const taskPlanArb: fc.Arbitrary<TaskPlan> = fc.record({
  plan_id: idArb,
  user_id: fc.constant(""),
  goal_id: idArb,
  steps: fc.array(
    fc.record({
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
      state: fc.constantFrom(
        "planned",
        "executing",
        "executed",
      ) as fc.Arbitrary<TaskPlan["steps"][number]["state"]>,
    }),
    { minLength: 1, maxLength: 3 },
  ),
  status: fc.constantFrom(
    "planning",
    "executing",
    "completed",
  ) as fc.Arbitrary<TaskPlan["status"]>,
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

const reflectionArb: fc.Arbitrary<Reflection> = fc.record({
  reflection_id: idArb,
  user_id: fc.constant(""),
  request_type: fc.constant("deliberation") as fc.Arbitrary<"deliberation">,
  options: fc.array(fc.string(), { minLength: 2, maxLength: 4 }),
  leaning: fc.string(),
  observation_text: fc.string(),
  supporting_record_ids: fc.array(fc.string(), { maxLength: 4 }),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<Reflection["user_response"]>,
});

const reflectiveSuggestionArb: fc.Arbitrary<ReflectiveSuggestion> = fc.record({
  suggestion_id: idArb,
  user_id: fc.constant(""),
  request_type: fc.constant("guidance") as fc.Arbitrary<"guidance">,
  inclination_text: fc.string(),
  outcome_projection: fc.record({
    description: fc.string(),
    marked_as_possibility: fc.constant(true) as fc.Arbitrary<true>,
  }),
  supporting_record_ids: fc.array(fc.string(), { maxLength: 4 }),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<ReflectiveSuggestion["user_response"]>,
});

const profileArb: fc.Arbitrary<UserProfile> = fc.record({
  user_id: fc.constant(""),
  recurring_themes: themesArb,
  emotional_tendencies: fc.array(fc.string(), { maxLength: 4 }),
  named_people: fc.array(fc.string(), { maxLength: 4 }),
  updated_at: tsArb,
});

/** A full per-user dataset spanning many collections (8.2 / 13.11 / 14.11). */
interface UserDataset {
  entries: Entry[];
  imageAttachments: ImageAttachment[];
  emotionalEvents: EmotionalEvent[];
  relationalMemories: RelationalMemory[];
  insights: Insight[];
  importBatches: ImportBatch[];
  taskPlans: TaskPlan[];
  auditRecords: AuditRecord[];
  reflections: Reflection[];
  reflectiveSuggestions: ReflectiveSuggestion[];
  profile: UserProfile;
}

// Each list is unique-by-primary-id so puts never overwrite one another, and at
// least one entry/image/import-batch is present to exercise 8.2/13.11/14.11.
const datasetArb: fc.Arbitrary<UserDataset> = fc.record({
  entries: fc.uniqueArray(entryArb, {
    selector: (e) => e.entry_id,
    minLength: 1,
    maxLength: 4,
  }),
  imageAttachments: fc.uniqueArray(imageAttachmentArb, {
    selector: (a) => a.attachment_id,
    minLength: 1,
    maxLength: 4,
  }),
  emotionalEvents: fc.uniqueArray(emotionalEventArb, {
    selector: (e) => e.event_id,
    maxLength: 4,
  }),
  relationalMemories: fc.uniqueArray(relationalMemoryArb, {
    selector: (r) => r.relation_id,
    maxLength: 4,
  }),
  insights: fc.uniqueArray(insightArb, {
    selector: (i) => i.insight_id,
    maxLength: 4,
  }),
  importBatches: fc.uniqueArray(importBatchArb, {
    selector: (b) => b.batch_id,
    minLength: 1,
    maxLength: 4,
  }),
  taskPlans: fc.uniqueArray(taskPlanArb, {
    selector: (p) => p.plan_id,
    maxLength: 3,
  }),
  auditRecords: fc.uniqueArray(auditRecordArb, {
    selector: (a) => a.audit_id,
    maxLength: 3,
  }),
  reflections: fc.uniqueArray(reflectionArb, {
    selector: (r) => r.reflection_id,
    maxLength: 3,
  }),
  reflectiveSuggestions: fc.uniqueArray(reflectiveSuggestionArb, {
    selector: (s) => s.suggestion_id,
    maxLength: 3,
  }),
  profile: profileArb,
});

/** Persist an entire dataset for `userId` through `store`. */
async function persistDataset(
  store: MemoryStore,
  userId: string,
  data: UserDataset,
): Promise<void> {
  for (const e of data.entries) await store.putEntry(userId, e);
  for (const a of data.imageAttachments)
    await store.putImageAttachment(userId, a);
  for (const ev of data.emotionalEvents)
    await store.putEmotionalEvent(userId, ev);
  for (const rm of data.relationalMemories)
    await store.putRelationalMemory(userId, rm);
  for (const ins of data.insights) await store.putInsight(userId, ins);
  for (const b of data.importBatches) await store.putImportBatch(userId, b);
  for (const p of data.taskPlans) await store.putTaskPlan(userId, p);
  for (const ar of data.auditRecords) await store.putAuditRecord(userId, ar);
  for (const r of data.reflections) await store.putReflection(userId, r);
  for (const s of data.reflectiveSuggestions)
    await store.putReflectiveSuggestion(userId, s);
  await store.putProfile(userId, data.profile);
}

/**
 * Assert the snapshot is the empty/default snapshot for `userId`: every list
 * collection empty, every singleton null, settings the per-user default.
 */
function expectEmptySnapshot(
  snap: Awaited<ReturnType<MemoryStore["loadAll"]>>,
  userId: string,
): void {
  expect(snap.entries).toEqual([]);
  expect(snap.imageAttachments).toEqual([]);
  expect(snap.emotionalEvents).toEqual([]);
  expect(snap.relationalMemories).toEqual([]);
  expect(snap.insights).toEqual([]);
  expect(snap.importBatches).toEqual([]);
  expect(snap.taskPlans).toEqual([]);
  expect(snap.auditRecords).toEqual([]);
  expect(snap.reflections).toEqual([]);
  expect(snap.reflectiveSuggestions).toEqual([]);
  expect(snap.profile).toBeNull();
  expect(snap.personaModel).toBeNull();
  expect(snap.settings).toEqual(defaultSettings(userId));
}

describe("Property 20: Delete-all removes exactly one user's data", () => {
  it("deleteAll(userA) empties userA's snapshot and leaves userB's data unchanged", async () => {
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
          const store = new MemoryStore({ raw });

          await persistDataset(store, userA, dataA);
          await persistDataset(store, userB, dataB);

          // Capture userB's snapshot before deletion as the isolation baseline.
          const beforeB = await store.loadAll(userB);

          await store.deleteAll(userA);

          // userA is completely erased across every collection (8.2/13.11/14.11).
          const afterA = await store.loadAll(userA);
          expectEmptySnapshot(afterA, userA);

          // userB is entirely untouched: byte-for-byte identical snapshot.
          const afterB = await store.loadAll(userB);
          expect(afterB).toEqual(beforeB);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("deleteAll respects the key delimiter when one user id is a prefix of the other", async () => {
    await fc.assert(
      fc.asyncProperty(
        // base and base+suffix => userA's id is a strict prefix of userB's.
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.string({ minLength: 1, maxLength: 8 }),
        datasetArb,
        datasetArb,
        async (base, suffix, dataA, dataB) => {
          const userA = base; // e.g. "user"
          const userB = base + suffix; // e.g. "user42" — shares a leading substring
          const raw = createInMemoryRawStore();
          const store = new MemoryStore({ raw });

          await persistDataset(store, userA, dataA);
          await persistDataset(store, userB, dataB);

          const beforeB = await store.loadAll(userB);

          await store.deleteAll(userA);

          // Prefix-sharing user B must NOT be swept by deleting A.
          expectEmptySnapshot(await store.loadAll(userA), userA);
          expect(await store.loadAll(userB)).toEqual(beforeB);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
