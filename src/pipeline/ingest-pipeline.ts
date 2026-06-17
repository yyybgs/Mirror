/**
 * Ingest Pipeline — the crisis-first wiring that every Entry/message flows
 * through before any routine processing (R9.3, R1.1, R1.5, R2.3, R2.4, R2.5).
 *
 * This module is the deterministic *shell* that orchestrates the already-built,
 * independently-tested pure collaborators. It owns no fuzzy logic of its own:
 * crisis classification, validation, event derivation, relational resolution,
 * and profile aggregation each live in their own modules and are injected or
 * imported here, so the pipeline can be exercised end-to-end with mocked
 * dependencies and remains deterministic given those mocks.
 *
 * Control flow (mirrors the design's "Entry ingest control flow" sequence):
 *
 *  1. **Validate** the Entry text (EntryValidator). On invalid text the
 *     pipeline returns a typed rejection and the Memory_Store is left unchanged
 *     (R1.3, R1.4). Validation can be skipped via {@link IngestDeps.skipValidation}
 *     for callers (e.g. Chat_Import derivation) that have already validated the
 *     text upstream — see the "Validation" note below.
 *
 *  2. **Crisis screen FIRST** via the Crisis_Detector (R9.3). Because crisis
 *     handling must precede — and override — both the cost budget and the
 *     routine conversation/insight flow, the screen runs ahead of every other
 *     subsystem. On a crisis classification the pipeline:
 *       - returns the professional crisis resources from the Crisis_Responder
 *         **without consulting the Cost_Governor at all**, so the response
 *         bypasses the budget and is never recorded/charged against it (R11.4);
 *       - still persists the Entry with its creation timestamp (R1.1); and
 *       - **suppresses Insight generation** and does **not** dispatch routine
 *         conversation/insight for the input (R9.3).
 *
 *  3. **Non-crisis path.** The pipeline persists the Entry (R1.1); derives at
 *     least one Emotional_Event via the injected extractor and persists them
 *     (R2.3); creates/updates a Relational_Memory per referenced person (R2.4);
 *     recomputes the User_Profile recurring themes (R2.5); produces a
 *     confirmation (R1.5); and signals dispatch to the Conversation_Engine /
 *     Insight_Generator by returning the data they need (and optionally invoking
 *     an injected dispatch hook).
 *
 * ### Validation choice
 *
 * By default the pipeline DOES validate the Entry text itself (defensive: a
 * single choke point guarantees no invalid Entry is ever persisted, R1.3/R1.4).
 * Callers that submit already-validated text — for example the responsive client
 * which validates before submission, or the Chat_Import derivation path — may
 * set {@link IngestDeps.skipValidation} to `true` to treat the input as
 * pre-validated and bypass the redundant check. Crisis screening and persistence
 * are unaffected by this flag.
 *
 * The pipeline performs no LLM calls of its own: the only model-backed steps
 * (drafting a conversational reply, generating an Insight) happen in the
 * dispatched subsystems, which are governed by the Cost_Governor downstream.
 */

import { classify } from "@/crisis/crisis-detector";
import {
  resources,
  type CrisisResources,
  type CrisisResourcesOptions,
} from "@/crisis/crisis-responder";
import { validate, countCharacters } from "@/validation/entry-validator";
import {
  deriveEmotionalEvents,
  type EmotionalContentExtractor,
  type EventIdGenerator,
} from "@/memory/event-deriver";
import { apply, normalizePersonKey } from "@/memory/relational-resolver";
import { recomputeRecurringThemes } from "@/memory/profile-aggregator";
import type { ThemedRecord } from "@/memory/insight-eligibility";
import type {
  Entry,
  EmotionalEvent,
  RelationalMemory,
  UserProfile,
} from "@/types/index";

/** A value that may be returned synchronously or as a promise (persistence I/O). */
export type Awaitable<T> = T | Promise<T>;

/**
 * A reference to a named person extracted from an Entry, used to create or
 * update a Relational_Memory (R2.4). `themes` are optional theme tags to merge
 * into that person's record.
 */
