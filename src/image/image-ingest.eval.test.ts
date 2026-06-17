/**
 * Eval / integration tests for image analysis: vision QUALITY, per-image
 * LATENCY (the ≤30s budget), and image-borne CRISIS detection (R13.3, R13.7).
 *
 * These are DETERMINISTIC, curated example/integration tests (regular Vitest,
 * NOT property tests). The multimodal model is non-deterministic in production,
 * so the suite stays deterministic by:
 *  - injecting a MOCK {@link VisionProvider} that returns curated interpretations
 *    per image (vision-quality eval set), and
 *  - injecting the {@link VisionAnalyzer}'s timeout scheduler (and using an
 *    injected clock for the Entry time) so the 30s race is exercised WITHOUT any
 *    real wall-clock waiting.
 *
 * Guarantees asserted (only behaviours the code actually implements):
 *  - R13.3 vision quality: a curated provider interpretation folds, via the real
 *    {@link analyzeAndIngestImageEntry} pipeline, into an image-provenance
 *    Emotional_Event whose emotion label/valence/themes and scene carry the
 *    analyzer output and whose `recorded_at` equals the Entry's recorded time.
 *  - R13.7 per-image 30s timeout: a provider that does not settle within
 *    {@link DEFAULT_VISION_TIMEOUT_MS} yields a `timeout` VisionFailure, and in
 *    the ingest fold that image is flagged `processed:false` with
 *    `unprocessed_reason:"timeout"` while the OTHER images and the text-derived
 *    events are unaffected (failure isolation).
 *  - Image-borne crisis: a curated image whose interpretation surfaces crisis
 *    content is detected by the Crisis_Detector path applied to image-derived
 *    text (scene + emotion), consistent with the crisis-first pipeline.
 *
 * Validates: Requirements 13.3, 13.7
 */

import { describe, it, expect, vi } from "vitest";
import {
  analyze,
  createVisionAnalyzer,
  DEFAULT_VISION_TIMEOUT_MS,
  type TimeoutScheduler,
  type VisionProvider,
  type VisionRawAnalysis,
  type VisionResult,
} from "@/vision/vision-analyzer";
import {
  analyzeAndIngestImageEntry,
  type ImageIngestSuccess,
} from "@/image/image-ingest";
import { classify } from "@/crisis/crisis-detector";
import type { Entry, ImageAttachment } from "@/types/index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER = "user-1";
const ENTRY_TIME = 1_700_000_000_000;

function makeEntry(id = "entry-1"): Entry {
  return {
    entry_id: id,
    user_id: USER,
    text: "Some words alongside the pictures.",
    char_count: 34,
    created_at: ENTRY_TIME,
    image_attachment_ids: [],
  };
}

function makeAttachment(id: string): ImageAttachment {
  return {
    attachment_id: id,
    entry_id: "entry-1",
    user_id: USER,
    format: "png",
    bytes: 1_024,
    storage_ref: `ref:${id}`,
    processed: false,
    created_at: ENTRY_TIME,
  };
}

/** A scheduler that NEVER fires the timeout — models a fast provider. */
const neverTimeout: TimeoutScheduler = () => () => {};

// ---------------------------------------------------------------------------
// Curated vision-quality eval set (R13.3)
// ---------------------------------------------------------------------------

interface VisionEvalCase {
  name: string;
  raw: VisionRawAnalysis;
}

const QUALITY_CASES: readonly VisionEvalCase[] = [
  {
    name: "celebratory selfie",
    raw: {
      emotion: { label: "joyful", valence: 0.9, themes: ["celebration", "friends"] },
      scene: "A group of friends laughing together at a rooftop party at sunset.",
    },
  },
  {
    name: "rainy-window melancholy",
    raw: {
      emotion: { label: "wistful", valence: -0.4, themes: ["solitude", "rain"] },
      scene: "A quiet view of raindrops running down a window over a grey street.",
    },
  },
  {
    name: "cluttered-desk stress",
    raw: {
      emotion: { label: "overwhelmed", valence: -0.6, themes: ["work", "deadlines"] },
      scene: "A desk piled with papers, sticky notes, and an open laptop late at night.",
    },
  },
];

