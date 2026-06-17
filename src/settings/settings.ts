/**
 * Settings — pure, deterministic range validation plus a thin, mockable
 * persistence wrapper for the user-configurable {@link Settings} (R6.4, R16.13,
 * R17.3).
 *
 * The user controls Proactive_Care behaviour and a few model-budget knobs:
 *  - `proactive_care_enabled` — master toggle for outreach (R6.3, R6.4).
 *  - `inactivity_threshold_hours` — integer 4..72, default 24; how long the user
 *    may be inactive before Proactive_Care may reach out (R6.1).
 *  - `care_frequency_limit` — integer 0..10, default 3; max outreach messages per
 *    rolling 24h window (R6.2, R6.4).
 *  - `emotion_trigger_conditions` — emotional states that trigger insight
 *    outreach (R6.6).
 *  - `minimum_grounding_threshold` — non-negative integer, default 3; minimum
 *    relevant records before Deliberation_Support reflects a leaning (R16.13).
 *  - `retrieval_limit` — positive integer (K), default 20; max Retrieval_Set size
 *    so the assembled prior-memory context fits the model budget (R17.3).
 *
 * Validation is a pure, deterministic function: out-of-range, non-integer, or
 * wrong-typed values are rejected with per-field reasons, and missing fields are
 * filled from the defaults. The {@link SettingsStore} persistence interface is
 * narrow and injectable so accepted settings round-trip through persistence
 * (`load(save(x))` deep-equals `x`) and the wrapper can be property-tested with a
 * pure in-memory store, fully isolated from the real encrypted Memory_Store.
 */

import type { Settings } from "../types/index";

// ---------------------------------------------------------------------------
// Bounds and defaults
// ---------------------------------------------------------------------------

/** Inclusive integer bounds for a numeric setting (R6.1, R6.2, R16.13, R17.3). */
export interface IntegerBound {
  /** Smallest accepted value, inclusive. */
  min: number;
  /** Largest accepted value, inclusive; `undefined` means unbounded above. */
  max?: number;
}

/**
 * The accepted ranges for each numeric setting. Every numeric field must be an
 * integer within its inclusive bound; non-integers and out-of-range values are
 * rejected (R6.4).
 */
export const SETTINGS_BOUNDS = {
  /** Inactivity before outreach: integer 4..72 hours (R6.1). */
  inactivity_threshold_hours: { min: 4, max: 72 } as IntegerBound,
  /** Outreach messages per rolling 24h window: integer 0..10 (R6.2, R6.4). */
  care_frequency_limit: { min: 0, max: 10 } as IntegerBound,
  /** Minimum relevant records before reflecting a leaning: non-negative integer (R16.13). */
  minimum_grounding_threshold: { min: 0 } as IntegerBound,
  /** Retrieval_Set size K: positive integer (R17.3). */
  retrieval_limit: { min: 1 } as IntegerBound,
} as const;

/**
 * Default values for all configurable fields except `user_id` (R6.1, R6.2,
 * R6.4, R16.13, R17.3). Used to fill missing fields and to construct a fresh
 * Settings for a new user.
 */
export const DEFAULT_SETTINGS: Omit<Settings, "user_id"> = {
  proactive_care_enabled: true,
  inactivity_threshold_hours: 24,
  care_frequency_limit: 3,
  emotion_trigger_conditions: [],
  minimum_grounding_threshold: 3,
  retrieval_limit: 20,
};

/**
 * Construct a complete, valid Settings for a user from the defaults (R6.4).
 * Pure: returns a fresh object with its own `emotion_trigger_conditions` array.
 */
