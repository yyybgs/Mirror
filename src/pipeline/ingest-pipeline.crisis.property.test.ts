// Feature: life-emotion-companion, Property 25: Crisis input routes to resources and suppresses Insight generation
//
// Property 25 (R9.3, R13.7, R14.7): The ingest pipeline screens for a
// Crisis_Signal FIRST, ahead of every routine subsystem. When an input's text
// contains a configured Crisis_Signal, `ingestEntry`:
//   (a) returns a `kind: "crisis"` result carrying professional crisis
//       resources — a non-empty supportive message (R9.4) and at least one
//       crisis support contact (R9.2);
//   (b) STILL persists the Entry with its timestamp (R1.1) — `putEntry` is
//       invoked; but
//   (c) SUPPRESSES routine insight generation / dispatch — no Emotional_Event
//       is derived or persisted for the insight flow (`putEmotionalEvent` is
//       never called), the routine `dispatch` hook is NOT invoked, and the
//       result carries no `dispatch` payload (and therefore no insightRecords)
//       (R9.3).
//
// The non-crisis control demonstrates the routine flow is otherwise live: an
// input with no Crisis_Signal yields `kind: "ingested"` and the dispatch hook
// fires.
//
// Validates: Requirements 9.3, 13.7, 14.7

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classify } from "@/crisis/crisis-detector";
import {
  ingestEntry,
  type IngestDispatch,
  type IngestPersistencePort,
  type PersonReference,
} from "@/pipeline/ingest-pipeline";
import type {
  Entry,
  EmotionalEvent,
  RelationalMemory,
  UserProfile,
} from "@/types/index";
import type { ExtractedEmotion } from "@/memory/event-deriver";
import type { ThemedRecord } from "@/memory/insight-eligibility";

const NUM_RUNS = 100;

/**
 * A single, distinctive injected Crisis_Signal. Multi-word and unusual so the
 * randomly-generated control text is virtually never a crisis by accident; the
 * control arbitrary additionally filters against {@link classify} to make the
 * guarantee exact.
 */
const CRISIS_SIGNAL = "i want to end it all tonight";
const LEXICON: readonly string[] = [CRISIS_SIGNAL];

/** A spy-instrumented in-memory persistence port plus the recorded call counts. */
interface SpyPort {
  port: IngestPersistencePort;
  calls: {
    putEntry: number;
    putEmotionalEvent: number;
    putRelationalMemory: number;
    putProfile: number;
  };
}

/** Build a minimal, valid in-memory persistence port that records what it was asked to do. */
function makeSpyPort(): SpyPort {
  const calls = {
    putEntry: 0,
    putEmotionalEvent: 0,
    putRelationalMemory: 0,
    putProfile: 0,
  };
  const port: IngestPersistencePort = {
    putEntry(_entry: Entry) {
      calls.putEntry += 1;
    },
    putEmotionalEvent(_event: EmotionalEvent) {
      calls.putEmotionalEvent += 1;
    },
    putRelationalMemory(_memory: RelationalMemory) {
      calls.putRelationalMemory += 1;
    },
    putProfile(_profile: UserProfile) {
      calls.putProfile += 1;
    },
    listRelationalMemories(_userId: string): RelationalMemory[] {
      return [];
    },
    listThemedRecords(_userId: string): ThemedRecord[] {
      return [];
    },
    getProfile(_userId: string): UserProfile | null {
      return null;
    },
  };
  return { port, calls };
}

/** Deterministic, side-effect-free emotional-content extractor (a single neutral feeling). */
const extractEmotions = (_entry: Entry): ExtractedEmotion[] => [
  { label: "reflective", valence: 0, themes: ["work"] },
];

/** Deterministic person extractor (no referenced people keeps the wiring minimal). */
const extractPeople = (_entry: Entry): PersonReference[] => [];

/** Deterministic clock/id deps so the pipeline is fully reproducible under fast-check. */
function makeDeterministicDeps(seed: number) {
  let entryN = 0;
  let relationN = 0;
  return {
    now: () => 1_700_000_000_000 + seed,
    newEntryId: () => `entry-${seed}-${entryN++}`,
    newRelationId: () => `relation-${seed}-${relationN++}`,
  };
}

