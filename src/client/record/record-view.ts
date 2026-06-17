/**
 * Record / Confide View — the framework-light view-model backing Mirror's
 * primary "record an event or feeling" surface (R1.1-R1.6, R13.1, R13.2).
 *
 * This module owns the *pure, testable* logic of the Record view and keeps the
 * actual DOM rendering thin and structural. It does three things:
 *
 *  1. **Client-side validation** ({@link validateDraft}). Before anything is
 *     submitted, the draft's free-form text is checked by the EntryValidator
 *     (1..5000 Unicode code points, non-whitespace content — R1.2-R1.4) AND its
 *     0..9 Image_Attachments are checked by the ImageAttachmentValidator
 *     (count/size/format — R13.1, R13.2). The combined result carries the
 *     current character count so the UI can surface it (R1.4) and a single
 *     image message naming the count/size/format limits on failure (R13.2).
 *
 *  2. **Submission through the ingest pipeline** ({@link submitDraft}). The
 *     pipeline (`ingestEntry`) is injected as a `submit` function rather than
 *     imported as a concrete store, so the view-model stays decoupled from
 *     persistence and is trivially testable. On success the result carries the
 *     confirmation to display (R1.5) and the caller clears the draft; on
 *     validation failure the entered text is RETAINED and the message surfaced
 *     (R1.3, R1.4, R13.2); on save failure (the injected submit throws/rejects)
 *     the unsent text is RETAINED and a retry-able error is returned (R1.6).
 *
 *  3. **State + pure transitions** ({@link RecordViewState} and the reducers
 *     below). The view's state is an immutable value advanced by pure
 *     functions, so a test can assert — for example — that the text is retained
 *     after a validation or save failure and cleared only after a confirmed
 *     save.
 *
 * The module performs no I/O and no LLM calls, and it does not rely on DOM
 * global types: the optional {@link renderRecordView} helper uses a minimal
 * structural element type so the module type-checks regardless of whether the
 * ambient DOM lib is configured.
 */

import { validate as validateEntryText, countCharacters, MAX_ENTRY_CODE_POINTS } from "@/validation/entry-validator";
import {
  validate as validateImageSet,
  MAX_IMAGES_PER_ENTRY,
  MAX_IMAGE_SIZE_LABEL,
  ACCEPTED_IMAGE_FORMATS,
} from "@/image/image-validator";
import type { CandidateImageAttachment } from "@/image/image-validator";
import type { IngestInput, IngestResult, IngestConfirmation } from "@/pipeline/ingest-pipeline";
import type { CrisisResources } from "@/crisis/crisis-responder";

// ---------------------------------------------------------------------------
// Draft & validation model
// ---------------------------------------------------------------------------

/**
 * A candidate Image_Attachment as the Record view knows it before submission:
 * just the two properties the ImageAttachmentValidator inspects (R13.1, R13.2).
 * `format` is a plain `string` because it is precisely the untrusted value the
 * validator must screen against the accepted set.
 */
export type DraftAttachment = CandidateImageAttachment;

/**
 * The user's in-progress Entry: free-form text plus 0..9 attachments. This is
 * the unit {@link validateDraft} and {@link submitDraft} operate on.
 */
export interface RecordDraft {
  /** Free-form Entry text (R1.2). */
  text: string;
  /** 0..9 candidate Image_Attachments (R13.1). */
  attachments: readonly DraftAttachment[];
}

/**
 * The combined outcome of validating a {@link RecordDraft}.
 *
 * - `ok` is `true` only when BOTH the text and the attachment set validate.
 * - `charCount` is always the current Unicode code-point count of the text, so
 *   the UI can show "N / 5000" live and surface it on rejection (R1.4).
 * - `textError`, when present, is a ready-to-display message for an empty/
 *   whitespace-only Entry (R1.3) or an over-length Entry naming the maximum and
 *   the current count (R1.4).
 * - `imageError`, when present, is the validator's message naming the per-Entry
 *   count limit, the per-image size limit, and the accepted formats (R13.2).
 */
export interface DraftValidation {
  ok: boolean;
  charCount: number;
  textError?: string;
  imageError?: string;
}

/** Message shown when an Entry has no non-whitespace content (R1.3). */
export const EMPTY_TEXT_MESSAGE =
  "Please write something before saving \u2014 even a few words is enough.";

/**
 * Builds the over-length message naming the maximum length and the current
 * character count (R1.4). Pure and deterministic.
 */
export function tooLongMessage(charCount: number): string {
  return (
    `That's a little long \u2014 Entries can be at most ${MAX_ENTRY_CODE_POINTS} ` +
    `characters, and this one is ${charCount}. Try trimming it down.`
  );
}