export function defaultSettings(userId: string): Settings {
  return {
    user_id: userId,
    ...DEFAULT_SETTINGS,
    emotion_trigger_conditions: [...DEFAULT_SETTINGS.emotion_trigger_conditions],
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** The name of a settings field that failed validation. */
export type SettingsField =
  | "user_id"
  | "proactive_care_enabled"
  | "inactivity_threshold_hours"
  | "care_frequency_limit"
  | "emotion_trigger_conditions"
  | "minimum_grounding_threshold"
  | "retrieval_limit";

/** Why a field was rejected (R6.4). */
export type SettingsErrorReason =
  | "missing"
  | "not_a_boolean"
  | "not_a_string"
  | "not_a_string_array"
  | "not_an_integer"
  | "out_of_range";

/** A single field-level validation failure. */
export interface SettingsFieldError {
  field: SettingsField;
  reason: SettingsErrorReason;
  /** Inclusive bound that was violated, when `reason` is `out_of_range`. */
  bound?: IntegerBound;
}

/** Result of validating candidate settings (R6.4). */
export type SettingsValidationResult =
  | { ok: true; value: Settings }
  | { ok: false; errors: SettingsFieldError[] };

/** Anything may be submitted for validation; fields are checked individually. */
export type SettingsInput = Partial<Record<keyof Settings, unknown>>;

function validateInteger(
  field: SettingsField,
  value: unknown,
  bound: IntegerBound,
  errors: SettingsFieldError[],
): number | undefined {
  if (!Number.isInteger(value)) {
    errors.push({ field, reason: "not_an_integer" });
    return undefined;
  }
  const n = value as number;
  if (n < bound.min || (bound.max !== undefined && n > bound.max)) {
    errors.push({ field, reason: "out_of_range", bound });
    return undefined;
  }
  return n;
}

/**
 * Validate candidate settings, filling any field that is absent (`undefined`)
 * from {@link DEFAULT_SETTINGS} before checking it (R6.4). A field that is
 * present but of the wrong type, a non-integer, or out of its inclusive range is
 * rejected; the result then enumerates every offending field. `user_id` must be
 * a non-empty string and has no default.
 *
 * Pure and deterministic: the same input always yields the same result, and the
 * returned `value` (on success) is a fresh object with its own array.
 */
export function validateSettings(input: SettingsInput): SettingsValidationResult {
  const errors: SettingsFieldError[] = [];

  // user_id: required, non-empty string (no default).
  const userId = input.user_id;
  if (userId === undefined) {
    errors.push({ field: "user_id", reason: "missing" });
  } else if (typeof userId !== "string") {
    errors.push({ field: "user_id", reason: "not_a_string" });
  } else if (userId.length === 0) {
    errors.push({ field: "user_id", reason: "missing" });
  }

  // proactive_care_enabled: boolean, default true.
  const enabledRaw =
    input.proactive_care_enabled === undefined
      ? DEFAULT_SETTINGS.proactive_care_enabled
      : input.proactive_care_enabled;
  if (typeof enabledRaw !== "boolean") {
    errors.push({ field: "proactive_care_enabled", reason: "not_a_boolean" });
  }

  // emotion_trigger_conditions: string[], default [].
  const triggersRaw =
    input.emotion_trigger_conditions === undefined
      ? DEFAULT_SETTINGS.emotion_trigger_conditions
      : input.emotion_trigger_conditions;
  let triggers: string[] | undefined;
  if (
    Array.isArray(triggersRaw) &&
    triggersRaw.every((t) => typeof t === "string")
  ) {
    triggers = [...(triggersRaw as string[])];
  } else {
    errors.push({
      field: "emotion_trigger_conditions",
      reason: "not_a_string_array",
    });
  }

  // Numeric, range-bounded fields (default-filled before checking).
  const inactivity = validateInteger(
    "inactivity_threshold_hours",
    input.inactivity_threshold_hours === undefined
      ? DEFAULT_SETTINGS.inactivity_threshold_hours
      : input.inactivity_threshold_hours,
    SETTINGS_BOUNDS.inactivity_threshold_hours,
    errors,
  );
  const careLimit = validateInteger(
    "care_frequency_limit",
    input.care_frequency_limit === undefined
      ? DEFAULT_SETTINGS.care_frequency_limit
      : input.care_frequency_limit,
    SETTINGS_BOUNDS.care_frequency_limit,
    errors,
  );
  const grounding = validateInteger(
    "minimum_grounding_threshold",
    input.minimum_grounding_threshold === undefined
      ? DEFAULT_SETTINGS.minimum_grounding_threshold
      : input.minimum_grounding_threshold,
    SETTINGS_BOUNDS.minimum_grounding_threshold,
    errors,
  );
  const retrieval = validateInteger(
    "retrieval_limit",
    input.retrieval_limit === undefined
      ? DEFAULT_SETTINGS.retrieval_limit
      : input.retrieval_limit,
    SETTINGS_BOUNDS.retrieval_limit,
    errors,
  );

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      user_id: userId as string,
      proactive_care_enabled: enabledRaw as boolean,
      inactivity_threshold_hours: inactivity as number,
      care_frequency_limit: careLimit as number,
      emotion_trigger_conditions: triggers as string[],
      minimum_grounding_threshold: grounding as number,
      retrieval_limit: retrieval as number,
    },
  };
}

/** True iff `input` is a fully valid Settings (R6.4). */
export function isValidSettings(input: SettingsInput): boolean {
  return validateSettings(input).ok;
}

// ---------------------------------------------------------------------------
// Persistence (mockable, injectable)
// ---------------------------------------------------------------------------

/**
 * Narrow, mockable persistence interface for Settings (R6.4). The real
 * implementation is backed by the encrypted, account-bound Memory_Store; tests
 * inject a pure in-memory store so accepted settings round-trip without I/O.
 */
export interface SettingsStore {
  /** Persist a user's settings, keyed by `settings.user_id`. */
  save(settings: Settings): void;
  /** Load a user's persisted settings, or `undefined` if none have been saved. */
  load(userId: string): Settings | undefined;
}

/** Deep-copy Settings so stored and returned values cannot be mutated externally. */
function cloneSettings(settings: Settings): Settings {
  return {
    ...settings,
    emotion_trigger_conditions: [...settings.emotion_trigger_conditions],
  };
}

/**
 * Create a pure, in-memory {@link SettingsStore}. Saves and loads deep copies so
 * stored state is isolated from callers; deterministic and free of I/O, suitable
 * for property tests of the persistence round-trip (R6.4).
 */
export function createInMemorySettingsStore(): SettingsStore {
  const byUser = new Map<string, Settings>();
  return {
    save(settings: Settings): void {
      byUser.set(settings.user_id, cloneSettings(settings));
    },
    load(userId: string): Settings | undefined {
      const found = byUser.get(userId);
      return found === undefined ? undefined : cloneSettings(found);
    },
  };
}

/**
 * Validate `input` and, only if it is fully valid, persist it through the
 * injected `store` (R6.4). Invalid input is rejected and the store is left
 * unchanged. Returns the validation result so callers can surface per-field
 * errors. The persisted value is the validated, normalized Settings, so an
 * accepted value round-trips: `loadSettings(store, x.user_id)` deep-equals the
 * validated `x`.
 */
export function saveSettings(
  store: SettingsStore,
  input: SettingsInput,
): SettingsValidationResult {
  const result = validateSettings(input);
  if (result.ok) {
    store.save(result.value);
  }
  return result;
}

/**
 * Load a user's persisted settings, falling back to {@link defaultSettings} when
 * the user has none persisted yet (R6.4). Deterministic for a given store state
 * and `userId`.
 */
export function loadSettings(store: SettingsStore, userId: string): Settings {
  return store.load(userId) ?? defaultSettings(userId);
}
