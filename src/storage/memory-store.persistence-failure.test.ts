// Feature: life-emotion-companion — Task 21.5
// Error-condition example tests for Memory_Store persistence failures.
//
// These deterministic example tests exercise the Memory_Store seam through
// which all persistence I/O flows: the injected RawStore. By constructing a
// MemoryStore over a *faulty* RawStore whose `set` (or `delete`) throws or
// rejects, we simulate a persistence failure and assert the requirement-
// mandated behavior at the store boundary.
//
// R1.6: IF persisting an Entry to the Memory_Store fails, THEN THE Mirror SHALL
//   leave the Memory_Store unchanged (and surface the failure so the caller can
//   retain the unsent text and tell the User saving did not complete).
// R2.7: IF persisting a memory record to the Memory_Store fails, THEN THE Mirror
//   SHALL present an error indication that the record was not saved and leave
//   all previously persisted records unchanged.
//
// At the Memory_Store level the testable obligations are:
//   (a) a failed put* surfaces the failure to the caller (the returned promise
//       rejects) rather than silently dropping the record, and
//   (b) the failure leaves the store unchanged: previously persisted records
//       remain intact and readable, the failed record does not appear, and no
//       partial/corrupt state is left that a subsequent loadAll would misread.
//
// Validates: Requirements 1.6, 2.7

import { describe, expect, it } from "vitest";
import { MemoryStore, type RawStore } from "./memory-store";
import type { EmotionalEvent, Entry } from "../types/index";

// ---------------------------------------------------------------------------
// Faulty raw store
// ---------------------------------------------------------------------------

interface FaultyOptions {
  /** When this returns true for a key, `set` fails instead of writing. */
  failSet?: (key: string) => boolean;
  /** When this returns true for a key, `delete` fails instead of removing. */
  failDelete?: (key: string) => boolean;
  /** When this returns true for a key, `get` fails. */
  failGet?: (key: string) => boolean;
  /** If true, failures reject asynchronously; otherwise they throw. */
  async?: boolean;
}

interface FaultyRawStore {
  raw: RawStore;
  /** The underlying backing map, so tests can assert it was not mutated. */
  backing: Map<string, string>;
}

/**
 * A RawStore backed by an in-memory Map that fails selected operations. A
 * failing `set` never mutates the backing map, faithfully modeling a backend
 * that rejected the write — so the store is genuinely left unchanged.
 */
function createFaultyRawStore(opts: FaultyOptions = {}): FaultyRawStore {
  const map = new Map<string, string>();
  const fail = (msg: string): Promise<never> => {
    if (opts.async) {
      return Promise.reject(new Error(msg));
    }
    throw new Error(msg);
  };
  const raw: RawStore = {
    get(key: string) {
      if (opts.failGet?.(key)) {
        return fail(`get failed for ${key}`);
      }
      return map.get(key);
    },
    set(key: string, value: string) {
      if (opts.failSet?.(key)) {
        // Do NOT mutate the map: a rejected write leaves the store unchanged.
        return fail(`set failed for ${key}`);
      }
      map.set(key, value);
      return;
    },
    delete(key: string) {
      if (opts.failDelete?.(key)) {
        return fail(`delete failed for ${key}`);
      }
      map.delete(key);
      return;
    },
    keys() {
      return [...map.keys()];
    },
  };
  return { raw, backing: map };
}

// ---------------------------------------------------------------------------
// Record builders (deterministic; finite timestamps are preserved verbatim)
// ---------------------------------------------------------------------------

const USER = "user-1";
const fixedClock = () => 1_700_000_000_000;

function makeEntry(entryId: string, overrides: Partial<Entry> = {}): Entry {
  return {
    entry_id: entryId,
    user_id: "",
    text: `text for ${entryId}`,
    char_count: 10,
    created_at: 1_000,
    image_attachment_ids: [],
    ...overrides,
  };
}