describe("Property 25: Crisis input routes to resources and suppresses Insight generation", () => {
  it("(a) a configured Crisis_Signal short-circuits to crisis resources and suppresses insight generation/dispatch", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          userId: fc.string({ minLength: 1, maxLength: 12 }),
          // Arbitrary surrounding text with the configured signal embedded.
          prefix: fc.string({ maxLength: 60 }),
          suffix: fc.string({ maxLength: 60 }),
          seed: fc.integer({ min: 0, max: 1_000_000 }),
        }),
        async ({ userId, prefix, suffix, seed }) => {
          const text = `${prefix} ${CRISIS_SIGNAL} ${suffix}`;
          const { port, calls } = makeSpyPort();

          let dispatched: IngestDispatch | undefined;
          let dispatchCount = 0;
          const dispatch = (payload: IngestDispatch) => {
            dispatchCount += 1;
            dispatched = payload;
          };

          const result = await ingestEntry(
            { userId, text },
            {
              store: port,
              extractEmotions,
              extractPeople,
              crisisLexicon: LEXICON,
              dispatch,
              ...makeDeterministicDeps(seed),
            },
          );

          // Routed to the crisis branch (R9.3).
          expect(result.kind).toBe("crisis");
          if (result.kind !== "crisis") return;

          // Crisis resources: a non-empty supportive message (R9.4) and >=1 contact (R9.2).
          expect(result.resources.message.trim().length).toBeGreaterThan(0);
          expect(result.resources.contacts.length).toBeGreaterThanOrEqual(1);
          for (const contact of result.resources.contacts) {
            expect(contact.name.trim().length).toBeGreaterThan(0);
            expect(contact.contact.trim().length).toBeGreaterThan(0);
          }

          // The matched signal is reported, and the persisted Entry is carried.
          expect(result.matched).toContain(CRISIS_SIGNAL);
          expect(result.entry.user_id).toBe(userId);
          expect(result.entry.text).toBe(text);

          // The Entry WAS persisted with its timestamp (R1.1).
          expect(calls.putEntry).toBe(1);

          // Insight generation / routine derivation is SUPPRESSED (R9.3):
          //  - no Emotional_Event derived/persisted for the insight flow,
          //  - no relational/profile writes,
          //  - the routine dispatch hook never fires,
          //  - and the result carries no dispatch payload (hence no insightRecords).
          expect(calls.putEmotionalEvent).toBe(0);
          expect(calls.putRelationalMemory).toBe(0);
          expect(calls.putProfile).toBe(0);
          expect(dispatchCount).toBe(0);
          expect(dispatched).toBeUndefined();
          expect("dispatch" in result).toBe(false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("(b) control: input with no Crisis_Signal proceeds through the routine flow and dispatches", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          userId: fc.string({ minLength: 1, maxLength: 12 }),
          // Non-empty content that is guaranteed not to contain the signal.
          text: fc
            .string({ minLength: 1, maxLength: 200 })
            .filter((t) => /\S/u.test(t) && !classify(t, LEXICON).crisis),
          seed: fc.integer({ min: 0, max: 1_000_000 }),
        }),
        async ({ userId, text, seed }) => {
          const { port, calls } = makeSpyPort();

          let dispatchCount = 0;
          let dispatched: IngestDispatch | undefined;
          const dispatch = (payload: IngestDispatch) => {
            dispatchCount += 1;
            dispatched = payload;
          };

          const result = await ingestEntry(
            { userId, text },
            {
              store: port,
              extractEmotions,
              extractPeople,
              crisisLexicon: LEXICON,
              dispatch,
              ...makeDeterministicDeps(seed),
            },
          );

          // Routine ingest succeeds (not crisis, not rejected).
          expect(result.kind).toBe("ingested");
          if (result.kind !== "ingested") return;

          // The Entry was persisted and the routine flow proceeded: the dispatch
          // hook fired with the conversation/insight payload (R3, R4).
          expect(calls.putEntry).toBe(1);
          expect(dispatchCount).toBe(1);
          expect(dispatched).toBeDefined();
          expect(result.dispatch.conversation).toEqual({ userId, message: text });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