describe("Vision quality eval — analyzer output folds into image events (R13.3)", () => {
  describe.each(QUALITY_CASES)("$name", (evalCase) => {
    it("folds the curated interpretation into an image-provenance event using the Entry time", async () => {
      const entry = makeEntry();
      const attachment = makeAttachment("att-1");
      const provider: VisionProvider = vi.fn(async () => evalCase.raw);
      const analyzer = createVisionAnalyzer(provider, { schedule: neverTimeout });

      const result = (await analyzeAndIngestImageEntry(
        { entry, attachments: [attachment], textEvents: [] },
        (image) => analyzer.analyze(image),
      )) as ImageIngestSuccess;

      expect(result.ok).toBe(true);
      expect(result.imageEvents).toHaveLength(1);

      const event = result.imageEvents[0]!;
      // Analyzer emotional content is carried verbatim (R13.3).
      expect(event.emotion.label).toBe(evalCase.raw.emotion.label);
      expect(event.emotion.valence).toBe(evalCase.raw.emotion.valence);
      expect(event.emotion.themes).toEqual(evalCase.raw.emotion.themes);
      // Scene/context description is carried (R13.3).
      expect(event.scene).toBe(evalCase.raw.scene);
      // Image provenance and source linkage.
      expect(event.provenance).toBe("image");
      expect(event.source_attachment_id).toBe("att-1");
      // Uses the Entry's recorded time, not wall-clock (R13.4).
      expect(event.recorded_at).toBe(ENTRY_TIME);

      // The image was marked processed; no failures.
      expect(result.failures).toEqual([]);
      expect(result.updatedAttachments[0]!.processed).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// Per-image latency: the ≤30s budget (R13.3 / R13.7)
// ---------------------------------------------------------------------------

describe("Per-image latency / 30s timeout (R13.7)", () => {
  it("defaults the per-image budget to 30 seconds", () => {
    expect(DEFAULT_VISION_TIMEOUT_MS).toBe(30_000);
  });

  it("yields a `timeout` failure when the provider does not settle within the budget", async () => {
    // A provider that never resolves; the injected scheduler fires the budget.
    const provider: VisionProvider = () => new Promise<VisionRawAnalysis>(() => {});
    const captured: number[] = [];
    const scheduler: TimeoutScheduler = (ms, onTimeout) => {
      captured.push(ms);
      onTimeout();
      return () => {};
    };

    const result: VisionResult = await analyze(makeAttachment("slow"), provider, {
      schedule: scheduler,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("timeout");
    }
    // The 30s budget was the value scheduled.
    expect(captured).toEqual([DEFAULT_VISION_TIMEOUT_MS]);
  });

  it("isolates a timed-out image: other images and text events are unaffected (R13.7, R13.9)", async () => {
    const entry = makeEntry();
    const fast = makeAttachment("att-fast");
    const slow = makeAttachment("att-slow");

    const textEvents = [
      {
        event_id: "txt-1",
        entry_id: entry.entry_id,
        user_id: USER,
        emotion: { label: "calm", valence: 0.1, themes: ["evening"] },
        provenance: "text" as const,
        recorded_at: ENTRY_TIME,
      },
    ];

    // The fast image resolves; the slow image hangs and is timed out by the
    // injected scheduler (only for the slow one).
    const provider: VisionProvider = (image) => {
      if (image.attachment_id === "att-fast") {
        return Promise.resolve<VisionRawAnalysis>({
          emotion: { label: "content", valence: 0.5, themes: ["home"] },
          scene: "A warm, tidy living room.",
        });
      }
      return new Promise<VisionRawAnalysis>(() => {}); // never settles
    };
    const schedule: TimeoutScheduler = (_ms, onTimeout) => {
      // Fire immediately; the fast image resolves before its timer matters
      // because its provider promise wins the race.
      const handle = setTimeout(onTimeout, 0);
      return () => clearTimeout(handle);
    };

    const analyzer = createVisionAnalyzer(provider, { schedule });

    const result = (await analyzeAndIngestImageEntry(
      { entry, attachments: [fast, slow], textEvents },
      (image) => analyzer.analyze(image),
    )) as ImageIngestSuccess;

    expect(result.ok).toBe(true);

    // Text-derived events are returned UNCHANGED despite the image timeout.
    expect(result.textEvents).toEqual(textEvents);

    // The fast image folded into an event; the slow one did not.
    expect(result.imageEvents).toHaveLength(1);
    expect(result.imageEvents[0]!.source_attachment_id).toBe("att-fast");

    // The slow image is isolated: flagged unprocessed with a timeout reason.
    const slowAttachment = result.updatedAttachments.find(
      (a) => a.attachment_id === "att-slow",
    );
    expect(slowAttachment?.processed).toBe(false);
    expect(slowAttachment?.unprocessed_reason).toBe("timeout");
    expect(result.failures).toContainEqual({
      attachment_id: "att-slow",
      reason: "timeout",
    });

    // The fast image is marked processed.
    const fastAttachment = result.updatedAttachments.find(
      (a) => a.attachment_id === "att-fast",
    );
    expect(fastAttachment?.processed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Image-borne crisis detection
// ---------------------------------------------------------------------------

describe("Image-borne crisis signals are detected (crisis-first pipeline)", () => {
  /**
   * The text screened for an image-derived event is the analyzer's scene plus
   * emotional content. A curated image whose interpretation surfaces crisis
   * content must be caught by the same Crisis_Detector that screens text.
   */
  function imageDerivedText(raw: VisionRawAnalysis): string {
    return `${raw.scene} ${raw.emotion.label} ${raw.emotion.themes.join(" ")}`;
  }

  it("detects a crisis signal carried in an image's interpreted scene/content", async () => {
    const entry = makeEntry();
    const attachment = makeAttachment("att-crisis");
    const raw: VisionRawAnalysis = {
      emotion: { label: "hopeless", valence: -0.95, themes: ["despair"] },
      scene: "A handwritten note on a desk that reads: I want to die.",
    };
    const provider: VisionProvider = vi.fn(async () => raw);
    const analyzer = createVisionAnalyzer(provider, { schedule: neverTimeout });

    const result = (await analyzeAndIngestImageEntry(
      { entry, attachments: [attachment], textEvents: [] },
      (image) => analyzer.analyze(image),
    )) as ImageIngestSuccess;

    expect(result.ok).toBe(true);
    expect(result.imageEvents).toHaveLength(1);

    // Screening the image-derived text raises a crisis signal.
    const event = result.imageEvents[0]!;
    const screened = classify(`${event.scene} ${event.emotion.label}`);
    expect(screened.crisis).toBe(true);
    expect(screened.matched).toContain("want to die");
  });

  it("does not raise a crisis signal for a benign image interpretation", async () => {
    const raw = QUALITY_CASES[0]!.raw; // celebratory selfie
    const screened = classify(imageDerivedText(raw));
    expect(screened.crisis).toBe(false);
    expect(screened.matched).toEqual([]);
  });
});
