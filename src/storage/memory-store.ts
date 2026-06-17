/**
 * Memory_Store — the account-bound, encrypted-at-rest persistence subsystem
 * (R2.1, R2.2, R2.6, R8.1, R12.3).
 *
 * This module implements the single source of truth for a user's memory. Every
 * record is bound to an account via `user_id`, stamped with a creation/recorded
 * time, serialized to JSON, encrypted through the injected
 * {@link EncryptionPrimitive}, and written to an injected, narrow
 * {@link RawStore} key-value layer. `loadAll` reverses the process — reading
 * every key for the user, decrypting, parsing, and assembling a *complete*
 * {@link MemorySnapshot} in which every collection is present (R2.2). What is
 * written is retrievable: `put*` followed by `loadAll` round-trips the record,
 * even across a fresh store instance simulating a new session, app reopen, or
 * sign-in from another device (R12.3).
 *
 * Design intent:
 *   - All I/O is isolated behind the injectable {@link RawStore} so the
 *     deterministic store logic (key scoping, account binding, timestamping,
 *     snapshot assembly) can be tested with a pure in-memory raw store.
 *   - All concealment is delegated to the injectable {@link EncryptionPrimitive}
 *     (R8.1); the store never persists plaintext.
 *   - Records persist until explicitly deleted by the user; this module owns the
 *     write + full-snapshot-load surface (deletion/export live alongside).
 */

import type {
  AuditRecord,
  EmotionalEvent,
  Entry,
  ImageAttachment,
  ImportBatch,
  Insight,
  MemorySnapshot,
  PersonaModel,
  Reflection,
  ReflectiveSuggestion,
  RelationalMemory,
  Settings,
  TaskPlan,
  UserProfile,
} from "../types/index";
import {
  defaultEncryptionPrimitive,
  type EncryptionPrimitive,
} from "./encryption";
import { defaultSettings } from "../settings/settings";

// ---------------------------------------------------------------------------
// Raw key-value persistence layer (injectable, mockable)
// ---------------------------------------------------------------------------

/**
 * The narrow raw key-value persistence contract the Memory_Store depends on.
 *
 * It deliberately knows nothing about users, records, or encryption — it stores
 * opaque string values under string keys. Methods may be synchronous (the
 * in-memory implementation) or asynchronous (a real remote backend); the store
 * awaits every call, so both work. This is the single seam through which all
 * persistence I/O flows, keeping the surrounding store logic pure and testable.
 */
export interface RawStore {
  /** Read the value stored under `key`, or `undefined` if absent. */
  get(key: string): string | undefined | Promise<string | undefined>;
  /** Write `value` under `key`, replacing any existing value. */
  set(key: string, value: string): void | Promise<void>;
  /** Remove the value stored under `key`, if any. */
  delete(key: string): void | Promise<void>;
  /** Enumerate every key currently present in the store. */
  keys(): string[] | Promise<string[]>;
}

/**
 * Create a pure, in-memory {@link RawStore} backed by a `Map`. Deterministic and
 * free of real I/O, suitable for property tests of the persistence round-trip.
 */
export function createInMemoryRawStore(): RawStore {
  const map = new Map<string, string>();
  return {
    get(key: string): string | undefined {
      return map.get(key);
    },
    set(key: string, value: string): void {
      map.set(key, value);
    },
    delete(key: string): void {
      map.delete(key);
    },
    keys(): string[] {
      return [...map.keys()];
    },
  };
}

// ---------------------------------------------------------------------------
// Collection model
// ---------------------------------------------------------------------------

/**
 * The persisted record collections. Singleton collections hold at most one
 * record per user (keyed by `user_id`); the rest hold many records keyed by
 * their primary key.
 */
type CollectionKind =
  | "profile"
  | "entry"
  | "imageAttachment"
  | "emotionalEvent"
  | "relationalMemory"
  | "insight"
  | "importBatch"
  | "taskPlan"
  | "auditRecord"
  | "personaModel"
  | "reflection"
  | "reflectiveSuggestion"
  | "settings";

