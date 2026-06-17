/**
 * Settings view-model — the framework-light client surface for Mirror's
 * Proactive_Care and privacy controls (R6.4, R8.2, R8.3).
 *
 * The User controls when and how often Mirror may reach out, plus a couple of
 * model-budget knobs, and may export or delete their own data. This module
 * realizes that screen without any UI framework and without relying on the
 * ambient DOM globals:
 *
 *  - {@link renderSettings} is a PURE projector that writes the configurable
 *    Proactive_Care fields — the master enable toggle (R6.3, R6.4), the
 *    inactivity threshold (R6.1) and the rolling-24h care-frequency limit (R6.2,
 *    R6.4), plus the grounding/retrieval budget knobs — together with a privacy
 *    section exposing Export-all (R8.3), Delete-all (R8.2) and a single-Entry
 *    delete (R8.2). Numeric controls render their `min`/`max` from the canonical
 *    {@link SETTINGS_BOUNDS}, and any supplied per-field validation errors are
 *    surfaced inline. It assigns markup to a minimal structural container and
 *    never touches DOM globals, so it type-checks without the DOM lib and runs
 *    against a tiny test stub.
 *
 *  - {@link createSettingsController} wires the user controls to INJECTED seams:
 *    a {@link SettingsStore} for settings persistence (driven through the
 *    already-tested {@link validateSettings} / {@link saveSettings} pair, R6.4)
 *    and three async data-management delegates mirroring the Memory_Store API —
 *    `exportAll` (R8.3), `deleteAll` and `deleteEntry` (R8.2). The view never
 *    constructs a real store; it folds each delegate's outcome back into its
 *    state and re-derives the settings for re-render. No handler throws: a
 *    rejected delegate or invalid input is surfaced as a discriminated result,
 *    never an exception.
 *
 * All persistence and validation logic lives in the injected seams and the pure
 * `@/settings/settings` module, so this view is straightforward to exercise
 * without a DOM, a live store, or any I/O.
 */

import type { Settings } from "@/types/index";
import {
  SETTINGS_BOUNDS,
  saveSettings,
  loadSettings,
  type IntegerBound,
  type SettingsFieldError,
  type SettingsInput,
  type SettingsStore,
} from "@/settings/settings";

// ---------------------------------------------------------------------------
// Control surface (delegates to injected persistence + Memory_Store seams)
// ---------------------------------------------------------------------------

/**
 * The injected seams the Settings view delegates to (R6.4, R8.2, R8.3).
 *
 * Settings persistence flows through the narrow, mockable {@link SettingsStore}
 * (the controller drives it via the pure {@link saveSettings} / {@link
 * loadSettings} helpers, so accepted settings round-trip and invalid input is
 * rejected with per-field reasons, R6.4). The three data-management delegates
 * mirror the Memory_Store API exactly and are bound by the caller to the real
 * encrypted store, so the view itself constructs nothing:
 *
 *  - {@link SettingsViewControls.exportAll} returns the User's complete data as
 *    a serialized, human-readable document (R8.3);
 *  - {@link SettingsViewControls.deleteAll} permanently erases ALL of the User's
 *    data — an irreversible action (R8.2);
 *  - {@link SettingsViewControls.deleteEntry} permanently erases a single Entry
 *    and its solely-derived records (R8.2).
 */
export interface SettingsViewControls {
  /** Persistence seam for Settings, keyed by `user_id` (R6.4). */
  readonly store: SettingsStore;
  /** Export the User's complete data as a serialized document (R8.3). */
  exportAll(userId: string): Promise<string>;
  /** Permanently erase ALL of the User's data — irreversible (R8.2). */
  deleteAll(userId: string): Promise<void>;
  /** Permanently erase a single Entry and its solely-derived records (R8.2). */
  deleteEntry(userId: string, entryId: string): Promise<void>;
}

/** How a control handler concluded. */
export type SettingsStatus = "ok" | "invalid" | "error";

/**
 * The result of an {@link SettingsController.updateSettings} call (R6.4). Always
 * carries the controller's current {@link Settings} so the caller can re-render
 * regardless of outcome:
 *
 *  - `"ok"` — the input validated and was persisted; `settings` is the new value.
 *  - `"invalid"` — validation failed; `errors` enumerates every offending field
 *    and `settings` is unchanged.
 *  - `"error"` — the persistence seam threw; `error` describes it and `settings`
 *    is unchanged.
 */