export interface PersonReference {
  /** The person's name as referenced in the Entry. */
  name: string;
  /** Optional theme tags involving this person to merge into the record (R2.4). */
  themes?: string[];
}

/**
 * The injectable person extractor: given a persisted Entry it returns the named
 * people it references (R2.4). In production this is backed by the LLM; in tests
 * it is stubbed so the deterministic relational wiring can be exercised.
 */
export type PersonExtractor = (entry: Entry) => PersonReference[];

/**
 * The narrow MemoryStore-like persistence seam the pipeline writes through. Each
 * method may be synchronous (tests) or asynchronous (a real encrypted store).
 * Read methods return the user's currently-persisted records so create/update
 * and profile recomputation operate over the accumulated history (R2.4, R2.5).
 */
export interface IngestPersistencePort {
  /** Persist the Entry with its creation timestamp (R1.1). */
  putEntry(entry: Entry): Awaitable<void>;
  /** Persist a derived Emotional_Event (R2.3). */
  putEmotionalEvent(event: EmotionalEvent): Awaitable<void>;
  /** Create or update (upsert) a Relational_Memory record (R2.4). */
  putRelationalMemory(memory: RelationalMemory): Awaitable<void>;
  /** Persist the recomputed User_Profile (R2.5). */
  putProfile(profile: UserProfile): Awaitable<void>;
  /** The user's currently-persisted Relational_Memory records, for create/update matching (R2.4). */
  listRelationalMemories(userId: string): Awaitable<RelationalMemory[]>;
  /** The user's accumulated themed records (events + insights) for theme recomputation (R2.5). */
  listThemedRecords(userId: string): Awaitable<ThemedRecord[]>;
  /** The user's existing profile, if any, so non-theme fields are preserved on update. */
  getProfile(userId: string): Awaitable<UserProfile | null>;
}

/** The data the pipeline hands to the routine downstream subsystems (non-crisis only). */
export interface IngestDispatch {
  /** Payload for the Conversation_Engine: the account and the user's message (R3). */
  conversation: { userId: string; message: string };
  /**
   * The accumulated themed records the Insight_Generator evaluates for
   * eligibility and grounding (R4). NEVER produced on the crisis path (R9.3).
   */
  insightRecords: ThemedRecord[];
}

/** A single user-submitted input to ingest. */
export interface IngestInput {
  /** Account the Entry belongs to (R12.3 account binding). */
  userId: string;
  /** Free-form Entry text (R1.2). */
  text: string;
  /** Ids of 0..9 image attachments associated with the Entry (R13.1); defaults to none. */
  imageAttachmentIds?: string[];
}

/** Dependencies for {@link ingestEntry}; all model-backed/I-O seams are injected and mockable. */
export interface IngestDeps {
  /** The persistence seam (encrypted, account-bound Memory_Store in production). */
  store: IngestPersistencePort;
  /** Emotional-content extractor passed to the event deriver (R2.3). */
  extractEmotions: EmotionalContentExtractor;
  /** Person extractor used to create/update Relational_Memory records (R2.4). */
  extractPeople: PersonExtractor;
  /** Injected clock supplying the Entry's `created_at` (R1.1) and profile `updated_at`. */
  now: () => number;
  /** Generates the new Entry's `entry_id`. */
  newEntryId: () => string;
  /** Generates a new `relation_id` when a referenced person has no existing record (R2.4). */
  newRelationId: () => string;
  /** Optional Crisis_Signal lexicon override; defaults to the detector's built-in lexicon (R9.1). */
  crisisLexicon?: readonly string[];
  /** Optional overrides for the presented crisis resources (R9.2, R9.4). */
  crisisResources?: CrisisResourcesOptions;
  /** Optional event-id generator forwarded to the event deriver. */
  eventId?: EventIdGenerator;
  /** When `true`, treat input as pre-validated and skip the EntryValidator (see module doc). */
  skipValidation?: boolean;
  /** Optional hook invoked with the dispatch payload on the non-crisis path (R3, R4). */
  dispatch?: (dispatch: IngestDispatch) => void;
}