/** Primary-key field used to key and deterministically order each collection. */
const ID_FIELD: Record<CollectionKind, string> = {
  profile: "user_id",
  entry: "entry_id",
  imageAttachment: "attachment_id",
  emotionalEvent: "event_id",
  relationalMemory: "relation_id",
  insight: "insight_id",
  importBatch: "batch_id",
  taskPlan: "plan_id",
  auditRecord: "audit_id",
  personaModel: "user_id",
  reflection: "reflection_id",
  reflectiveSuggestion: "suggestion_id",
  settings: "user_id",
};

/** The fixed per-user id used for singleton collections (one record per user). */
const SINGLETON_ID = "_self";

/** Prefix/scheme tag for every Memory_Store key, allowing future migrations. */
const KEY_SCHEME = "m1";

// ---------------------------------------------------------------------------
// Store configuration
// ---------------------------------------------------------------------------

/** Construction options for a {@link MemoryStore}; all are optional. */
export interface MemoryStoreOptions {
  /** Raw persistence layer; defaults to a fresh in-memory store. */
  raw?: RawStore;
  /** Encryption-at-rest primitive; defaults to {@link defaultEncryptionPrimitive}. */
  encryption?: EncryptionPrimitive;
  /** Base key material combined with `user_id` to derive a per-user cipher key. */
  encryptionKey?: string;
  /** Monotonic clock used to stamp records that arrive without a timestamp. */
  clock?: () => number;
}

/** Default base key material for the encryption primitive. */
const DEFAULT_ENCRYPTION_KEY = "mirror-memory-store-v1";

// ---------------------------------------------------------------------------
// Export bundle
// ---------------------------------------------------------------------------

/** Self-describing tag identifying a Mirror memory export document (R8.3). */
const EXPORT_FORMAT = "mirror-memory-export";

/** Schema version of the export document, allowing future migrations. */
const EXPORT_VERSION = 1;

/**
 * The User-readable export document produced by {@link MemoryStore.export}: the
 * complete {@link MemorySnapshot} for a user plus self-describing metadata
 * (R8.3). Serialized as pretty-printed JSON; `JSON.parse` round-trips it.
 */
export interface MemoryExport {
  /** Constant tag identifying this as a Mirror memory export. */
  format: typeof EXPORT_FORMAT;
  /** Export schema version. */
  version: number;
  /** The account the exported data belongs to. */
  user_id: string;
  /** When the export was produced (clock reading). */
  exported_at: number;
  /** The complete snapshot of the user's persisted data, no record omitted. */
  snapshot: MemorySnapshot;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A finite, non-NaN number is a usable timestamp; anything else is replaced. */
function isUsableTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Return `value` if it is a usable timestamp, else the current clock reading. */
function timestampOr(value: unknown, now: number): number {
  return isUsableTimestamp(value) ? value : now;
}

// ---------------------------------------------------------------------------
// Memory_Store
// ---------------------------------------------------------------------------

/**
 * The account-bound, encrypted Memory_Store. Persists records through an
 * injected {@link RawStore}, concealed by an injected {@link EncryptionPrimitive},
 * and reconstitutes a complete {@link MemorySnapshot} via {@link loadAll}.
 */
export class MemoryStore {
  private readonly raw: RawStore;
  private readonly encryption: EncryptionPrimitive;
  private readonly baseKey: string;
  private readonly clock: () => number;

  constructor(options: MemoryStoreOptions = {}) {
    this.raw = options.raw ?? createInMemoryRawStore();
    this.encryption = options.encryption ?? defaultEncryptionPrimitive;
    this.baseKey = options.encryptionKey ?? DEFAULT_ENCRYPTION_KEY;
    this.clock = options.clock ?? (() => Date.now());
  }