export interface UpdateSettingsResult {
  /** Outcome discriminant. */
  readonly status: SettingsStatus;
  /** The controller's current settings (new value on `"ok"`, else unchanged). */
  readonly settings: Settings;
  /** Per-field validation failures, present iff `status === "invalid"`. */
  readonly errors?: readonly SettingsFieldError[];
  /** Human-readable failure message, present iff `status === "error"`. */
  readonly error?: string;
}

/**
 * The result of {@link SettingsController.exportData} (R8.3). On success carries
 * the serialized export document; on failure carries the error message. Never
 * an exception.
 */
export interface ExportDataResult {
  /** `"ok"` when the export delegate resolved; `"error"` when it threw. */
  readonly status: "ok" | "error";
  /** The serialized export document, present iff `status === "ok"`. */
  readonly data?: string;
  /** Human-readable failure message, present iff `status === "error"`. */
  readonly error?: string;
}

/**
 * The result of a privacy deletion handler — {@link
 * SettingsController.deleteAllData} or {@link SettingsController.deleteEntry}
 * (R8.2). Carries the controller's current settings so the caller can re-render.
 */
export interface DeleteDataResult {
  /** `"ok"` when the deletion delegate resolved; `"error"` when it threw. */
  readonly status: "ok" | "error";
  /** The controller's current settings (unchanged by deletion). */
  readonly settings: Settings;
  /** Human-readable failure message, present iff `status === "error"`. */
  readonly error?: string;
}

/**
 * A stateful view controller that holds the current {@link Settings} and
 * delegates each user action to the injected seams, re-deriving its state after
 * every action for re-render (R6.4, R8.2, R8.3). No method throws.
 */
export interface SettingsController {
  /** The current Settings being edited. */
  getSettings(): Settings;
  /**
   * Validate `input` (merged over the current settings) and, only if valid,
   * persist it; adopt the validated value on success (R6.4). Returns per-field
   * errors on validation failure and never throws.
   */
  updateSettings(input: SettingsInput): UpdateSettingsResult;
  /** Export the User's complete data via the injected delegate (R8.3). */
  exportData(): Promise<ExportDataResult>;
  /** Permanently erase ALL of the User's data via the injected delegate (R8.2). */
  deleteAllData(): Promise<DeleteDataResult>;
  /** Permanently erase a single Entry via the injected delegate (R8.2). */
  deleteEntry(entryId: string): Promise<DeleteDataResult>;
}

/** Extract a human-readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : "Unknown error";
}

/**
 * Create a {@link SettingsController} bound to its injected seams (R6.4, R8.2,
 * R8.3).
 *
 * The controller owns the current Settings. {@link
 * SettingsController.updateSettings} merges the caller's partial input over the
 * current value (so a single-field edit never resets the others to defaults),
 * runs it through {@link saveSettings} — which validates and only then persists
 * to the injected {@link SettingsStore} — and adopts the validated value on
 * success, returning per-field errors otherwise. The three privacy handlers
 * delegate to the injected Memory_Store-shaped functions and re-derive the
 * controller's settings from the store for re-render. Every handler catches a
 * failing delegate and reports `status: "error"` rather than throwing; the
 * controller's state is left unchanged on error.
 *
 * @param initialSettings The Settings to edit (its `user_id` scopes all seams).
 * @param controls The injected persistence and data-management seams.
 */
