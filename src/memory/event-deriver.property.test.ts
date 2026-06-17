// Feature: life-emotion-companion, Property 5: Every Entry derives at least one time-stamped Emotional_Event
//
// Property 5: For ANY persisted Entry and ANY stubbed emotional-content
// extractor (including one that returns no emotions at all), the deterministic
// assembly `deriveEmotionalEvents` produces AT LEAST ONE Emotional_Event, every
// produced event carries non-null emotional content (a non-empty `label`, a
// finite `valence`, and a `themes` array), every event is text-provenance and
// bound to the Entry, and every event's `recorded_at` equals the Entry's
// `created_at` (the time at which the Entry was recorded).
//
// Validates: Requirements 2.3, 2.6

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deriveEmotionalEvents, type ExtractedEmotion } from "./event-deriver";
import type { Entry } from "@/types/index";

/**
 * Arbitrary Entry. `created_at` is a finite integer timestamp (the value whose
 * propagation into every derived event is the heart of R2.3/R2.6). Other fields
 * are filled with plausible shapes; the assembly is pure over them.
 */
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: fc.string({ minLength: 1, maxLength: 24 }),
  user_id: fc.string({ minLength: 1, maxLength: 24 }),
  text: fc.string({ minLength: 1, maxLength: 200 }),
  char_count: fc.integer({ min: 1, max: 5000 }),
  created_at: fc.integer({ min: 0, max: 4_102_444_800_000 }),
  image_attachment_ids: fc.array(fc.string({ minLength: 1, maxLength: 8 }), {
    maxLength: 9,
  }),
});

/**
 * Arbitrary ExtractedEmotion. Deliberately includes blank/whitespace labels,
 * non-finite valences (NaN/±Infinity), and out-of-range valences so the test
 * exercises the assembly's sanitization (non-empty label, finite clamped
 * valence) across messy extractor output.
 */
const extractedEmotionArb: fc.Arbitrary<ExtractedEmotion> = fc.record({
  label: fc.oneof(
    fc.string({ maxLength: 20 }),
    fc.constantFrom("", "   ", "anxious", "relieved"),
  ),
  valence: fc.oneof(
    fc.double({ min: -1, max: 1, noNaN: true }),
    fc.double(), // may be NaN / ±Infinity / out of [-1, 1]
    fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 5, -5),
  ),
  themes: fc.array(fc.string({ maxLength: 12 }), { maxLength: 5 }),
});

/**
 * A stubbed extractor returning 0..N emotions. The empty array (length 0) is
 * included to confirm the >=1 default-event guarantee: even when the LLM finds
 * nothing, exactly one neutral, non-null event must still be derived.
 */
const extractedListArb: fc.Arbitrary<ExtractedEmotion[]> = fc.array(
  extractedEmotionArb,
  { minLength: 0, maxLength: 6 },
);

describe("Property 5: Every Entry derives at least one time-stamped Emotional_Event", () => {
  it("always derives >=1 event with non-null content, stamped with the Entry's recorded time", () => {
    fc.assert(
      fc.property(entryArb, extractedListArb, (entry, emotions) => {
        const events = deriveEmotionalEvents(entry, () => emotions);

        // R2.3: at least one Emotional_Event is derived for every Entry, even
        // when the extractor yields nothing.
        expect(events.length).toBeGreaterThanOrEqual(1);

        for (const event of events) {
          // Non-null emotional content: non-empty label, finite valence, themes array.
          expect(typeof event.emotion.label).toBe("string");
          expect(event.emotion.label.length).toBeGreaterThan(0);
          expect(Number.isFinite(event.emotion.valence)).toBe(true);
          expect(Array.isArray(event.emotion.themes)).toBe(true);

          // Text-provenance derivation bound to the originating Entry.
          expect(event.provenance).toBe("text");
          expect(event.entry_id).toBe(entry.entry_id);
          expect(event.user_id).toBe(entry.user_id);

          // R2.3, R2.6: recorded_at equals the Entry's recorded time.
          expect(event.recorded_at).toBe(entry.created_at);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("synthesizes exactly one default event when the extractor returns nothing", () => {
    fc.assert(
      fc.property(entryArb, (entry) => {
        const events = deriveEmotionalEvents(entry, () => []);

        expect(events).toHaveLength(1);
        expect(events[0]!.emotion.label.length).toBeGreaterThan(0);
        expect(events[0]!.recorded_at).toBe(entry.created_at);
      }),
      { numRuns: 100 },
    );
  });
});
