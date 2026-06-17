// Feature: life-emotion-companion, Property 21: Export is complete and re-readable
//
// Property 21: For any Memory_Store snapshot, the document produced by
// `export(userId)` is a User-readable serialization that is (a) re-readable —
// it is valid JSON and `JSON.parse` succeeds (R8.3); (b) self-describing — the
// parsed document carries the constant format tag "mirror-memory-export", the
// owning `user_id`, and a `snapshot`; and (c) COMPLETE — the parsed snapshot
// deep-equals the live snapshot returned by `loadAll(userId)`, so every
// persisted record (entries, emotional events, relational memories, insights,
// the profile, image attachments, import batches, reflections, reflective
// suggestions, the persona model, and settings) is present with no record
// omitted (export round-trip completeness).
//
// Validates: Requirements 8.3

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createMemoryStore, type MemoryExport } from "./memory-store";
import type {
  EmotionalEvent,
  Entry,
  ImageAttachment,
  ImportBatch,
  Insight,
  OutcomeProjection,
  PersonaModel,
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  Settings,
  UserProfile,
} from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so persisted values round-trip verbatim (a
// missing/invalid timestamp would be re-stamped from the clock, breaking the
// exact deep-equality against a second loadAll).
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });

// Account ids; encodeURIComponent in the key scheme makes any non-empty string
// safe, including ones containing ":" or unicode.
const userIdArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 24 });

const idArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 16 });
const themesArb: fc.Arbitrary<string[]> = fc.array(fc.string(), { maxLength: 5 });

// user_id is a placeholder in the generators; the put* surface binds it to the
// real account id, so loadAll (and thus export) sees `{ ...generated, user_id }`.
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: idArb,
  user_id: fc.constant(""),
  text: fc.string(),
  char_count: fc.nat(),
  created_at: tsArb,
  image_attachment_ids: fc.array(fc.string(), { maxLength: 9 }),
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
  scene: fc.option(fc.string(), { nil: undefined }),
  provenance: fc.constantFrom("text", "image", "import") as fc.Arbitrary<
    EmotionalEvent["provenance"]
  >,
  source_attachment_id: fc.option(fc.string(), { nil: undefined }),
  source_message_id: fc.option(fc.string(), { nil: undefined }),
  recorded_at: tsArb,
});

const relationalMemoryArb: fc.Arbitrary<RelationalMemory> = fc.record({
  relation_id: idArb,
  user_id: fc.constant(""),
  person_key: fc.string(),
  display_name: fc.string(),
  themes: themesArb,
  supporting_entry_ids: fc.array(fc.string(), { maxLength: 5 }),
  first_seen_at: tsArb,
  last_updated_at: tsArb,
});

const insightArb: fc.Arbitrary<Insight> = fc.record({
  insight_id: idArb,
  user_id: fc.constant(""),
  description: fc.string(),
  supporting_record_ids: fc.array(fc.string(), { minLength: 3, maxLength: 6 }),
  pattern_key: fc.string(),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<Insight["user_response"]>,
  dismissal_fingerprint: fc.option(fc.string(), { nil: undefined }),
});

const profileArb: fc.Arbitrary<UserProfile> = fc.record({
  user_id: fc.constant(""),
  recurring_themes: themesArb,
  emotional_tendencies: fc.array(fc.string(), { maxLength: 5 }),
  named_people: fc.array(fc.string(), { maxLength: 5 }),
  updated_at: tsArb,
});

const imageAttachmentArb: fc.Arbitrary<ImageAttachment> = fc.record({
  attachment_id: idArb,
  entry_id: idArb,
  user_id: fc.constant(""),
  format: fc.constantFrom("jpeg", "png", "gif", "webp") as fc.Arbitrary<
    ImageAttachment["format"]
  >,
  bytes: fc.nat({ max: 10 * 1024 * 1024 }),
  storage_ref: fc.string(),
  processed: fc.boolean(),
  unprocessed_reason: fc.option(
    fc.constantFrom("timeout", "corrupt", "analysis_failed"),
    { nil: undefined },
  ) as fc.Arbitrary<ImageAttachment["unprocessed_reason"]>,
  created_at: tsArb,
});

const importBatchArb: fc.Arbitrary<ImportBatch> = fc.record({
  batch_id: idArb,
  user_id: fc.constant(""),
  format: fc.constantFrom("txt", "csv", "json", "html") as fc.Arbitrary<
    ImportBatch["format"]
  >,
  imported_count: fc.nat({ max: 1000 }),
  skipped_count: fc.nat({ max: 1000 }),
  derived_event_ids: fc.array(fc.string(), { maxLength: 5 }),
  derived_relation_ids: fc.array(fc.string(), { maxLength: 5 }),
  created_at: tsArb,
});

const reflectionArb: fc.Arbitrary<Reflection> = fc.record({
  reflection_id: idArb,
  user_id: fc.constant(""),
  request_type: fc.constant("deliberation") as fc.Arbitrary<"deliberation">,
  options: fc.array(fc.string(), { minLength: 2, maxLength: 4 }),
  leaning: fc.string(),
  observation_text: fc.string(),
  supporting_record_ids: fc.array(fc.string(), { maxLength: 5 }),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<Reflection["user_response"]>,
  dismissal_fingerprint: fc.option(fc.string(), { nil: undefined }),
});

