// Feature: life-emotion-companion, Property 32: Per-image failure isolation
//
// Property 32: For a VALID attachment set, `ingestImageEntry` folds each image
// INDEPENDENTLY (R13.9). Every image whose injected VisionResult is a failure
// ({ ok:false, reason:"timeout"|"corrupt"|"analysis_failed" }) produces NO
// image-provenance Emotional_Event, is flagged in `updatedAttachments` with
// `processed:false` and `unprocessed_reason` equal to its failure reason, and
// is listed in `failures`. Every image whose result is a success still produces
// its image event and is flagged `processed:true` — a single image's failure
// never removes another image's success. The Entry's text-derived events are
// returned UNCHANGED in every case.
//
// Validates: Requirements 13.9

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ingestImageEntry } from "./image-ingest";
import {
  ACCEPTED_IMAGE_FORMATS,
  MAX_IMAGES_PER_ENTRY,
  MAX_IMAGE_BYTES,
} from "./image-validator";
import type { VisionResult } from "../vision/vision-analyzer";
import type {
  Entry,
  EmotionalEvent,
  ImageAttachment,
  ImageFormat,
} from "../types/index";

/** The three classified failure reasons an image can carry (R13.9). */
const FAILURE_REASONS = ["timeout", "corrupt", "analysis_failed"] as const;
type FailureReason = (typeof FAILURE_REASONS)[number];

/** Accepted formats, so every generated attachment set stays VALID (R13.1/R13.2). */
const acceptedFormat: fc.Arbitrary<ImageFormat> = fc.constantFrom(
  ...ACCEPTED_IMAGE_FORMATS,
);

/** In-bounds byte sizes so the set always validates (no oversize images). */
const inBoundsBytes: fc.Arbitrary<number> = fc.integer({
  min: 0,
  max: MAX_IMAGE_BYTES,
});

/** A non-null emotional content shape for a successful analysis. */
const emotionArb = fc.record({
  label: fc.string(),
  valence: fc.double({ min: -5, max: 5, noNaN: true }),
  themes: fc.array(fc.string(), { maxLength: 4 }),
});

/** A successful VisionResult carrying emotion + scene. */
const successResult: fc.Arbitrary<VisionResult> = fc.record({
  ok: fc.constant(true as const),
  emotion: emotionArb,
  scene: fc.string(),
});

/** A failure VisionResult with one of the three classified reasons (R13.9). */
const failureResult: fc.Arbitrary<VisionResult> = fc
  .constantFrom(...FAILURE_REASONS)
  .map((reason) => ({ ok: false as const, reason }));

/**
 * Per-image spec: a unique attachment id, valid format/size, and an injected
 * outcome that is either a success or a classified failure. Mixing the two pools
 * lets a single set contain any combination of successes and failures.
 */
const imageSpec = fc.record({
  id: fc.string({ minLength: 1, maxLength: 12 }),
  format: acceptedFormat,
  bytes: inBoundsBytes,
  outcome: fc.oneof(successResult, failureResult),
});
type ImageSpec = {
  id: string;
  format: ImageFormat;
  bytes: number;
  outcome: VisionResult;
};

/**
 * A VALID attachment set: 0..9 images (within the count limit, R13.1) with
 * unique attachment ids so per-image lookup is unambiguous.
 */
const imageSpecs: fc.Arbitrary<ImageSpec[]> = fc.uniqueArray(imageSpec, {
  maxLength: MAX_IMAGES_PER_ENTRY,
  selector: (spec) => spec.id,
});

/** A text-derived Emotional_Event, returned UNCHANGED by ingest (R13.9). */
const textEventArb: fc.Arbitrary<EmotionalEvent> = fc.record({
  event_id: fc.string({ minLength: 1 }),
  entry_id: fc.string(),
  user_id: fc.string(),
  emotion: fc.record({
    label: fc.string(),
    valence: fc.double({ min: -1, max: 1, noNaN: true }),
    themes: fc.array(fc.string(), { maxLength: 3 }),
  }),
  provenance: fc.constant("text" as const),
  recorded_at: fc.integer({ min: 0 }),
});

