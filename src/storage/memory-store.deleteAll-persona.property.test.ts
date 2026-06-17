// Feature: life-emotion-companion, Property 56: Delete-all removes the user's persona, reflection, and suggestion data
//
// Property 56: For any two distinct users (userA, userB) whose Persona_Model,
// Reflections, and Reflective_Suggestions (alongside a couple of unrelated
// records) are persisted through a single Memory_Store over a shared raw store,
// calling `deleteAll(userA)` permanently removes userA's persona/reflection/
// suggestion data — afterwards `loadAll(userA).personaModel` is `null`,
// `loadAll(userA).reflections` is `[]`, and `loadAll(userA).reflectiveSuggestions`
// is `[]` — while leaving userB's persona model, reflections, and reflective
// suggestions entirely UNCHANGED.
//
// Validates: Requirements 16.15

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MemoryStore,
  createInMemoryRawStore,
  createMemoryStore,
} from "./memory-store";
import type {
  Entry,
  PersonaModel,
  Reflection,
  ReflectiveSuggestion,
} from "../types/index";

const NUM_RUNS = 100;

// Finite, non-NaN timestamps so the store preserves them verbatim.
const tsArb: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4102444800000 });
const idArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 12 });
const tagsArb: fc.Arbitrary<string[]> = fc.array(fc.string(), { maxLength: 4 });

// user_id is a placeholder; the put* surface binds it to the real account id.
const personaModelArb: fc.Arbitrary<PersonaModel> = fc.record({
  user_id: fc.constant(""),
  recurring_themes: tagsArb,
  emotional_tendencies: tagsArb,
  values_priorities: tagsArb,
  communication_style: tagsArb,
  important_people: tagsArb,
  source_record_ids: fc.array(idArb, { maxLength: 5 }),
  updated_at: tsArb,
});

const reflectionArb: fc.Arbitrary<Reflection> = fc.record({
  reflection_id: idArb,
  user_id: fc.constant(""),
  request_type: fc.constant("deliberation") as fc.Arbitrary<"deliberation">,
  options: fc.array(fc.string(), { minLength: 2, maxLength: 4 }),
  leaning: fc.string(),
  observation_text: fc.string(),
  supporting_record_ids: fc.array(idArb, { maxLength: 5 }),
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
  supporting_record_ids: fc.array(idArb, { maxLength: 5 }),
  generated_at: tsArb,
  user_response: fc.constantFrom(
    "none",
    "acknowledged",
    "dismissed",
  ) as fc.Arbitrary<ReflectiveSuggestion["user_response"]>,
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

/** A per-user dataset focused on persona/reflection/suggestion data (R16.15). */
interface PersonaDataset {
  personaModel: PersonaModel;
  reflections: Reflection[];
  reflectiveSuggestions: ReflectiveSuggestion[];
  entries: Entry[];
}

// Lists are unique-by-primary-id so puts never overwrite one another; at least
// one reflection and one suggestion are present to exercise R16.15.
const datasetArb: fc.Arbitrary<PersonaDataset> = fc.record({
  personaModel: personaModelArb,
  reflections: fc.uniqueArray(reflectionArb, {
    selector: (r) => r.reflection_id,
    minLength: 1,
    maxLength: 4,
  }),
  reflectiveSuggestions: fc.uniqueArray(reflectiveSuggestionArb, {
    selector: (s) => s.suggestion_id,
    minLength: 1,
    maxLength: 4,
  }),
  entries: fc.uniqueArray(entryArb, {
    selector: (e) => e.entry_id,
    maxLength: 3,
  }),
});

/** Persist a persona-focused dataset for `userId` through `store`. */
async function persistDataset(
  store: MemoryStore,
  userId: string,
  data: PersonaDataset,
): Promise<void> {
  await store.putPersonaModel(userId, data.personaModel);
  for (const r of data.reflections) await store.putReflection(userId, r);
  for (const s of data.reflectiveSuggestions)
    await store.putReflectiveSuggestion(userId, s);
  for (const e of data.entries) await store.putEntry(userId, e);
}

describe("Property 56: Delete-all removes the user's persona, reflection, and suggestion data", () => {
  it("deleteAll(userA) clears userA's persona/reflections/suggestions, leaving userB's intact", async () => {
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

          // Capture userB's persona/reflection/suggestion data before deletion.
          const beforeB = await store.loadAll(userB);

          await store.deleteAll(userA);

          // (a) userA's persona, reflections, and suggestions are gone (R16.15).
          const afterA = await store.loadAll(userA);
          expect(afterA.personaModel).toBeNull();
          expect(afterA.reflections).toEqual([]);
          expect(afterA.reflectiveSuggestions).toEqual([]);

          // (b) userB's persona/reflection/suggestion data is unchanged.
          const afterB = await store.loadAll(userB);
          expect(afterB.personaModel).toEqual(beforeB.personaModel);
          expect(afterB.reflections).toEqual(beforeB.reflections);
          expect(afterB.reflectiveSuggestions).toEqual(
            beforeB.reflectiveSuggestions,
          );

          // userB still has the records that were persisted for them.
          expect(afterB.personaModel).not.toBeNull();
          expect(afterB.reflections.length).toBe(dataB.reflections.length);
          expect(afterB.reflectiveSuggestions.length).toBe(
            dataB.reflectiveSuggestions.length,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