  // --- Public put surface (R1.1, R2.1, R2.6) ------------------------------

  /**
   * Persist an Entry with a creation timestamp and account binding (R1.1, R2.6,
   * R12.3). A missing/invalid `created_at` is stamped from the clock; `user_id`
   * is bound to `userId`.
   */
  async putEntry(userId: string, entry: Entry): Promise<void> {
    const now = this.clock();
    const record: Entry = {
      ...entry,
      user_id: userId,
      created_at: timestampOr(entry.created_at, now),
    };
    await this.putRecord(userId, "entry", record.entry_id, record);
  }

  /**
   * Persist an Emotional_Event with its recorded time and account binding
   * (R2.3, R2.6). A missing/invalid `recorded_at` is stamped from the clock.
   */
  async putEmotionalEvent(userId: string, ev: EmotionalEvent): Promise<void> {
    const now = this.clock();
    const record: EmotionalEvent = {
      ...ev,
      user_id: userId,
      recorded_at: timestampOr(ev.recorded_at, now),
    };
    await this.putRecord(userId, "emotionalEvent", record.event_id, record);
  }

  /**
   * Persist a Relational_Memory with first-seen/last-updated times and account
   * binding (R2.4, R2.6).
   */
  async putRelationalMemory(
    userId: string,
    rm: RelationalMemory,
  ): Promise<void> {
    const now = this.clock();
    const record: RelationalMemory = {
      ...rm,
      user_id: userId,
      first_seen_at: timestampOr(rm.first_seen_at, now),
      last_updated_at: timestampOr(rm.last_updated_at, now),
    };
    await this.putRecord(userId, "relationalMemory", record.relation_id, record);
  }

  /**
   * Persist an Insight with its generation time and account binding (R4.5).
   */
  async putInsight(userId: string, ins: Insight): Promise<void> {
    const now = this.clock();
    const record: Insight = {
      ...ins,
      user_id: userId,
      generated_at: timestampOr(ins.generated_at, now),
    };
    await this.putRecord(userId, "insight", record.insight_id, record);
  }

  /**
   * Persist (replace) the User_Profile singleton for the user with an updated
   * time and account binding (R2.5).
   */
  async putProfile(userId: string, profile: UserProfile): Promise<void> {
    const now = this.clock();
    const record: UserProfile = {
      ...profile,
      user_id: userId,
      updated_at: timestampOr(profile.updated_at, now),
    };
    await this.putRecord(userId, "profile", SINGLETON_ID, record);
  }

  // --- Generic put helpers for the remaining collections ------------------
  // These keep loadAll's snapshot fully general (R2.2): every collection that
  // can be persisted is read back, with no record omitted.

  /** Persist an Image_Attachment bound to the user (R13.1). */
  async putImageAttachment(
    userId: string,
    attachment: ImageAttachment,
  ): Promise<void> {
    const now = this.clock();
    const record: ImageAttachment = {
      ...attachment,
      user_id: userId,
      created_at: timestampOr(attachment.created_at, now),
    };
    await this.putRecord(
      userId,
      "imageAttachment",
      record.attachment_id,
      record,
    );
  }

  /** Persist an Import_Batch provenance record bound to the user (R14.11). */
  async putImportBatch(userId: string, batch: ImportBatch): Promise<void> {
    const now = this.clock();
    const record: ImportBatch = {
      ...batch,
      user_id: userId,
      created_at: timestampOr(batch.created_at, now),
    };
    await this.putRecord(userId, "importBatch", record.batch_id, record);
  }

  /** Persist a Task_Plan bound to the user (R15.12). */
  async putTaskPlan(userId: string, plan: TaskPlan): Promise<void> {
    const now = this.clock();
    const record: TaskPlan = {
      ...plan,
      user_id: userId,
      created_at: timestampOr(plan.created_at, now),
      updated_at: timestampOr(plan.updated_at, now),
    };
    await this.putRecord(userId, "taskPlan", record.plan_id, record);
  }

