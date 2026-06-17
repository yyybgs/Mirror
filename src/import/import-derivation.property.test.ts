// Feature: life-emotion-companion, Property 37: Imported events use original timestamps, include both parties, and skip-and-count untimed messages
//
// Property 37: For any set of normalized chat messages — mixing messages that
// carry a valid numeric ORIGINAL timestamp with messages whose timestamp is
// missing or unparseable (null / non-finite), and whose senders are drawn from
// a small pool including the User and other participants — `deriveImportEvents`
// (with an injected extractor that always reports at least one emotion):
//   1. stamps every derived event's `recorded_at` with its source message's
//      ORIGINAL timestamp, never the import time, and marks it `provenance:
//      "import"` (R14.3);
//   2. produces NO event for a message with a null/unparseable timestamp and
//      increments `skipped` by exactly the count of such messages (R14.12);
//   3. creates/updates one Relational_Memory per distinct participant among the
//      timestamped messages — the User's own messages and others' alike — with
//      no duplicate `person_key` in the result (R14.4).
//
// Validates: Requirements 14.3, 14.4, 14.12

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  deriveImportEvents,
  type ImportEmotionExtractor,
} from "./import-derivation";
import { normalizePersonKey } from "@/memory/relational-resolver";
import type { UnifiedMessage } from "@/types/index";

/** Account owner the derived records are bound to. */
const USER_ID = "user-1";

/**
 * Small sender pool. "You" stands in for the User's own messages; the rest are
 * other Import_Participants. R14.4 requires every participant — User and
 * others — to be included in the analysis, so the pool deliberately mixes them.
 */
const SENDER_POOL = ["You", "Alice", "Bob", "Carol", "Dana"] as const;

/** A finite numeric original timestamp: a successfully timed message (R14.1). */
const validTimestamp: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4_000_000_000_000 });

/**
 * A missing/unparseable original timestamp: null or a non-finite number. Each
 * such value triggers the skip-and-count path (R14.12).
 */
const untimed: fc.Arbitrary<number | null> = fc.constantFrom<number | null>(
  null,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
);

/** A message spec prior to id assignment; `original_timestamp` may be timed or untimed. */
interface MessageSpec {
  sender: string;
  original_timestamp: number | null;
  message_type: string;
  content: string;
}

/** Generator for one message spec mixing timed and untimed messages. */
const messageSpec: fc.Arbitrary<MessageSpec> = fc.record({
  sender: fc.constantFrom(...SENDER_POOL),
  original_timestamp: fc.oneof(validTimestamp, untimed),
  message_type: fc.constantFrom("text", "image", "system"),
  content: fc.string(),
});

/** Assign each spec a unique message_id (by position) to form Unified_Messages. */
function toMessages(specs: MessageSpec[]): UnifiedMessage[] {
  return specs.map((spec, i) => ({
    message_id: `m${i}`,
    sender: spec.sender,
    original_timestamp: spec.original_timestamp,
    message_type: spec.message_type,
    content: spec.content,
  }));
}

/** Stub extractor: always reports at least one emotion (with a sender-derived theme). */
const extractor: ImportEmotionExtractor = (message) => [
  { label: "reflective", valence: 0, themes: [`with:${normalizePersonKey(message.sender)}`] },
];

/** A timestamp is "timed" iff it is a finite number (mirrors the skip rule, R14.12). */
function isTimed(ts: number | null): ts is number {
  return ts !== null && Number.isFinite(ts);
}

describe("Property 37: Imported events use original timestamps, include both parties, and skip untimed messages", () => {
  it("stamps original timestamps, skips-and-counts untimed messages, and covers every participant", () => {
    fc.assert(
      fc.property(fc.array(messageSpec, { maxLength: 30 }), (specs) => {
        const messages = toMessages(specs);
        const { events, relationalMemories, skipped } = deriveImportEvents(
          { userId: USER_ID, messages },
          extractor,
        );

        const byId = new Map(messages.map((m) => [m.message_id, m]));
        const timedMessages = messages.filter((m) => isTimed(m.original_timestamp));
        const untimedMessages = messages.filter((m) => !isTimed(m.original_timestamp));

        // (1) Every derived event uses its source message's ORIGINAL timestamp
        //     and is import-provenance (R14.3).
        for (const event of events) {
          expect(event.provenance).toBe("import");
          const source = byId.get(event.source_message_id ?? "");
          expect(source).toBeDefined();
          expect(event.recorded_at).toBe(source!.original_timestamp);
          // import events are bound to the account, not to an Entry.
          expect(event.user_id).toBe(USER_ID);
        }

        // (2) Untimed messages produce no events and are counted exactly (R14.12).
        expect(skipped).toBe(untimedMessages.length);
        const untimedIds = new Set(untimedMessages.map((m) => m.message_id));
        for (const event of events) {
          expect(untimedIds.has(event.source_message_id ?? "")).toBe(false);
        }
        // Each timed message yields at least one event (extractor reports >=1).
        const eventSourceIds = new Set(events.map((e) => e.source_message_id));
        for (const message of timedMessages) {
          expect(eventSourceIds.has(message.message_id)).toBe(true);
        }

        // (3) Every distinct participant among timed messages — User and others
        //     alike — has a Relational_Memory, with no duplicate person_key (R14.4).
        const expectedKeys = new Set(
          timedMessages.map((m) => normalizePersonKey(m.sender)),
        );
        const resultKeys = relationalMemories.map((r) => r.person_key);
        // No duplicate person_key in the result.
        expect(new Set(resultKeys).size).toBe(resultKeys.length);
        // The relational set covers exactly the distinct timed participants.
        expect(new Set(resultKeys)).toEqual(expectedKeys);
      }),
      { numRuns: 100 },
    );
  });

  it("example: timed messages from the User and another person both yield relational memories", () => {
    const messages: UnifiedMessage[] = [
      { message_id: "a", sender: "You", original_timestamp: 1000, message_type: "text", content: "hi" },
      { message_id: "b", sender: "Alice", original_timestamp: 2000, message_type: "text", content: "hey" },
    ];
    const { events, relationalMemories, skipped } = deriveImportEvents(
      { userId: USER_ID, messages },
      extractor,
    );

    expect(skipped).toBe(0);
    expect(events).toHaveLength(2);
    expect(events[0].recorded_at).toBe(1000);
    expect(events[1].recorded_at).toBe(2000);
    expect(new Set(relationalMemories.map((r) => r.person_key))).toEqual(
      new Set(["you", "alice"]),
    );
  });

  it("example: a null and a non-finite timestamp are both skipped and counted, with no events", () => {
    const messages: UnifiedMessage[] = [
      { message_id: "a", sender: "You", original_timestamp: null, message_type: "text", content: "x" },
      { message_id: "b", sender: "Bob", original_timestamp: Number.NaN, message_type: "text", content: "y" },
      { message_id: "c", sender: "Carol", original_timestamp: 5000, message_type: "text", content: "z" },
    ];
    const { events, relationalMemories, skipped } = deriveImportEvents(
      { userId: USER_ID, messages },
      extractor,
    );

    expect(skipped).toBe(2);
    expect(events).toHaveLength(1);
    expect(events[0].source_message_id).toBe("c");
    expect(events[0].recorded_at).toBe(5000);
    expect(relationalMemories.map((r) => r.person_key)).toEqual(["carol"]);
  });
});
