// Feature: life-emotion-companion, Property 36: Imports are rejected for unsupported, empty, over-cap, and all-failed inputs without mutation
//
// Property 36: For each of the four unrecoverable Chat_Import cases —
//   - unsupported/unrecognized format (R14.2),
//   - a recognized container that normalizes to zero messages (R14.13),
//   - an input that exceeds the per-import volume caps (R14.6), and
//   - a recognized import in which every message fails/skips so nothing would
//     be imported (R14.14),
// `orchestrateImport` returns `{ ok: false }` with the matching `reason`, and
// the Memory_Store is left UNCHANGED: the injected ImportStore receives ZERO
// `putEmotionalEvent` / `putRelationalMemory` / `putImportBatch` calls, and the
// returned Cost_Governor state is the input state, untouched.
//
// Validates: Requirements 14.2, 14.6, 14.13, 14.14

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  orchestrateImport,
  type ImportOrchestratorDeps,
  type ImportStore,
} from "./import-orchestrator";
import type { ImportInput } from "./import-adapter";
import type { ImportEmotionExtractor } from "./import-derivation";
import { MAX_IMPORT_BYTES } from "./import-volume-validator";
import { createState, type CostGovernorState } from "@/cost/cost-governor";

// ---------------------------------------------------------------------------
// Spy ImportStore — records every persistence call so a rejection can be proven
// to leave the store completely untouched (R14.2, R14.6, R14.13, R14.14).
// ---------------------------------------------------------------------------

interface PutCall {
  method: "putEmotionalEvent" | "putRelationalMemory" | "putImportBatch";
  userId: string;
  payload: unknown;
}

function createSpyStore(): { store: ImportStore; calls: PutCall[] } {
  const calls: PutCall[] = [];
  const store: ImportStore = {
    putEmotionalEvent(userId, event) {
      calls.push({ method: "putEmotionalEvent", userId, payload: event });
    },
    putRelationalMemory(userId, relation) {
      calls.push({ method: "putRelationalMemory", userId, payload: relation });
    },
    putImportBatch(userId, batch) {
      calls.push({ method: "putImportBatch", userId, payload: batch });
    },
  };
  return { store, calls };
}

/** A neutral stubbed extractor; rejection paths never reach derivation-with-events. */
const stubExtractor: ImportEmotionExtractor = () => [
  { label: "neutral", valence: 0, themes: [] },
];

/** Build deps with a fresh spy store and Cost_Governor state for one run. */
function makeDeps(): {
  deps: ImportOrchestratorDeps;
  calls: PutCall[];
  cost: CostGovernorState;
} {
  const { store, calls } = createSpyStore();
  const cost = createState();
  const deps: ImportOrchestratorDeps = {
    userId: "user-1",
    store,
    cost,
    extractor: stubExtractor,
    newBatchId: () => "batch-1",
    now: () => 0,
  };
  return { deps, calls, cost };
}

/**
 * Drive one import and assert the whole-import rejection contract: ok === false
 * with the expected reason, a non-empty message, the store untouched (zero put
 * calls), and the Cost_Governor state returned unchanged (same reference).
 */
async function expectRejectedWithoutMutation(
  input: ImportInput,
  expectedReason: "unsupported_format" | "no_recognizable" | "over_cap" | "none_imported",
): Promise<void> {
  const { deps, calls, cost } = makeDeps();

  const outcome = await orchestrateImport(input, deps);

  expect(outcome.result.ok).toBe(false);
  if (outcome.result.ok === false) {
    expect(outcome.result.reason).toBe(expectedReason);
    expect(typeof outcome.result.message).toBe("string");
    expect(outcome.result.message.length).toBeGreaterThan(0);
  }

  // Store unchanged: not a single persistence call was made.
  expect(calls).toHaveLength(0);

  // Cost_Governor state returned untouched (identity + empty ledger preserved).
  expect(outcome.cost).toBe(cost);
  expect(outcome.cost.ledger).toEqual(cost.ledger);
}

// ---------------------------------------------------------------------------
// Generators for each rejection shape
// ---------------------------------------------------------------------------

/**
 * Content that no adapter recognizes: only letters/digits/spaces, so it has no
 * `[`/`{` (not JSON), no `,` header (not CSV), no `<tag>` (not HTML), and no
 * `sender: content` colon (not TXT). Constrained to a non-blank string.
 */