  /** Persist an Audit_Record bound to the user (R15.12). */
  async putAuditRecord(userId: string, audit: AuditRecord): Promise<void> {
    const now = this.clock();
    const record: AuditRecord = {
      ...audit,
      user_id: userId,
      executed_at: timestampOr(audit.executed_at, now),
    };
    await this.putRecord(userId, "auditRecord", record.audit_id, record);
  }

  /** Persist (replace) the Persona_Model singleton for the user (R16.1). */
  async putPersonaModel(userId: string, model: PersonaModel): Promise<void> {
    const now = this.clock();
    const record: PersonaModel = {
      ...model,
      user_id: userId,
      updated_at: timestampOr(model.updated_at, now),
    };
    await this.putRecord(userId, "personaModel", SINGLETON_ID, record);
  }

  /** Persist a Reflection bound to the user (R16.3). */
  async putReflection(userId: string, reflection: Reflection): Promise<void> {
    const now = this.clock();
    const record: Reflection = {
      ...reflection,
      user_id: userId,
      generated_at: timestampOr(reflection.generated_at, now),
    };
    await this.putRecord(userId, "reflection", record.reflection_id, record);
  }

  /** Persist a Reflective_Suggestion bound to the user (R16.4). */
  async putReflectiveSuggestion(
    userId: string,
    suggestion: ReflectiveSuggestion,
  ): Promise<void> {
    const now = this.clock();
    const record: ReflectiveSuggestion = {
      ...suggestion,
      user_id: userId,
      generated_at: timestampOr(suggestion.generated_at, now),
    };
    await this.putRecord(
      userId,
      "reflectiveSuggestion",
      record.suggestion_id,
      record,
    );
  }

  /** Persist (replace) the Settings singleton for the user (R6.4). */
  async putSettings(userId: string, settings: Settings): Promise<void> {
    const record: Settings = { ...settings, user_id: userId };
    await this.putRecord(userId, "settings", SINGLETON_ID, record);
  }

  // --- Full-snapshot load (R2.2, R12.3) -----------------------------------

  /**
   * Load every persisted record for `userId` and assemble a complete
   * {@link MemorySnapshot}. All collections are always present: singleton
   * collections resolve to their record or `null` (settings falls back to
   * {@link defaultSettings}); list collections are returned sorted by primary
   * key for deterministic output. No persisted record is omitted (R2.2).
   *
   * Records are read from the injected raw store, decrypted, and JSON-parsed,
   * so a fresh store instance sharing the same raw layer reconstitutes exactly
   * what was persisted in any prior session (R12.3).
   */
  async loadAll(userId: string): Promise<MemorySnapshot> {
    const buckets = await this.readUserRecords(userId);

    return {
      profile: this.singleton<UserProfile>(buckets, "profile"),
      entries: this.sorted<Entry>(buckets, "entry"),
      imageAttachments: this.sorted<ImageAttachment>(buckets, "imageAttachment"),
      emotionalEvents: this.sorted<EmotionalEvent>(buckets, "emotionalEvent"),
      relationalMemories: this.sorted<RelationalMemory>(
        buckets,
        "relationalMemory",
      ),
      insights: this.sorted<Insight>(buckets, "insight"),
      importBatches: this.sorted<ImportBatch>(buckets, "importBatch"),
      taskPlans: this.sorted<TaskPlan>(buckets, "taskPlan"),
      auditRecords: this.sorted<AuditRecord>(buckets, "auditRecord"),
      personaModel: this.singleton<PersonaModel>(buckets, "personaModel"),
      reflections: this.sorted<Reflection>(buckets, "reflection"),
      reflectiveSuggestions: this.sorted<ReflectiveSuggestion>(
        buckets,
        "reflectiveSuggestion",
      ),
      settings:
        this.singleton<Settings>(buckets, "settings") ?? defaultSettings(userId),
    };
  }