const outcomeProjectionArb: fc.Arbitrary<OutcomeProjection> = fc.record({
  description: fc.string(),
  marked_as_possibility: fc.constant(true) as fc.Arbitrary<true>,
});

const reflectiveSuggestionArb: fc.Arbitrary<ReflectiveSuggestion> = fc.record({
  suggestion_id: idArb,
  user_id: fc.constant(""),
  request_type: fc.constant("guidance") as fc.Arbitrary<"guidance">,
  inclination_text: fc.string(),
  outcome_projection: outcomeProjectionArb,
  supporting_record_ids: fc.array(fc.string(), { maxLength: 5 }),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<ReflectiveSuggestion["user_response"]>,
  dismissal_fingerprint: fc.option(fc.string(), { nil: undefined }),
});

const personaModelArb: fc.Arbitrary<PersonaModel> = fc.record({
  user_id: fc.constant(""),
  recurring_themes: themesArb,
  emotional_tendencies: fc.array(fc.string(), { maxLength: 5 }),
  values_priorities: fc.array(fc.string(), { maxLength: 5 }),
  communication_style: fc.array(fc.string(), { maxLength: 5 }),
  important_people: fc.array(fc.string(), { maxLength: 5 }),
  source_record_ids: fc.array(fc.string(), { maxLength: 5 }),
  updated_at: tsArb,
});

const settingsArb: fc.Arbitrary<Settings> = fc.record({
  user_id: fc.constant(""),
  proactive_care_enabled: fc.boolean(),
  inactivity_threshold_hours: fc.integer({ min: 4, max: 72 }),
  care_frequency_limit: fc.integer({ min: 0, max: 10 }),
  emotion_trigger_conditions: fc.array(fc.string(), { maxLength: 5 }),
  minimum_grounding_threshold: fc.nat({ max: 20 }),
  retrieval_limit: fc.integer({ min: 1, max: 100 }),
});

// Unique-by-primary-id collections so puts never overwrite one another.
const entriesArb = fc.uniqueArray(entryArb, {
  selector: (e) => e.entry_id,
  maxLength: 6,
});
const eventsArb = fc.uniqueArray(emotionalEventArb, {
  selector: (e) => e.event_id,
  maxLength: 6,
});
const relsArb = fc.uniqueArray(relationalMemoryArb, {
  selector: (r) => r.relation_id,
  maxLength: 6,
});
const insightsArb = fc.uniqueArray(insightArb, {
  selector: (i) => i.insight_id,
  maxLength: 6,
});
const attachmentsArb = fc.uniqueArray(imageAttachmentArb, {
  selector: (a) => a.attachment_id,
  maxLength: 6,
});
const batchesArb = fc.uniqueArray(importBatchArb, {
  selector: (b) => b.batch_id,
  maxLength: 6,
});
const reflectionsArb = fc.uniqueArray(reflectionArb, {
  selector: (r) => r.reflection_id,
  maxLength: 6,
});
const suggestionsArb = fc.uniqueArray(reflectiveSuggestionArb, {
  selector: (s) => s.suggestion_id,
  maxLength: 6,
});

describe("Property 21: Export is complete and re-readable", () => {
  it("export(userId) is valid JSON, self-describing, and its snapshot deep-equals loadAll(userId)", async () => {
    await fc.assert(
      fc.asyncProperty(
        userIdArb,
        entriesArb,
        eventsArb,
        relsArb,
        insightsArb,
        profileArb,
        attachmentsArb,
        batchesArb,
        reflectionsArb,
        suggestionsArb,
        personaModelArb,
        settingsArb,
        async (
          userId,
          entries,
          events,
          rels,
          insights,
          profile,
          attachments,
          batches,
          reflections,
          suggestions,
          personaModel,
          settings,
        ) => {
          const store = createMemoryStore();

          // Persist a wide variety of records for the user across both list and
          // singleton collections.
          for (const e of entries) await store.putEntry(userId, e);
          for (const ev of events) await store.putEmotionalEvent(userId, ev);
          for (const rm of rels) await store.putRelationalMemory(userId, rm);
          for (const ins of insights) await store.putInsight(userId, ins);
          for (const att of attachments)
            await store.putImageAttachment(userId, att);
          for (const b of batches) await store.putImportBatch(userId, b);
          for (const r of reflections) await store.putReflection(userId, r);
          for (const s of suggestions)
            await store.putReflectiveSuggestion(userId, s);
          await store.putProfile(userId, profile);
          await store.putPersonaModel(userId, personaModel);
          await store.putSettings(userId, settings);

          // The live, complete snapshot the export must reproduce.
          const live = await store.loadAll(userId);

          // Produce the export document.
          const serialized = await store.export(userId);

          // (a) Re-readable: the document is valid JSON (R8.3).
          let parsed: MemoryExport;
          expect(() => {
            parsed = JSON.parse(serialized) as MemoryExport;
          }).not.toThrow();
          parsed = JSON.parse(serialized) as MemoryExport;

          // (b) Self-describing metadata.
          expect(parsed.format).toBe("mirror-memory-export");
          expect(parsed.user_id).toBe(userId);
          expect(parsed.snapshot).toBeDefined();

          // (c) Completeness: the parsed snapshot deep-equals the live snapshot,
          // so every persisted record is present with no record omitted.
          expect(parsed.snapshot).toEqual(live);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