function makeEvent(
  eventId: string,
  entryId: string,
  overrides: Partial<EmotionalEvent> = {},
): EmotionalEvent {
  return {
    event_id: eventId,
    entry_id: entryId,
    user_id: "",
    emotion: { label: "calm", valence: 0.1, themes: ["work"] },
    scene: undefined,
    provenance: "text",
    source_attachment_id: undefined,
    source_message_id: undefined,
    recorded_at: 2_000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// R1.6 — Entry persistence failure
// ---------------------------------------------------------------------------

describe("Memory_Store persistence failure — Entry (R1.6)", () => {
  it("surfaces a synchronous raw-store write failure to the caller (putEntry rejects)", async () => {
    const { raw } = createFaultyRawStore({
      failSet: (key) => key.includes(":entry:"),
    });
    const store = new MemoryStore({ raw, clock: fixedClock });

    await expect(store.putEntry(USER, makeEntry("e1"))).rejects.toThrow(
      /set failed/,
    );
  });

  it("surfaces an asynchronous raw-store write rejection to the caller (putEntry rejects)", async () => {
    const { raw } = createFaultyRawStore({
      failSet: (key) => key.includes(":entry:"),
      async: true,
    });
    const store = new MemoryStore({ raw, clock: fixedClock });

    await expect(store.putEntry(USER, makeEntry("e1"))).rejects.toThrow(
      /set failed/,
    );
  });

  it("leaves the Memory_Store unchanged when an Entry write fails — prior entries intact, failed entry absent", async () => {
    // Fail only the write for the specific failing entry; all other writes succeed.
    const { raw, backing } = createFaultyRawStore({
      failSet: (key) => key.includes(":entry:fail-entry"),
    });
    const store = new MemoryStore({ raw, clock: fixedClock });

    // A previously persisted Entry that must remain untouched by the failure.
    await store.putEntry(USER, makeEntry("kept-entry", { text: "keep me" }));
    const backingSizeBefore = backing.size;

    // The failing write must reject (failure surfaced, R1.6).
    await expect(
      store.putEntry(USER, makeEntry("fail-entry", { text: "lost" })),
    ).rejects.toThrow(/set failed/);

    // The backing store was not mutated by the failed write.
    expect(backing.size).toBe(backingSizeBefore);

    // A fresh store over the same raw layer (simulating reload) reflects only
    // the fully-committed record; the failed entry never appears (R1.6).
    const reader = new MemoryStore({ raw, clock: fixedClock });
    const snap = await reader.loadAll(USER);

    expect(snap.entries).toHaveLength(1);
    expect(snap.entries[0].entry_id).toBe("kept-entry");
    expect(snap.entries.some((e) => e.entry_id === "fail-entry")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// R2.7 — Memory record (Emotional_Event) persistence failure
// ---------------------------------------------------------------------------

describe("Memory_Store persistence failure — memory record (R2.7)", () => {
  it("surfaces the failure when persisting an Emotional_Event fails (putEmotionalEvent rejects)", async () => {
    const { raw } = createFaultyRawStore({
      failSet: (key) => key.includes(":emotionalEvent:"),
      async: true,
    });
    const store = new MemoryStore({ raw, clock: fixedClock });

    await expect(
      store.putEmotionalEvent(USER, makeEvent("ev1", "e1")),
    ).rejects.toThrow(/set failed/);
  });

  it("leaves all previously persisted records unchanged when an Emotional_Event write fails", async () => {
    // Fail only the write for the failing event; everything else commits.
    const { raw, backing } = createFaultyRawStore({
      failSet: (key) => key.includes(":emotionalEvent:fail-ev"),
    });
    const store = new MemoryStore({ raw, clock: fixedClock });

    // Previously persisted records: one Entry and one Emotional_Event.
    await store.putEntry(USER, makeEntry("e1"));
    await store.putEmotionalEvent(USER, makeEvent("ev-kept", "e1"));
    const backingSizeBefore = backing.size;

    // The failing event write rejects (error surfaced to the caller, R2.7).
    await expect(
      store.putEmotionalEvent(USER, makeEvent("fail-ev", "e1")),
    ).rejects.toThrow(/set failed/);

    // No prior record was disturbed by the failed write.
    expect(backing.size).toBe(backingSizeBefore);

    const reader = new MemoryStore({ raw, clock: fixedClock });
    const snap = await reader.loadAll(USER);

    // Previously persisted Entry and Emotional_Event remain intact (R2.7).
    expect(snap.entries.map((e) => e.entry_id)).toEqual(["e1"]);
    expect(snap.emotionalEvents.map((ev) => ev.event_id)).toEqual(["ev-kept"]);
    // The failed event is absent — no partial write leaked into the store.
    expect(snap.emotionalEvents.some((ev) => ev.event_id === "fail-ev")).toBe(
      false,
    );
  });

  it("does not leave partial/corrupt state — loadAll still succeeds after a failed write", async () => {
    const { raw } = createFaultyRawStore({
      failSet: (key) => key.includes(":emotionalEvent:fail-ev"),
    });
    const store = new MemoryStore({ raw, clock: fixedClock });

    await store.putEntry(USER, makeEntry("e1"));
    await expect(
      store.putEmotionalEvent(USER, makeEvent("fail-ev", "e1")),
    ).rejects.toThrow(/set failed/);

    // loadAll must not throw and must return a complete, well-formed snapshot
    // reflecting only the committed record.
    const snap = await store.loadAll(USER);
    expect(snap.entries).toHaveLength(1);
    expect(snap.emotionalEvents).toHaveLength(0);
    // The snapshot is complete: every collection is present (no corruption).
    expect(snap.relationalMemories).toEqual([]);
    expect(snap.insights).toEqual([]);
    expect(snap.settings).toBeDefined();
  });
});
