// Feature: life-emotion-companion, Property 16: Care settings are range-validated and persisted
//
// Property 16: For any candidate care settings, `validateSettings` accepts the
// input if and only if every numeric field is an integer within its inclusive
// bound (care_frequency_limit 0..10, inactivity_threshold_hours 4..72,
// minimum_grounding_threshold >= 0, retrieval_limit >= 1),
// proactive_care_enabled is a boolean, and user_id is a non-empty string.
//   (a) An in-range, valid settings object is accepted and round-trips through a
//       fresh in-memory store: after `saveSettings`, `loadSettings(store, userId)`
//       deep-equals the validated value.
//   (b) An out-of-range or non-integer settings object is rejected
//       (`validateSettings` -> ok:false) and `saveSettings` leaves the store
//       unchanged.
//
// Validates: Requirements 6.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  SETTINGS_BOUNDS,
  createInMemorySettingsStore,
  loadSettings,
  saveSettings,
  validateSettings,
  type SettingsInput,
} from "./settings";
import type { Settings } from "../types/index";

/** A non-empty user id. */
const userId: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 24 });

/** Short list of emotion-trigger strings. */
const triggers: fc.Arbitrary<string[]> = fc.array(
  fc.string({ maxLength: 12 }),
  { maxLength: 5 },
);

/**
 * Generate a fully in-range, well-typed Settings object. Every numeric field is
 * an integer strictly within its inclusive bound; minimum_grounding_threshold
 * and retrieval_limit (unbounded above) are kept to sane finite ranges.
 */
const validSettings: fc.Arbitrary<Settings> = fc.record({
  user_id: userId,
  proactive_care_enabled: fc.boolean(),
  inactivity_threshold_hours: fc.integer({
    min: SETTINGS_BOUNDS.inactivity_threshold_hours.min,
    max: SETTINGS_BOUNDS.inactivity_threshold_hours.max,
  }),
  care_frequency_limit: fc.integer({
    min: SETTINGS_BOUNDS.care_frequency_limit.min,
    max: SETTINGS_BOUNDS.care_frequency_limit.max,
  }),
  emotion_trigger_conditions: triggers,
  minimum_grounding_threshold: fc.integer({
    min: SETTINGS_BOUNDS.minimum_grounding_threshold.min,
    max: 100,
  }),
  retrieval_limit: fc.integer({
    min: SETTINGS_BOUNDS.retrieval_limit.min,
    max: 100,
  }),
});

describe("Property 16: Care settings are range-validated and persisted", () => {
  it("(a) in-range valid settings are accepted and round-trip through a fresh store", () => {
    fc.assert(
      fc.property(validSettings, (settings) => {
        const store = createInMemorySettingsStore();

        const result = saveSettings(store, settings as SettingsInput);
        expect(result.ok).toBe(true);

        // The validated, normalized value is what gets persisted.
        if (!result.ok) return; // narrow for the type checker
        const loaded = loadSettings(store, settings.user_id);
        expect(loaded).toEqual(result.value);
        // And it deep-equals the original in-range input.
        expect(loaded).toEqual(settings);
      }),
      { numRuns: 100 },
    );
  });

  it("(b) out-of-range / non-integer settings are rejected and leave the store unchanged", () => {
    // A corruption maps a valid settings object to an invalid one by violating
    // exactly one field's contract, so the result is guaranteed to be rejected.
    type Corruption = (s: Settings) => SettingsInput;
    const corruptions: fc.Arbitrary<Corruption> = fc.oneof(
      // care_frequency_limit below its inclusive minimum (0).
      fc
        .integer({ min: 1, max: 50 })
        .map<Corruption>((d) => (s) => ({
          ...s,
          care_frequency_limit: SETTINGS_BOUNDS.care_frequency_limit.min - d,
        })),
      // care_frequency_limit above its inclusive maximum (10).
      fc
        .integer({ min: 1, max: 50 })
        .map<Corruption>((d) => (s) => ({
          ...s,
          care_frequency_limit:
            (SETTINGS_BOUNDS.care_frequency_limit.max as number) + d,
        })),
      // inactivity_threshold_hours below its minimum (4).
      fc
        .integer({ min: 1, max: 50 })
        .map<Corruption>((d) => (s) => ({
          ...s,
          inactivity_threshold_hours:
            SETTINGS_BOUNDS.inactivity_threshold_hours.min - d,
        })),
      // inactivity_threshold_hours above its maximum (72).
      fc
        .integer({ min: 1, max: 50 })
        .map<Corruption>((d) => (s) => ({
          ...s,
          inactivity_threshold_hours:
            (SETTINGS_BOUNDS.inactivity_threshold_hours.max as number) + d,
        })),
      // retrieval_limit below its minimum (1), e.g. 0 or negative.
      fc
        .integer({ min: 0, max: 50 })
        .map<Corruption>((d) => (s) => ({
          ...s,
          retrieval_limit: SETTINGS_BOUNDS.retrieval_limit.min - 1 - d,
        })),
      // minimum_grounding_threshold negative.
      fc
        .integer({ min: 1, max: 50 })
        .map<Corruption>((d) => (s) => ({
          ...s,
          minimum_grounding_threshold:
            SETTINGS_BOUNDS.minimum_grounding_threshold.min - d,
        })),
      // A non-integer numeric value (an in-range integer offset by a fraction).
      fc
        .tuple(
          fc.integer({
            min: SETTINGS_BOUNDS.care_frequency_limit.min,
            max: (SETTINGS_BOUNDS.care_frequency_limit.max as number) - 1,
          }),
          fc.integer({ min: 1, max: 9 }),
        )
        .map<Corruption>(([n, frac]) => (s) => ({
          ...s,
          care_frequency_limit: n + frac / 10,
        })),
    );

    fc.assert(
      fc.property(validSettings, corruptions, (base, corrupt) => {
        const input = corrupt(base);

        // The corrupted input must be rejected.
        const result = validateSettings(input);
        expect(result.ok).toBe(false);

        // saveSettings on the corrupted input leaves a fresh store unchanged:
        // nothing was persisted for that user.
        const store = createInMemorySettingsStore();
        const saveResult = saveSettings(store, input);
        expect(saveResult.ok).toBe(false);
        expect(store.load(base.user_id)).toBeUndefined();

        // And it does not disturb a previously persisted valid value for the
        // same user: a prior good save survives a subsequent rejected save.
        const seeded = createInMemorySettingsStore();
        const good = saveSettings(seeded, base as SettingsInput);
        expect(good.ok).toBe(true);
        const before = seeded.load(base.user_id);
        const rejected = saveSettings(seeded, input);
        expect(rejected.ok).toBe(false);
        expect(seeded.load(base.user_id)).toEqual(before);
      }),
      { numRuns: 100 },
    );
  });
});