export function createSettingsController(
  initialSettings: Settings,
  controls: SettingsViewControls,
): SettingsController {
  let settings: Settings = initialSettings;

  return {
    getSettings: () => settings,

    updateSettings(input: SettingsInput): UpdateSettingsResult {
      try {
        // Merge over the current settings so a partial edit (e.g. one field)
        // preserves the others rather than defaulting them (R6.4).
        const merged: SettingsInput = { ...settings, ...input };
        const result = saveSettings(controls.store, merged);
        if (result.ok) {
          settings = result.value;
          return { status: "ok", settings };
        }
        return { status: "invalid", settings, errors: result.errors };
      } catch (error) {
        return { status: "error", settings, error: errorMessage(error) };
      }
    },

    async exportData(): Promise<ExportDataResult> {
      try {
        const data = await controls.exportAll(settings.user_id);
        return { status: "ok", data };
      } catch (error) {
        return { status: "error", error: errorMessage(error) };
      }
    },

    async deleteAllData(): Promise<DeleteDataResult> {
      try {
        await controls.deleteAll(settings.user_id);
        // Settings persist independently of memory records; re-derive from the
        // store so the re-render reflects current persisted state (R8.2).
        settings = loadSettings(controls.store, settings.user_id);
        return { status: "ok", settings };
      } catch (error) {
        return { status: "error", settings, error: errorMessage(error) };
      }
    },

    async deleteEntry(entryId: string): Promise<DeleteDataResult> {
      try {
        await controls.deleteEntry(settings.user_id, entryId);
        settings = loadSettings(controls.store, settings.user_id);
        return { status: "ok", settings };
      } catch (error) {
        return { status: "error", settings, error: errorMessage(error) };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Rendering (minimal structural element types — no DOM-global reliance)
// ---------------------------------------------------------------------------

/**
 * The minimal structural surface {@link renderSettings} needs from its target
 * container. Declared locally (rather than relying on `HTMLElement`) so this
 * module type-checks regardless of whether the DOM lib is configured. Any object
 * exposing a writable `innerHTML` string — including a real DOM element —
 * satisfies this contract.
 */
export interface SettingsContainer {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
}

/** Options for {@link renderSettings}. */
export interface RenderSettingsOptions {
  /**
   * Per-field validation failures to surface inline (e.g. the `errors` from a
   * prior {@link UpdateSettingsResult} with `status: "invalid"`). Each error is
   * rendered next to its field, keyed by `data-error-for` (R6.4).
   */
  readonly errors?: readonly SettingsFieldError[];
}

/** Escape a string for safe interpolation into HTML attribute/text contexts. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Render a human-readable description of a field-level validation failure. */
function describeError(error: SettingsFieldError): string {
  switch (error.reason) {
    case "missing":
      return "This value is required.";
    case "not_a_boolean":
      return "Must be on or off.";
    case "not_a_string":
      return "Must be text.";
    case "not_a_string_array":
      return "Must be a list of text values.";
    case "not_an_integer":
      return "Must be a whole number.";
    case "out_of_range": {
      const bound = error.bound;
      if (bound === undefined) {
        return "Out of range.";
      }
      return bound.max === undefined
        ? `Must be at least ${bound.min}.`
        : `Must be between ${bound.min} and ${bound.max}.`;
    }
    default:
      return "Invalid value.";
  }
}

/** Render the inline error note for a field, or an empty string when none. */
function renderFieldError(
  field: string,
  errors: readonly SettingsFieldError[],
): string {
  const match = errors.find((e) => e.field === field);
  if (match === undefined) {
    return "";
  }
  return `<span class="mirror-settings__error" role="alert" data-error-for="${escapeHtml(
    field,
  )}">${escapeHtml(describeError(match))}</span>`;
}

/** Render the `min`/`max` attribute fragment for a bounded numeric input. */
function boundAttributes(bound: IntegerBound): string {
  const min = ` min="${escapeHtml(String(bound.min))}"`;
  const max = bound.max === undefined ? "" : ` max="${escapeHtml(String(bound.max))}"`;
  return `${min}${max}`;
}

/** Render one labelled, bounded integer field with its inline error (if any). */
function renderNumericField(
  field: string,
  label: string,
  help: string,
  value: number,
  bound: IntegerBound,
  errors: readonly SettingsFieldError[],
): string {
  return [
    `<div class="mirror-settings__field" data-field="${escapeHtml(field)}">`,
    `<label class="mirror-settings__label" for="mirror-settings-${escapeHtml(field)}">`,
    escapeHtml(label),
    "</label>",
    `<input class="mirror-settings__number" type="number" inputmode="numeric" step="1"`,
    ` id="mirror-settings-${escapeHtml(field)}" name="${escapeHtml(field)}"`,
    ` data-input="${escapeHtml(field)}"`,
    boundAttributes(bound),
    ` value="${escapeHtml(String(value))}">`,
    `<span class="mirror-settings__help">${escapeHtml(help)}</span>`,
    renderFieldError(field, errors),
    "</div>",
  ].join("");
}

/**
 * Render the Settings view into a minimal structural container (R6.4, R8.2,
 * R8.3).
 *
 * Lays out, in order: the Proactive_Care master toggle (R6.3, R6.4); the
 * inactivity threshold (R6.1) and rolling-24h care-frequency limit (R6.2, R6.4),
 * each carrying the `min`/`max` from {@link SETTINGS_BOUNDS}; the grounding and
 * retrieval budget knobs; and a privacy section with Export-all (R8.3),
 * Delete-all (R8.2, flagged as a permanent, irreversible action in its copy) and
 * a single-Entry delete (R8.2). Any supplied per-field validation errors render
 * inline next to their field, keyed by `data-error-for`. Every interactive
 * element carries a `data-*` hook for testability.
 *
 * The function builds the markup as a string and assigns it to the container's
 * `innerHTML`; it touches no DOM globals, so it runs anywhere a {@link
 * SettingsContainer} is supplied (a real element, or a test stub). Returns the
 * same container for chaining; neither the settings nor the options are mutated.
 *
 * @param container A structural element to render into.
 * @param settings The current Settings to display.
 * @param options Optional inline validation errors to surface.
 * @returns The same `container`.
 */
export function renderSettings(
  container: SettingsContainer,
  settings: Settings,
  options: RenderSettingsOptions = {},
): SettingsContainer {
  const errors = options.errors ?? [];
  const checked = settings.proactive_care_enabled ? " checked" : "";

  const careToggle = [
    `<div class="mirror-settings__field" data-field="proactive_care_enabled">`,
    `<label class="mirror-settings__label" for="mirror-settings-proactive_care_enabled">`,
    "Proactive care",
    "</label>",
    `<input class="mirror-settings__toggle" type="checkbox"`,
    ` id="mirror-settings-proactive_care_enabled" name="proactive_care_enabled"`,
    ` data-input="proactive_care_enabled"${checked}>`,
    `<span class="mirror-settings__help">Let Mirror gently reach out when you've been quiet or a pattern surfaces.</span>`,
    renderFieldError("proactive_care_enabled", errors),
    "</div>",
  ].join("");

  const careSection = [
    `<section class="mirror-settings__section" data-section="proactive-care">`,
    `<h3 class="mirror-settings__section-title">Proactive care</h3>`,
    careToggle,
    renderNumericField(
      "inactivity_threshold_hours",
      "Inactivity threshold (hours)",
      "How long you can be quiet before Mirror may check in.",
      settings.inactivity_threshold_hours,
      SETTINGS_BOUNDS.inactivity_threshold_hours,
      errors,
    ),
    renderNumericField(
      "care_frequency_limit",
      "Care frequency limit (per 24h)",
      "Most outreach messages Mirror may send in any rolling 24-hour window.",
      settings.care_frequency_limit,
      SETTINGS_BOUNDS.care_frequency_limit,
      errors,
    ),
    "</section>",
  ].join("");

  const budgetSection = [
    `<section class="mirror-settings__section" data-section="reflection">`,
    `<h3 class="mirror-settings__section-title">Reflection</h3>`,
    renderNumericField(
      "minimum_grounding_threshold",
      "Minimum grounding threshold",
      "Fewest related records before Mirror reflects a leaning back to you.",
      settings.minimum_grounding_threshold,
      SETTINGS_BOUNDS.minimum_grounding_threshold,
      errors,
    ),
    renderNumericField(
      "retrieval_limit",
      "Retrieval limit",
      "Most prior memories Mirror draws on when reflecting.",
      settings.retrieval_limit,
      SETTINGS_BOUNDS.retrieval_limit,
      errors,
    ),
    "</section>",
  ].join("");

  const privacySection = [
    `<section class="mirror-settings__section" data-section="privacy">`,
    `<h3 class="mirror-settings__section-title">Your data &amp; privacy</h3>`,
    `<div class="mirror-settings__field" data-field="export">`,
    `<button class="mirror-settings__export" type="button" data-action="export-all">Export all my data</button>`,
    `<span class="mirror-settings__help">Download everything Mirror remembers as a readable file.</span>`,
    "</div>",
    `<div class="mirror-settings__field" data-field="delete-entry">`,
    `<label class="mirror-settings__label" for="mirror-settings-delete-entry">Delete a single entry</label>`,
    `<input class="mirror-settings__text" type="text" id="mirror-settings-delete-entry"`,
    ` name="delete_entry_id" data-input="delete-entry-id" placeholder="Entry ID">`,
    `<button class="mirror-settings__delete-entry" type="button" data-action="delete-entry">Delete this entry</button>`,
    `<span class="mirror-settings__help">Permanently removes that entry and anything derived only from it.</span>`,
    "</div>",
    `<div class="mirror-settings__field mirror-settings__field--danger" data-field="delete-all">`,
    `<button class="mirror-settings__delete-all" type="button" data-action="delete-all" data-destructive="true">Delete all my data</button>`,
    `<span class="mirror-settings__help mirror-settings__help--danger" role="note">This permanently erases everything Mirror remembers about you. It cannot be undone.</span>`,
    "</div>",
    "</section>",
  ].join("");

  container.innerHTML = [
    `<div class="mirror-settings" data-user-id="${escapeHtml(settings.user_id)}">`,
    `<header class="mirror-settings__header"><h2 class="mirror-settings__title">Settings</h2></header>`,
    careSection,
    budgetSection,
    privacySection,
    "</div>",
  ].join("");

  return container;
}