/** An Entry whose `created_at` supplies the image events' `recorded_at` (R13.4). */
const entryArb: fc.Arbitrary<Entry> = fc.record({
  entry_id: fc.string({ minLength: 1 }),
  user_id: fc.string({ minLength: 1 }),
  text: fc.string(),
  char_count: fc.integer({ min: 0 }),
  created_at: fc.integer({ min: 0 }),
  image_attachment_ids: fc.constant<string[]>([]),
});

/** Build the concrete ImageAttachment list from the specs and the Entry. */
function buildAttachments(entry: Entry, specs: ImageSpec[]): ImageAttachment[] {
  return specs.map((spec) => ({
    attachment_id: spec.id,
    entry_id: entry.entry_id,
    user_id: entry.user_id,
    format: spec.format,
    bytes: spec.bytes,
    storage_ref: `ref:${spec.id}`,
    processed: false,
    created_at: entry.created_at,
  }));
}

/** Build the injected results map: every attachment gets its generated outcome. */
function buildResults(specs: ImageSpec[]): Map<string, VisionResult> {
  const results = new Map<string, VisionResult>();
  for (const spec of specs) {
    results.set(spec.id, spec.outcome);
  }
  return results;
}

describe("Property 32: Per-image failure isolation", () => {
  it("failed images yield no event and are flagged + listed; successes still produce events; text events unchanged", () => {
    fc.assert(
      fc.property(
        entryArb,
        imageSpecs,
        fc.array(textEventArb, { maxLength: 5 }),
        (entry, specs, textEvents) => {
          const attachments = buildAttachments(entry, specs);
          const results = buildResults(specs);

          const result = ingestImageEntry({
            entry,
            attachments,
            textEvents,
            results,
          });

          // The set is valid by construction, so ingest must succeed.
          expect(result.ok).toBe(true);
          if (!result.ok) return; // narrow the union for TypeScript

          const successIds = specs
            .filter((s) => s.outcome.ok)
            .map((s) => s.id);
          const failedSpecs = specs.filter(
            (s): s is ImageSpec & { outcome: { ok: false; reason: FailureReason } } =>
              !s.outcome.ok,
          );

          // Quick lookups into the produced outputs.
          const eventByAttachment = new Map(
            result.imageEvents.map((e) => [e.source_attachment_id, e]),
          );
          const updatedById = new Map(
            result.updatedAttachments.map((a) => [a.attachment_id, a]),
          );
          const failureById = new Map(
            result.failures.map((f) => [f.attachment_id, f]),
          );

          // (3) The text-derived events are returned UNCHANGED (R13.9).
          expect(result.textEvents).toEqual(textEvents);

          // Every attachment is accounted for exactly once.
          expect(result.updatedAttachments).toHaveLength(specs.length);

          // (1) Each FAILED image: no event, flagged processed:false with the
          // matching unprocessed_reason, and listed in `failures`.
          for (const spec of failedSpecs) {
            expect(eventByAttachment.has(spec.id)).toBe(false);

            const updated = updatedById.get(spec.id);
            expect(updated?.processed).toBe(false);
            expect(updated?.unprocessed_reason).toBe(spec.outcome.reason);

            const failure = failureById.get(spec.id);
            expect(failure).toBeDefined();
            expect(failure?.reason).toBe(spec.outcome.reason);
          }

          // (2) Each SUCCESSFUL image: produces an image event, flagged
          // processed:true with no unprocessed_reason, and not a failure.
          for (const id of successIds) {
            const event = eventByAttachment.get(id);
            expect(event).toBeDefined();
            expect(event?.provenance).toBe("image");
            expect(event?.recorded_at).toBe(entry.created_at);

            const updated = updatedById.get(id);
            expect(updated?.processed).toBe(true);
            expect(updated?.unprocessed_reason).toBeUndefined();

            expect(failureById.has(id)).toBe(false);
          }

          // (4) Failure isolation: the exact set of successes is preserved no
          // matter how many failures co-occur — one failure never removes
          // another image's success, and failures list exactly the failures.
          expect(eventByAttachment.size).toBe(successIds.length);
          expect(result.imageEvents).toHaveLength(successIds.length);
          expect(result.failures).toHaveLength(failedSpecs.length);
          expect(new Set(failureById.keys())).toEqual(
            new Set(failedSpecs.map((s) => s.id)),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
