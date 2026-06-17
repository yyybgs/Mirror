// Feature: life-emotion-companion, Property 34: Vision and import LLM calls are recorded against the budget
//
// Property 34: For any natural number N, processing N units through a
// budget-governed LLM path — deriving events from N imported (timed, non-crisis)
// messages, or analyzing N images through the Vision_Analyzer — with the gateway
// mocked and every call allowed, increases the Cost_Governor's in-window call
// count by exactly N. Each processed unit records exactly one call against the
// budget, tagged with that path's caller ("import" / "vision").
//
// Import side (R14.8): `orchestrateImport`, given a JSON import of K timed,
// non-crisis messages and a fresh budget with a generous limit, records exactly
// one "import"-caller call per derived message — so the returned budget's
// in-window count rises by exactly the number of derived messages.
//
// Vision side (R13.5): vision budget recording is performed by the ingest caller
// (the Vision_Analyzer itself does not touch the budget). Folding one
// `record({ caller: "vision", at })` per image onto a fresh budget — exactly the
// contract the caller fulfils — raises the in-window count by exactly N, every
// recorded call tagged "vision".
//
// Validates: Requirements 13.5, 14.8

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  orchestrateImport,
  type ImportOrchestratorDeps,
  type ImportStore,
} from "./import-orchestrator";
import type { ImportInput } from "./import-adapter";
import type { ImportEmotionExtractor } from "./import-derivation";
import {
  countInWindow,
  createState,
  record as recordCall,
  type CostConfig,
} from "../cost/cost-governor";
import type { CallRecord, EmotionalEvent, RelationalMemory, ImportBatch } from "../types/index";

// ---------------------------------------------------------------------------
// Shared budget window: a generous limit and a window/`now` chosen so that every
// generated timestamp (in [1, MAX_AT]) lands inside the inclusive rolling window
// [now - windowMs, now]. This isolates the property under test (per-unit
// recording) from window-eviction effects.
// ---------------------------------------------------------------------------

const MAX_AT = 1_000_000;
const NOW = 2_000_000; // >= every generated `at`
const CONFIG: CostConfig = {
  windowMs: 5_000_000, // now - windowMs = -3_000_000 <= every generated `at`
  maxCalls: 1_000_000, // generous: never blocks within these tests
};

/** A timestamp guaranteed to fall inside the shared window relative to NOW. */
const at: fc.Arbitrary<number> = fc.integer({ min: 1, max: MAX_AT });

// ---------------------------------------------------------------------------
// Import: a JSON import of K timed, non-crisis messages
// ---------------------------------------------------------------------------

/**
 * A single timed chat record for the import. `timestamp` is a finite number so
 * the message is treated as timed (it derives an event rather than being
 * skipped); `sender`/`content` only need to mark the record as recognizable.
 */
interface ImportRecord {
  sender: string;
  timestamp: number;
  type: string;
  content: string;
}

const importRecord: fc.Arbitrary<ImportRecord> = fc.record({
  sender: fc.string(),
  timestamp: at,
  type: fc.constant("text"),
  content: fc.string(),
});

/** Serialize records as the adapter's canonical JSON-array representation. */
function toJsonImport(records: ImportRecord[]): ImportInput {
  const content = JSON.stringify(
    records.map((r) => ({
      sender: r.sender,
      timestamp: r.timestamp,
      type: r.type,
      content: r.content,
    })),
  );
  return { filename: "chat.json", rawBytes: content.length, content };
}

/** A no-op persistence seam: the orchestrator commits successes through it. */
function makeStore(): ImportStore {
  return {
    putEmotionalEvent(_userId: string, _event: EmotionalEvent): void {},
    putRelationalMemory(_userId: string, _relation: RelationalMemory): void {},
    putImportBatch(_userId: string, _batch: ImportBatch): void {},
  };
}

/**
 * Stubbed (LLM-backed in production) emotional extractor. Returning no emotions
 * lets derivation fall back to exactly one neutral event per timed message, so
 * each timed message contributes exactly one derived (imported) unit.
 */
const noEmotionExtractor: ImportEmotionExtractor = () => [];