/**
 * A ready-to-render hint enumerating the attachment limits (R13.1, R13.2), so
 * the view can communicate the count/size/format rules before the user trips
 * them.
 */
export const ATTACHMENT_LIMITS_HINT: string =
  `You can attach up to ${MAX_IMAGES_PER_ENTRY} images, each no larger than ` +
  `${MAX_IMAGE_SIZE_LABEL}, in these formats: ` +
  `${ACCEPTED_IMAGE_FORMATS.map((f) => f.toUpperCase()).join(", ")}.`;

/**
 * Run client-side validation over a draft (R1.2-R1.4, R13.1, R13.2).
 *
 * The text is validated by the EntryValidator and the attachments by the
 * ImageAttachmentValidator; the two results are combined. The returned
 * `charCount` is the text's code-point count regardless of outcome. A `textError`
 * carries the empty/too-long message together with that count; an `imageError`
 * carries the validator's count/size/format message. `ok` is `true` only when
 * neither error is present. Pure and deterministic; the input is not mutated.
 */
export function validateDraft(draft: RecordDraft): DraftValidation {
  const textResult = validateEntryText(draft.text);
  const imageResult = validateImageSet(draft.attachments);
  const charCount = textResult.charCount;

  let textError: string | undefined;
  if (!textResult.ok) {
    textError =
      textResult.reason === "empty" ? EMPTY_TEXT_MESSAGE : tooLongMessage(charCount);
  }

  const imageError = imageResult.ok ? undefined : imageResult.message;

  return {
    ok: textResult.ok && imageResult.ok,
    charCount,
    textError,
    imageError,
  };
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

/**
 * Dependencies for {@link submitDraft}. The ingest pipeline is injected as
 * `submit` so the view-model never imports a concrete store and remains
 * deterministic/testable.
 */
export interface SubmitDraftDeps {
  /** Account the Entry belongs to (R12.3 account binding). */
  userId: string;
  /**
   * The injected ingest entry point — in production a thin wrapper over
   * `ingestEntry`. May resolve with an ingested/crisis/rejected result or
   * reject/throw to signal a save failure (R1.6).
   */
  submit: (input: IngestInput) => Promise<IngestResult>;
  /**
   * Ids of the already-uploaded Image_Attachments for this draft, in order, if
   * any. The view-model treats attachment upload as an upstream concern; it
   * forwards the resulting ids to the pipeline (R13.1).
   */
  attachmentIds?: readonly string[];
}

/**
 * The discriminated outcome of attempting to submit a draft, which the view
 * renders directly.
 *
 *  - `validation_error` — client-side validation failed; the entered text is
 *    retained and the message(s) surfaced (R1.3, R1.4, R13.2). The pipeline was
 *    never called.
 *  - `confirmed` — the Entry was persisted; carries the confirmation to display
 *    within 2s of completion (R1.5). The caller clears the draft.
 *  - `crisis` — the input was screened as a crisis: crisis `resources` are
 *    surfaced instead of routine confirmation (R9.2-R9.4). The Entry was still
 *    persisted, so the draft is cleared.
 *  - `rejected` — the pipeline itself rejected the text on its defensive
 *    re-validation; the text is retained and a message surfaced (R1.3, R1.4).
 *  - `save_error` — the injected submit threw/rejected: the Memory_Store is
 *    unchanged, the unsent text is retained, and the error is retry-able (R1.6).
 */
export type SubmitDraftResult =
  | { kind: "validation_error"; validation: DraftValidation }
  | { kind: "confirmed"; confirmation: IngestConfirmation }
  | { kind: "crisis"; resources: CrisisResources }
  | { kind: "rejected"; reason: "empty" | "too_long"; message: string }
  | { kind: "save_error"; message: string; retryable: true };

/** Message shown when persistence does not complete and the user can retry (R1.6). */
export const SAVE_FAILED_MESSAGE =
  "Saving didn't complete \u2014 your words are still here. Please try again.";

/** Maps a pipeline `rejected` reason to a ready-to-display message (R1.3, R1.4). */
function rejectionMessage(reason: "empty" | "too_long", charCount: number): string {
  return reason === "empty" ? EMPTY_TEXT_MESSAGE : tooLongMessage(charCount);
}

/**
 * Validate and submit a draft through the injected ingest pipeline
 * (R1.1, R1.3-R1.6, R13.1, R13.2).
 *
 * Control flow:
 *  1. Validate the draft locally. On failure, return `validation_error` WITHOUT
 *     calling the pipeline, so the entered text is retained and the message is
 *     surfaced (R1.3, R1.4, R13.2).
 *  2. Otherwise call the injected `submit`. A thrown/rejected promise is a save
 *     failure: return `save_error` with a retry-able flag and leave the caller
 *     to retain the unsent text (R1.6).
 *  3. Map the pipeline's result to a `confirmed` (R1.5), `crisis` (R9.x), or
 *     `rejected` (R1.3, R1.4) outcome the view renders.
 *
 * The function is otherwise pure: it does not mutate the draft or deps and its
 * behaviour is fully determined by the injected `submit`.
 */
export async function submitDraft(
  draft: RecordDraft,
  deps: SubmitDraftDeps,
): Promise<SubmitDraftResult> {
  const validation = validateDraft(draft);
  if (!validation.ok) {
    // R1.3/R1.4/R13.2: surface the message and retain text — never touch the store.
    return { kind: "validation_error", validation };
  }

  const input: IngestInput = {
    userId: deps.userId,
    text: draft.text,
    imageAttachmentIds:
      deps.attachmentIds !== undefined ? [...deps.attachmentIds] : undefined,
  };

  let result: IngestResult;
  try {
    result = await deps.submit(input);
  } catch {
    // R1.6: persistence did not complete — store unchanged, text retained, retry-able.
    return { kind: "save_error", message: SAVE_FAILED_MESSAGE, retryable: true };
  }

  switch (result.kind) {
    case "ingested":
      // R1.5: surface the confirmation; the caller clears the draft.
      return { kind: "confirmed", confirmation: result.confirmation };
    case "crisis":
      // R9.2-R9.4: present crisis resources rather than routine confirmation.
      return { kind: "crisis", resources: result.resources };
    case "rejected":
      // R1.3/R1.4: pipeline's defensive re-validation rejected the text.
      return {
        kind: "rejected",
        reason: result.reason,
        message: rejectionMessage(result.reason, validation.charCount),
      };
  }
}

// ---------------------------------------------------------------------------
// View state + pure transitions
// ---------------------------------------------------------------------------

/** The lifecycle status of the Record view. */
export type RecordStatus =
  | "editing" // composing; no outstanding error
  | "submitting" // a submit is in flight
  | "confirmed" // the Entry was persisted (R1.5)
  | "crisis" // crisis resources are being shown (R9.x)
  | "error"; // validation (R1.3/R1.4/R13.2) or save (R1.6) failure

/**
 * The immutable state of the Record view. Advanced only by the pure reducers
 * below, so tests can assert text retention/clearing across transitions.
 */
export interface RecordViewState {
  /** Current Entry text (retained across validation/save failures). */
  text: string;
  /** Current candidate attachments (retained across failures). */
  attachments: readonly DraftAttachment[];
  /** Lifecycle status. */
  status: RecordStatus;
  /** Current Unicode code-point count of `text` (R1.2, R1.4). */
  charCount: number;
  /** A ready-to-display error message when `status === "error"`. */
  error?: string;
  /** `true` when the current error is a retry-able save failure (R1.6). */
  retryable: boolean;
  /** The confirmation to display when `status === "confirmed"` (R1.5). */
  confirmation?: IngestConfirmation;
  /** The crisis resources to display when `status === "crisis"` (R9.x). */
  crisisResources?: CrisisResources;
}

/** The empty initial Record view state. */
export function initialRecordState(): RecordViewState {
  return {
    text: "",
    attachments: [],
    status: "editing",
    charCount: 0,
    retryable: false,
  };
}

/**
 * Replace the Entry text (recomputing the live character count) and return to a
 * clean `editing` status, clearing any prior error/confirmation. Pure.
 */
export function setText(state: RecordViewState, text: string): RecordViewState {
  return {
    ...state,
    text,
    charCount: countCharacters(text),
    status: "editing",
    error: undefined,
    retryable: false,
    confirmation: undefined,
    crisisResources: undefined,
  };
}

/**
 * Replace the candidate attachments and return to a clean `editing` status,
 * clearing any prior error/confirmation. Pure.
 */
export function setAttachments(
  state: RecordViewState,
  attachments: readonly DraftAttachment[],
): RecordViewState {
  return {
    ...state,
    attachments: [...attachments],
    status: "editing",
    error: undefined,
    retryable: false,
    confirmation: undefined,
    crisisResources: undefined,
  };
}

/** Project the current state into a {@link RecordDraft}. Pure. */
export function draftOf(state: RecordViewState): RecordDraft {
  return { text: state.text, attachments: state.attachments };
}

/** Mark a submit as in flight. Pure. */
export function beginSubmit(state: RecordViewState): RecordViewState {
  return { ...state, status: "submitting", error: undefined, retryable: false };
}

/**
 * Fold a {@link SubmitDraftResult} back into the view state (R1.3-R1.6, R9.x).
 *
 * Text-retention guarantee, expressed as pure transitions:
 *  - `validation_error`, `rejected`, `save_error` → text and attachments are
 *    RETAINED and an error message is set (R1.3, R1.4, R1.6, R13.2);
 *    `save_error` additionally marks the error retry-able.
 *  - `confirmed` → the draft is CLEARED and the confirmation stored (R1.5).
 *  - `crisis` → the draft is cleared (the Entry was persisted) and the crisis
 *    resources stored for display (R9.x).
 *
 * The input state is not mutated.
 */
export function applySubmitResult(
  state: RecordViewState,
  result: SubmitDraftResult,
): RecordViewState {
  switch (result.kind) {
    case "validation_error":
      return {
        ...state,
        status: "error",
        charCount: result.validation.charCount,
        error: result.validation.textError ?? result.validation.imageError,
        retryable: false,
        confirmation: undefined,
        crisisResources: undefined,
      };
    case "rejected":
      return {
        ...state,
        status: "error",
        error: result.message,
        retryable: false,
        confirmation: undefined,
        crisisResources: undefined,
      };
    case "save_error":
      return {
        ...state,
        status: "error",
        error: result.message,
        retryable: true,
        confirmation: undefined,
        crisisResources: undefined,
      };
    case "confirmed":
      return {
        ...initialRecordState(),
        status: "confirmed",
        confirmation: result.confirmation,
      };
    case "crisis":
      return {
        ...initialRecordState(),
        status: "crisis",
        crisisResources: result.resources,
      };
  }
}

/**
 * Convenience orchestration: submit the current state's draft and fold the
 * result back into state in one step (R1.3-R1.6). Returns the next state and
 * the raw result so the caller can both re-render and react (e.g. announce the
 * confirmation). The injected `submit` in `deps` is the only side effect.
 */
export async function submitFromState(
  state: RecordViewState,
  deps: SubmitDraftDeps,
): Promise<{ state: RecordViewState; result: SubmitDraftResult }> {
  const result = await submitDraft(draftOf(state), deps);
  return { state: applySubmitResult(state, result), result };
}

// ---------------------------------------------------------------------------
// Optional thin rendering (minimal structural element types — no DOM reliance)
// ---------------------------------------------------------------------------

/**
 * Minimal structural shape of the container the Record view renders into.
 * Deliberately does NOT depend on the ambient DOM lib; a real `HTMLElement` is
 * structurally assignable to this.
 */
export interface RecordElement {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
}

/**
 * Render a thin, accessible representation of the Record view state into a
 * structural container. The pure logic above is the source of truth; this
 * helper only projects state to markup (character count, any error, the
 * confirmation, or crisis resources). Returns the same container for chaining.
 */
export function renderRecordView(
  container: RecordElement,
  state: RecordViewState,
): RecordElement {
  const parts: string[] = [
    '<section class="mirror-record" aria-label="Record an event or feeling">',
    `<textarea class="mirror-record__text" aria-label="Your words" ` +
      `${state.status === "submitting" ? "disabled " : ""}>` +
      `${escapeHtml(state.text)}</textarea>`,
    `<p class="mirror-record__count" aria-live="polite">${state.charCount} / ${MAX_ENTRY_CODE_POINTS}</p>`,
    `<p class="mirror-record__hint">${escapeHtml(ATTACHMENT_LIMITS_HINT)}</p>`,
  ];

  if (state.status === "error" && state.error !== undefined) {
    const retry = state.retryable ? ' data-retryable="true"' : "";
    parts.push(
      `<p class="mirror-record__error" role="alert"${retry}>${escapeHtml(state.error)}</p>`,
    );
  }

  if (state.status === "confirmed" && state.confirmation !== undefined) {
    parts.push(
      `<p class="mirror-record__confirmation" role="status">${escapeHtml(
        state.confirmation.message,
      )}</p>`,
    );
  }

  if (state.status === "crisis" && state.crisisResources !== undefined) {
    parts.push(renderCrisisResources(state.crisisResources));
  }

  parts.push(
    `<button class="mirror-record__submit" type="button"${
      state.status === "submitting" ? " disabled" : ""
    }>Save</button>`,
    "</section>",
  );

  container.innerHTML = parts.join("");
  return container;
}

/** Project crisis resources into a supportive, non-judgmental block (R9.2-R9.4). */
function renderCrisisResources(resources: CrisisResources): string {
  const contacts = resources.contacts
    .map(
      (contact) =>
        `<li>${escapeHtml(contact.name)}: ${escapeHtml(contact.contact)}</li>`,
    )
    .join("");
  return [
    '<aside class="mirror-record__crisis" role="alert">',
    `<p>${escapeHtml(resources.message)}</p>`,
    `<ul>${contacts}</ul>`,
    "</aside>",
  ].join("");
}

/**
 * Escape a string for safe interpolation into HTML attribute and text contexts.
 * Pure and deterministic.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