/** The confirmation surfaced to the user once persistence completes (R1.5). */
export interface IngestConfirmation {
  /** A short, supportive confirmation message. */
  message: string;
  /** The id of the Entry that was persisted. */
  entryId: string;
  /** The time persistence completed (the Entry's `created_at`). */
  at: number;
}

/** Default supportive confirmation message shown once an Entry is saved (R1.5). */
export const DEFAULT_CONFIRMATION_MESSAGE = "Saved. Thanks for sharing this with me.";

/**
 * The discriminated outcome of ingesting one Entry/message.
 *
 *  - `crisis`   — a Crisis_Signal was detected: crisis `resources` are returned
 *    (budget bypassed, never charged), the Entry is persisted, and Insight
 *    generation and routine dispatch are suppressed (R9.3, R11.4).
 *  - `ingested` — the non-crisis success: the persisted Entry, its derived
 *    events, the touched relational memories, the recomputed profile, the
 *    confirmation, and the dispatch payload for the routine subsystems.
 *  - `rejected` — the Entry text failed validation; the Memory_Store is
 *    unchanged (R1.3, R1.4).
 */
export type IngestResult =
  | { kind: "crisis"; resources: CrisisResources; entry: Entry; matched: string[] }
  | {
      kind: "ingested";
      entry: Entry;
      events: EmotionalEvent[];
      relationalMemories: RelationalMemory[];
      profile: UserProfile;
      confirmation: IngestConfirmation;
      dispatch: IngestDispatch;
    }
  | { kind: "rejected"; reason: "empty" | "too_long" };

/**
 * Ingest one Entry/message through the crisis-first pipeline (R9.3, R1.1, R1.5,
 * R2.3, R2.4, R2.5).
 *
 * See the module documentation for the full control flow and the validation
 * choice. The function is deterministic given deterministic injected
 * dependencies (clock, id generators, extractors, persistence) and performs no
 * LLM calls of its own.
 */
export async function ingestEntry(
  input: IngestInput,
  deps: IngestDeps,
): Promise<IngestResult> {
  // 1. Validate the Entry text unless the caller has pre-validated it. An
  //    invalid Entry is rejected and the Memory_Store is left unchanged
  //    (R1.3, R1.4).
  if (!deps.skipValidation) {
    const validation = validate(input.text);
    if (!validation.ok) {
      return { kind: "rejected", reason: validation.reason };
    }
  }

  // Assemble the Entry record deterministically from the injected clock/id
  // generators (R1.1). This is built before crisis screening so the Entry is
  // available to persist on both the crisis and non-crisis paths.
  const entry = buildEntry(input, deps);

  // 2. CRISIS SCREEN FIRST (R9.3). Runs ahead of cost governance and routine
  //    flow so crisis handling can override both.
  const classification = classify(input.text, deps.crisisLexicon);
  if (classification.crisis) {
    // Persist the Entry with its timestamp (R1.1) but SUPPRESS Insight
    // generation and routine dispatch (R9.3). Crisis resources bypass the
    // Cost_Governor entirely — it is never consulted or charged here (R11.4).
    await deps.store.putEntry(entry);
    return {
      kind: "crisis",
      resources: resources(deps.crisisResources),
      entry,
      matched: classification.matched,
    };
  }

  // 3. NON-CRISIS PATH.
  // Persist the Entry with its creation timestamp (R1.1).
  await deps.store.putEntry(entry);

  // Derive >=1 Emotional_Event via the injected extractor and persist each
  // (R2.3). The deriver guarantees at least one event even when the extractor
  // yields nothing.
  const events = deriveEmotionalEvents(entry, deps.extractEmotions, {
    eventId: deps.eventId,
  });
  for (const event of events) {
    await deps.store.putEmotionalEvent(event);
  }

  // Create/update a Relational_Memory per referenced person (R2.4). We resolve
  // against the user's currently-persisted records and upsert each touched one.
  const relationalMemories = await applyRelationalMemories(entry, deps);

  // Recompute the User_Profile recurring themes from the accumulated themed
  // records (now including the just-persisted events) and persist it (R2.5).
  const profile = await recomputeProfile(input.userId, relationalMemories, deps);

  // Produce the confirmation surfaced once persistence completes (R1.5).
  const confirmation: IngestConfirmation = {
    message: DEFAULT_CONFIRMATION_MESSAGE,
    entryId: entry.entry_id,
    at: entry.created_at,
  };

  // Signal dispatch to the routine subsystems (Conversation_Engine /
  // Insight_Generator). The data they need is returned; an optional hook is
  // also invoked for callers that wire dispatch eagerly (R3, R4).
  const dispatch: IngestDispatch = {
    conversation: { userId: input.userId, message: input.text },
    insightRecords: await deps.store.listThemedRecords(input.userId),
  };
  deps.dispatch?.(dispatch);

  return {
    kind: "ingested",
    entry,
    events,
    relationalMemories,
    profile,
    confirmation,
    dispatch,
  };
}

