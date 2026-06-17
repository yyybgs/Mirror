// Feature: life-emotion-companion, Property 38: Import partial-commit persists successes and reports accurate counts
//
// Property 38: For any Chat_Import (here a JSON file) that mixes TIMED messages
// (carrying a finite numeric timestamp) with UNTIMED messages (no timestamp at
// all), with at least one timed message and a per-import volume well under the
// caps, `orchestrateImport` performs a PARTIAL COMMIT and reports accurate,
// reconciled counts (R14.9):
//   (a) it succeeds (result.ok === true);
//   (b) result.imported === the number of distinct timed messages that produced
//       events, and result.skipped === recognized messages - imported;
//   (c) imported + skipped === total recognized messages (count reconciliation);
//   (d) the store receives one putEmotionalEvent per derived event, one
//       putRelationalMemory per derived relation, and exactly one putImportBatch
//       whose imported_count/skipped_count match result.imported/result.skipped;
//   (e) only the successes are committed — no event is persisted for an untimed
//       message (every stored event maps back to a timed message).
//
// Validates: Requirements 14.9

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { orchestrateImport, type ImportStore } from "./import-orchestrator";
import { detectFormat, normalize, type ImportInput } from "./import-adapter";
import type { ImportEmotionExtractor } from "./import-derivation";
import { createState } from "@/cost/cost-governor";
import { normalizePersonKey } from "@/memory/relational-resolver";
import type {
  EmotionalEvent,
  ImportBatch,
  RelationalMemory,
} from "@/types/index";

/** Account owner the imported records are bound to. */
const USER_ID = "user-1";

/**
 * Small participant pool — "You" stands in for the User's own messages, the
 * rest are other Import_Participants; all map to distinct normalized keys.
 */
const SENDER_POOL = ["You", "Alice", "Bob", "Carol", "Dana"] as const;

/** Stub emotional-content extractor: exactly one emotion per message. */
const extractor: ImportEmotionExtractor = (message) => [
  { label: "reflective", valence: 0, themes: [`with:${normalizePersonKey(message.sender)}`] },
];

/** A record spec prior to JSON serialization. `timed` decides if it carries a timestamp. */
interface RecordSpec {
  sender: string;
  timed: boolean;
  timestamp: number;
  content: string;
}

const recordSpec: fc.Arbitrary<RecordSpec> = fc.record({
  sender: fc.constantFrom(...SENDER_POOL),
  timed: fc.boolean(),
  timestamp: fc.integer({ min: 0, max: 4_000_000_000_000 }),
  content: fc.string(),
});

/** Serialize specs into a JSON Chat_Import; untimed specs omit the timestamp key. */
function toJsonContent(specs: RecordSpec[]): string {
  const records = specs.map((spec) =>
    spec.timed
      ? { sender: spec.sender, timestamp: spec.timestamp, content: spec.content }
      : { sender: spec.sender, content: spec.content },
  );
  return JSON.stringify(records);
}

/** A recording ImportStore spy capturing every committed write. */
function makeSpyStore() {
  const events: EmotionalEvent[] = [];
  const relations: RelationalMemory[] = [];
  const batches: ImportBatch[] = [];
  const store: ImportStore = {
    putEmotionalEvent(_userId, event) {
      events.push(event);
    },
    putRelationalMemory(_userId, relation) {
      relations.push(relation);
    },
    putImportBatch(_userId, batch) {
      batches.push(batch);
    },
  };
  return { store, events, relations, batches };
}

/** A timestamp is "timed" iff it is a finite number (mirrors the skip rule, R14.12). */
function isTimed(ts: number | null): ts is number {
  return ts !== null && Number.isFinite(ts);
}

describe("Property 38: Import partial-commit persists successes and reports accurate counts", () => {
  it("commits only timed successes and reports reconciled imported/skipped counts", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Generate a mix of timed/untimed specs, then guarantee >= 1 timed.
        fc.array(recordSpec, { maxLength: 25 }),
        recordSpec,
        async (specs, guaranteed) => {
          const allSpecs = [{ ...guaranteed, timed: true }, ...specs];
          const content = toJsonContent(allSpecs);
          const input: ImportInput = {
            filename: "chat.json",
            rawBytes: content.length,
            content,
          };

          // Oracle: normalize independently to learn the recognized messages and
          // which of them are timed (the partial-commit successes).
          const format = detectFormat(input);
          expect(format).toBe("json");
          const messages = normalize(input);
          const timed = messages.filter((m) => isTimed(m.original_timestamp));
          const totalRecognized = messages.length;
          const expectedImported = timed.length; // one event per timed message
          const expectedSkipped = totalRecognized - expectedImported;
          const timedIds = new Set(timed.map((m) => m.message_id));
          const distinctParticipants = new Set(
            timed.map((m) => normalizePersonKey(m.sender)),
          ).size;

          const { store, events, relations, batches } = makeSpyStore();
          const { result } = await orchestrateImport(input, {
            userId: USER_ID,
            store,
            cost: createState(),
            extractor,
            newBatchId: () => "batch-1",
            now: () => 1_700_000_000_000,
          });

          // (a) The import succeeds (partial commit, not a rejection).
          expect(result.ok).toBe(true);
          if (!result.ok) return; // narrow the union for the assertions below

          // (b) Counts: imported = distinct timed messages with events; skipped
          //     = recognized - imported.
          expect(result.imported).toBe(expectedImported);
          expect(result.skipped).toBe(expectedSkipped);

          // (c) Count reconciliation: imported + skipped == total recognized.
          expect(result.imported + result.skipped).toBe(totalRecognized);

          // (d) Store received one event per derived event (one per timed
          //     message here), one relation per distinct participant, and exactly
          //     one batch whose counts match the result.
          expect(events.length).toBe(expectedImported);
          expect(relations.length).toBe(distinctParticipants);
          expect(batches.length).toBe(1);
          expect(batches[0].imported_count).toBe(result.imported);
          expect(batches[0].skipped_count).toBe(result.skipped);
          expect(batches[0]).toEqual(result.batch);

          // (e) Only the successes were committed: every stored event is an
          //     import-provenance event mapping back to a TIMED message, with a
          //     finite original timestamp — never an untimed message.
          for (const event of events) {
            expect(event.provenance).toBe("import");
            expect(Number.isFinite(event.recorded_at)).toBe(true);
            expect(timedIds.has(event.source_message_id ?? "")).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