const unrecognizableContent: fc.Arbitrary<string> = fc
  .string()
  .map((s) => s.replace(/[^a-zA-Z0-9 ]/g, ""))
  .filter((s) => s.trim() !== "");

/** JSON array of objects whose keys are NOT recognized chat fields → 0 messages. */
const nonChatJson: fc.Arbitrary<string> = fc
  .array(fc.integer(), { minLength: 0, maxLength: 30 })
  .map((ns) => JSON.stringify(ns.map((n) => ({ note: n, value: n }))));

/** rawBytes strictly above the 25MB per-import cap (R14.6). */
const overCapBytes: fc.Arbitrary<number> = fc.integer({
  min: MAX_IMPORT_BYTES + 1,
  max: MAX_IMPORT_BYTES * 8,
});

/** A safe field string for JSON serialization (letters/digits/spaces, non-blank). */
const safeField: fc.Arbitrary<string> = fc
  .string()
  .map((s) => s.replace(/[^a-zA-Z0-9 ]/g, ""))
  .filter((s) => s.trim() !== "");

/** Recognizable JSON messages that carry NO timestamp → all skipped on derive. */
const untimedJson: fc.Arbitrary<string> = fc
  .array(fc.record({ sender: safeField, content: safeField }), {
    minLength: 1,
    maxLength: 25,
  })
  .map((records) => JSON.stringify(records));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Property 36: Imports are rejected for unsupported/empty/over-cap/all-failed inputs without mutation", () => {
  it("unsupported_format: unrecognizable content is rejected, store untouched", async () => {
    await fc.assert(
      fc.asyncProperty(unrecognizableContent, async (content) => {
        const input: ImportInput = {
          filename: "notes.bin",
          rawBytes: content.length,
          content,
        };
        await expectRejectedWithoutMutation(input, "unsupported_format");
      }),
      { numRuns: 100 },
    );
  });

  it("no_recognizable: a recognized JSON container with zero usable records is rejected, store untouched", async () => {
    await fc.assert(
      fc.asyncProperty(nonChatJson, async (content) => {
        const input: ImportInput = {
          filename: "chat.json",
          rawBytes: content.length,
          content,
        };
        await expectRejectedWithoutMutation(input, "no_recognizable");
      }),
      { numRuns: 100 },
    );
  });

  it("over_cap: a small valid import whose rawBytes exceed the size cap is rejected, store untouched", async () => {
    const content = JSON.stringify([{ sender: "A", timestamp: 1000, content: "hi" }]);
    await fc.assert(
      fc.asyncProperty(overCapBytes, async (rawBytes) => {
        const input: ImportInput = { filename: "chat.json", rawBytes, content };
        await expectRejectedWithoutMutation(input, "over_cap");
      }),
      { numRuns: 100 },
    );
  });

  it("none_imported: recognized messages that are all untimed yield no events and are rejected, store untouched", async () => {
    await fc.assert(
      fc.asyncProperty(untimedJson, async (content) => {
        const input: ImportInput = {
          filename: "chat.json",
          rawBytes: content.length,
          content,
        };
        await expectRejectedWithoutMutation(input, "none_imported");
      }),
      { numRuns: 100 },
    );
  });

  // ---- Fixed example-style cases for each rejection shape -----------------

  it("example — unsupported_format: free-form prose with no chat structure", async () => {
    await expectRejectedWithoutMutation(
      { filename: "readme.bin", rawBytes: 40, content: "this is just some plain prose nothing here" },
      "unsupported_format",
    );
  });

  it("example — no_recognizable: an empty JSON array", async () => {
    await expectRejectedWithoutMutation(
      { filename: "chat.json", rawBytes: 2, content: "[]" },
      "no_recognizable",
    );
  });

  it("example — over_cap: rawBytes one byte above the 25MB cap", async () => {
    const content = JSON.stringify([{ sender: "A", timestamp: 1000, content: "hi" }]);
    await expectRejectedWithoutMutation(
      { filename: "chat.json", rawBytes: MAX_IMPORT_BYTES + 1, content },
      "over_cap",
    );
  });

  it("example — none_imported: recognized messages all missing timestamps", async () => {
    const content = JSON.stringify([
      { sender: "Alice", content: "hello" },
      { sender: "Bob", content: "hi back" },
    ]);
    await expectRejectedWithoutMutation(
      { filename: "chat.json", rawBytes: content.length, content },
      "none_imported",
    );
  });
});