  // --- Deletion (R8.2, R8.5, R13.11, R13.12, R14.11, R15.15, R16.15) -------

  /**
   * Delete a single Entry and cascade only to the records derived *solely* from
   * it (R8.5, R13.12).
   *
   * The Entry record is removed, and then:
   *   - Every Emotional_Event whose `entry_id` is `entryId` is removed. In this
   *     data model an Emotional_Event carries exactly one origin `entry_id`
   *     (text/image events name their originating Entry), so matching on
   *     `entry_id` is precisely "derived solely from that Entry": events whose
   *     origin is any *other* Entry are left untouched (R8.5).
   *   - Every Image_Attachment whose `entry_id` is `entryId` is removed.
   *     Attachments name the single Entry they are attached to, so this removes
   *     exactly the images attached solely to this Entry and leaves images of
   *     other Entries untouched (R13.12).
   *
   * All other collections (relational memories, insights, profile, etc.) are
   * intentionally left unchanged — single-Entry deletion is narrow by design.
   * Deleting a non-existent Entry is a no-op for the Entry itself and still
   * safely sweeps any dangling solely-derived events/attachments.
   */
  async deleteEntry(userId: string, entryId: string): Promise<void> {
    // Read the user's records first so the cascade targets are known before any
    // deletion mutates the raw store.
    const buckets = await this.readUserRecords(userId);

    // Remove the Entry itself.
    await this.raw.delete(this.keyFor(userId, "entry", entryId));

    // Cascade to Emotional_Events whose sole origin is this Entry.
    const events = (buckets.get("emotionalEvent") ?? []) as EmotionalEvent[];
    for (const ev of events) {
      if (ev.entry_id === entryId) {
        await this.raw.delete(this.keyFor(userId, "emotionalEvent", ev.event_id));
      }
    }

    // Cascade to Image_Attachments attached solely to this Entry.
    const attachments = (buckets.get("imageAttachment") ??
      []) as ImageAttachment[];
    for (const att of attachments) {
      if (att.entry_id === entryId) {
        await this.raw.delete(
          this.keyFor(userId, "imageAttachment", att.attachment_id),
        );
      }
    }
  }

  /**
   * Permanently and completely remove exactly one user's data across *every*
   * collection (R8.2, R13.11, R14.11, R15.15, R16.15).
   *
   * Because every Memory_Store key is account-scoped under a per-user prefix
   * (`m1:<encUser>:…`), a full erasure is a prefix sweep: every key beginning
   * with this user's prefix is deleted, which spans Entries, Image_Attachments,
   * Emotional_Events, Relational_Memories, Insights, Import_Batches, Task_Plans,
   * Audit_Records, the Persona_Model, Reflections, Reflective_Suggestions, the
   * User_Profile, and Settings. The per-user prefix ends with a `:` delimiter,
   * so no other user whose id merely shares a leading substring can be matched —
   * other users' data is left entirely untouched.
   */
  async deleteAll(userId: string): Promise<void> {
    const prefix = this.userPrefix(userId);
    const allKeys = await this.raw.keys();
    for (const key of allKeys) {
      if (key.startsWith(prefix)) {
        await this.raw.delete(key);
      }
    }
  }

  // --- Export (R8.3) ------------------------------------------------------

  /**
   * Produce the user's persisted data in a User-readable, re-readable
   * serialization (R8.3).
   *
   * The export is a pretty-printed JSON document wrapping the *complete*
   * {@link MemorySnapshot} (the same snapshot {@link loadAll} assembles, so no
   * persisted record is omitted) together with self-describing metadata. Being
   * JSON, it is human-readable and round-trips: `JSON.parse(await store.export(u))`
   * yields a {@link MemoryExport} whose `snapshot` deep-equals the live snapshot.
   */
  async export(userId: string): Promise<string> {
    const snapshot = await this.loadAll(userId);
    const bundle: MemoryExport = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      user_id: userId,
      exported_at: this.clock(),
      snapshot,
    };
    return JSON.stringify(bundle, null, 2);
  }