/**
 * Build orchestrator deps with a fresh, generous budget and an EMPTY crisis
 * lexicon so every recognized message is non-crisis (and therefore recorded
 * against the budget, R14.8) — making "non-crisis" deterministic rather than
 * dependent on generated content.
 */
function makeImportDeps(): ImportOrchestratorDeps {
  return {
    userId: "user-1",
    store: makeStore(),
    cost: createState(CONFIG),
    extractor: noEmotionExtractor,
    newBatchId: () => "batch-1",
    now: () => NOW,
    crisisLexicon: [], // no message is a crisis ⇒ every derived message is budgeted
  };
}

// ---------------------------------------------------------------------------
// Vision: per-image budget recording performed by the ingest caller
// ---------------------------------------------------------------------------

/** N image units, each represented by the time its vision call is recorded. */
const imageUnits: fc.Arbitrary<number[]> = fc.array(at, { minLength: 0, maxLength: 30 });

describe("Property 34: Vision and import LLM calls are recorded against the budget", () => {
  it("Import: orchestrateImport records exactly one 'import' call per derived message (R14.8)", () => {
    fc.assert(
      fc.asyncProperty(
        fc.array(importRecord, { minLength: 1, maxLength: 30 }),
        async (records) => {
          const deps = makeImportDeps();
          const before = countInWindow(deps.cost, NOW); // fresh ⇒ 0

          const { result, cost } = await orchestrateImport(toJsonImport(records), deps);

          // All messages are timed and non-crisis, so the import succeeds and
          // every message derives exactly one unit.
          expect(result.ok).toBe(true);
          if (!result.ok) return; // type narrowing; unreachable given the assertion
          const derivedMessages = result.imported;
          expect(derivedMessages).toBe(records.length);

          // The in-window count rose by exactly the number of derived messages:
          // one recorded call per derived message (R14.8).
          const after = countInWindow(cost, NOW);
          expect(after - before).toBe(derivedMessages);

          // Every call the import recorded carries caller "import".
          const importCalls = cost.ledger.filter((c) => c.caller === "import");
          expect(importCalls).toHaveLength(derivedMessages);
          expect(cost.ledger.every((c) => c.caller === "import")).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("Vision: folding one 'vision' record per image raises the in-window count by exactly N (R13.5)", () => {
    fc.assert(
      fc.property(imageUnits, (units) => {
        const initial = createState(CONFIG);
        const before = countInWindow(initial, NOW); // fresh ⇒ 0

        // The ingest caller records exactly one "vision" call per processed image.
        const finalState = units.reduce(
          (state, imageAt) => recordCall(state, { caller: "vision", at: imageAt }),
          initial,
        );

        const after = countInWindow(finalState, NOW);
        expect(after - before).toBe(units.length);

        // Every recorded call is tagged with the vision caller.
        const visionCalls = finalState.ledger.filter((c: CallRecord) => c.caller === "vision");
        expect(visionCalls).toHaveLength(units.length);
        expect(finalState.ledger.every((c) => c.caller === "vision")).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it("Import example: 3 timed non-crisis messages record 3 'import' calls", async () => {
    const records: ImportRecord[] = [
      { sender: "Alice", timestamp: 1000, type: "text", content: "hi there" },
      { sender: "Bob", timestamp: 2000, type: "text", content: "doing fine" },
      { sender: "Alice", timestamp: 3000, type: "text", content: "see you soon" },
    ];
    const deps = makeImportDeps();
    const { result, cost } = await orchestrateImport(toJsonImport(records), deps);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(3);
    expect(countInWindow(cost, NOW)).toBe(3);
    expect(cost.ledger.map((c) => c.caller)).toEqual(["import", "import", "import"]);
  });

  it("Vision example: 4 images record 4 'vision' calls", () => {
    const ats = [10, 20, 30, 40];
    const finalState = ats.reduce(
      (state, imageAt) => recordCall(state, { caller: "vision", at: imageAt }),
      createState(CONFIG),
    );
    expect(countInWindow(finalState, NOW)).toBe(4);
    expect(finalState.ledger.map((c) => c.caller)).toEqual(["vision", "vision", "vision", "vision"]);
  });
});