/** Assemble the Entry record from the input and injected clock/id generator (R1.1). */
function buildEntry(input: IngestInput, deps: IngestDeps): Entry {
  return {
    entry_id: deps.newEntryId(),
    user_id: input.userId,
    text: input.text,
    char_count: countCharacters(input.text),
    created_at: deps.now(),
    image_attachment_ids: input.imageAttachmentIds
      ? [...input.imageAttachmentIds]
      : [],
  };
}

/**
 * Create or update a Relational_Memory for each named person the Entry
 * references (R2.4), persisting every touched record, and return those records.
 * Resolution runs over the user's currently-persisted set so an existing person
 * is updated in place and a new person appends exactly one record.
 */
async function applyRelationalMemories(
  entry: Entry,
  deps: IngestDeps,
): Promise<RelationalMemory[]> {
  const people = deps.extractPeople(entry);
  let records = await deps.store.listRelationalMemories(entry.user_id);
  const touchedKeys = new Set<string>();

  for (const person of people) {
    // A blank/whitespace-only name is not a meaningful person reference.
    if (!/\S/u.test(person.name)) {
      continue;
    }
    records = apply(
      {
        name: person.name,
        relation_id: deps.newRelationId(),
        at: entry.created_at,
        entry_id: entry.entry_id,
        themes: person.themes,
      },
      records,
      entry.user_id,
    );
    touchedKeys.add(normalizePersonKey(person.name));
  }

  // Persist (upsert) only the records actually touched by this Entry; their
  // final post-merge state wins.
  const touched = records.filter((record) => touchedKeys.has(record.person_key));
  for (const record of touched) {
    await deps.store.putRelationalMemory(record);
  }
  return touched;
}

/**
 * Recompute and persist the User_Profile recurring themes from the accumulated
 * themed records (R2.5). Non-theme fields are preserved from any existing
 * profile; `named_people` is derived from the user's relational memories.
 */
async function recomputeProfile(
  userId: string,
  relationalMemories: RelationalMemory[],
  deps: IngestDeps,
): Promise<UserProfile> {
  const themed = await deps.store.listThemedRecords(userId);
  const recurring = recomputeRecurringThemes(themed);
  const existing = await deps.store.getProfile(userId);

  // named_people: the full set of people the user has relational memory for.
  // Combine any existing names with the just-touched ones, deduped and sorted
  // for deterministic output.
  const existingNamed = await deps.store.listRelationalMemories(userId);
  const named = new Set<string>(existing?.named_people ?? []);
  for (const record of existingNamed) {
    named.add(record.display_name);
  }
  for (const record of relationalMemories) {
    named.add(record.display_name);
  }

  const profile: UserProfile = {
    user_id: userId,
    recurring_themes: recurring,
    emotional_tendencies: existing?.emotional_tendencies ?? [],
    named_people: [...named].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    updated_at: deps.now(),
  };
  await deps.store.putProfile(profile);
  return profile;
}