  // --- Internal: keying, encryption, persistence --------------------------

  /** Build the scoped, account-bound raw-store key for one record. */
  private keyFor(userId: string, kind: CollectionKind, id: string): string {
    return `${KEY_SCHEME}:${encodeURIComponent(userId)}:${kind}:${encodeURIComponent(
      id,
    )}`;
  }

  /** The shared prefix for every key belonging to a user. */
  private userPrefix(userId: string): string {
    return `${KEY_SCHEME}:${encodeURIComponent(userId)}:`;
  }

  /** Per-user cipher key derived from the base key material and `user_id`. */
  private cipherKey(userId: string): string {
    return `${this.baseKey}:${userId}`;
  }

  /** Serialize, encrypt, and persist one record under its scoped key. */
  private async putRecord(
    userId: string,
    kind: CollectionKind,
    id: string,
    record: unknown,
  ): Promise<void> {
    const plaintext = JSON.stringify(record);
    const ciphertext = this.encryption.encrypt(plaintext, this.cipherKey(userId));
    await this.raw.set(this.keyFor(userId, kind, id), ciphertext);
  }

  /**
   * Read, decrypt, and parse every record for the user, grouped by collection.
   */
  private async readUserRecords(
    userId: string,
  ): Promise<Map<CollectionKind, unknown[]>> {
    const buckets = new Map<CollectionKind, unknown[]>();
    const prefix = this.userPrefix(userId);
    const cipherKey = this.cipherKey(userId);

    const allKeys = await this.raw.keys();
    for (const key of allKeys) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      const kind = this.kindFromKey(key);
      if (kind === undefined) {
        continue;
      }
      const ciphertext = await this.raw.get(key);
      if (ciphertext === undefined) {
        continue;
      }
      const plaintext = this.encryption.decrypt(ciphertext, cipherKey);
      const record = JSON.parse(plaintext) as unknown;
      const bucket = buckets.get(kind);
      if (bucket === undefined) {
        buckets.set(kind, [record]);
      } else {
        bucket.push(record);
      }
    }

    return buckets;
  }

  /** Extract the {@link CollectionKind} segment from a scoped key, if valid. */
  private kindFromKey(key: string): CollectionKind | undefined {
    // Key shape: scheme:encUser:kind:encId — split yields four segments.
    const parts = key.split(":");
    if (parts.length !== 4) {
      return undefined;
    }
    const kind = parts[2];
    return kind in ID_FIELD ? (kind as CollectionKind) : undefined;
  }

  /** Resolve a singleton collection to its single record, or `null`. */
  private singleton<T>(
    buckets: Map<CollectionKind, unknown[]>,
    kind: CollectionKind,
  ): T | null {
    const bucket = buckets.get(kind);
    if (bucket === undefined || bucket.length === 0) {
      return null;
    }
    return bucket[0] as T;
  }

  /** Resolve a list collection, sorted ascending by its primary-key field. */
  private sorted<T>(
    buckets: Map<CollectionKind, unknown[]>,
    kind: CollectionKind,
  ): T[] {
    const bucket = buckets.get(kind);
    if (bucket === undefined) {
      return [];
    }
    const idField = ID_FIELD[kind];
    const records = bucket as T[];
    return [...records].sort((a, b) => {
      const aId = String((a as Record<string, unknown>)[idField] ?? "");
      const bId = String((b as Record<string, unknown>)[idField] ?? "");
      if (aId < bId) {
        return -1;
      }
      if (aId > bId) {
        return 1;
      }
      return 0;
    });
  }
}

/**
 * Construct a {@link MemoryStore} from options. Convenience factory mirroring the
 * other storage modules' `create*` helpers.
 */
export function createMemoryStore(options: MemoryStoreOptions = {}): MemoryStore {
  return new MemoryStore(options);
}
