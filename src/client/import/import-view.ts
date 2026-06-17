/**
 * Chat-Import view-model — framework-light, deterministic state and rendering
 * for Mirror's import screen (R14.1, R14.2, R14.9).
 *
 * The view lets the User upload a chat-record file and runs it through the
 * Chat_Import orchestration, then surfaces the outcome:
 *
 *  - On success it reports the imported vs skipped message counts (R14.9) with a
 *    plain confirmation message.
 *  - On a typed rejection it shows the orchestrator's rejection message — which
 *    already states the supported formats / per-import caps as applicable
 *    (R14.2, R14.6, R14.13, R14.14) — alongside the machine-readable reason.
 *  - On any unexpected failure it never throws; instead it settles into an
 *    `"error"` state carrying a retry-able message so the User can try again.
 *
 * Determinism & isolation: the orchestration is INJECTED as `deps.import` rather
 * than constructed here, so the view carries no persistence, LLM, or cost wiring
 * of its own and is trivially testable. All state transitions are pure functions
 * over the previous result; {@link runImport} is the only async seam and it
 * catches everything. The optional {@link renderImport} helper uses a minimal
 * structural element type so this module type-checks regardless of whether the
 * ambient DOM lib is present.
 */

import type { ImportResult } from "@/types/index";

// ---------------------------------------------------------------------------
// View state (data)
// ---------------------------------------------------------------------------

/** Lifecycle of a single import attempt as reflected in the view. */
export type ImportStatus = "idle" | "importing" | "done" | "rejected" | "error";

/**
 * The view-model state for the Chat-Import screen.
 *
 *  - `idle`      — no import attempted yet.
 *  - `importing` — an import is in flight (transient; set before awaiting).
 *  - `done`      — the import committed; `imported`/`skipped` carry the counts (R14.9).
 *  - `rejected`  — the orchestrator rejected the import; `message` is its reason text (R14.2).
 *  - `error`     — an unexpected failure; `message` is a retry-able prompt.
 */
export interface ImportViewState {
  status: ImportStatus;
  /** Human-readable success, rejection, or error message (absent when idle/importing). */
  message?: string;
  /** Count of successfully imported messages (present on `done`, R14.9). */
  imported?: number;
  /** Count of skipped messages (present on `done`, R14.9). */
  skipped?: number;
}

/**
 * The file the User uploaded, as handed to {@link runImport}. `rawBytes` is the
 * total input size in bytes used by the orchestration's cap enforcement (R14.6);
 * when omitted the orchestration derives it from `content`.
 */
export interface ImportFileInput {
  filename: string;
  content: string;
  rawBytes?: number;
}

/**
 * The shape the injected orchestration returns. Only the {@link ImportResult} is
 * consulted by the view; any cost/budget bookkeeping the orchestrator threads is
 * intentionally ignored here.
 */
export interface ImportInvocationOutcome {
  result: ImportResult;
}

/**
 * Collaborators injected into {@link runImport}. `import` is the bound
 * Chat_Import orchestration call — the view supplies only the uploaded file and
 * receives the orchestration outcome, never constructing the orchestrator's own
 * persistence/LLM/cost dependencies.
 */
export interface RunImportDeps {
  import: (input: ImportFileInput) => Promise<ImportInvocationOutcome>;
}

/** The retry-able message shown when an import fails unexpectedly. */
export const IMPORT_ERROR_MESSAGE =
  "Something went wrong while importing your chat record. Please try again.";

// ---------------------------------------------------------------------------
// Pure transitions
// ---------------------------------------------------------------------------

/** The initial, nothing-attempted state. */
export const IDLE_STATE: ImportViewState = { status: "idle" };

/**
 * The transient in-flight state, set before awaiting the orchestration. Pure so
 * a UI can render a spinner deterministically before {@link runImport} resolves.
 */
export function beginImport(): ImportViewState {
  return { status: "importing" };
}

/**
 * Projects an {@link ImportResult} onto the view state (pure, total).
 *
 * On success it surfaces the imported vs skipped counts and a confirmation
 * message (R14.9). On a typed rejection it carries the orchestrator's own
 * message verbatim — which states the supported formats / caps as applicable
 * (R14.2) — leaving the counts absent.
 */
export function stateFromResult(result: ImportResult): ImportViewState {
  if (result.ok) {
    const { imported, skipped } = result;
    return {
      status: "done",
      imported,
      skipped,
      message: `Imported ${imported} ${plural(imported, "message", "messages")}; skipped ${skipped} ${plural(skipped, "message", "messages")}.`,
    };
  }
  return { status: "rejected", message: result.message };
}

/** The unexpected-failure state, carrying a retry-able message. */
export function errorState(message: string = IMPORT_ERROR_MESSAGE): ImportViewState {
  return { status: "error", message };
}

/**
 * Runs one import attempt: invokes the injected orchestration with the uploaded
 * file and projects the outcome onto the view state.
 *
 * Never throws — any rejection of the injected call (or unexpected error) is
 * caught and turned into an `"error"` state with a retry-able message. A typed
 * orchestration rejection (`result.ok === false`) is a normal outcome, surfaced
 * as `"rejected"` with the orchestrator's message (R14.2); a success is surfaced
 * as `"done"` with the imported/skipped counts (R14.9).
 *
 * @returns The updated {@link ImportViewState} for the attempt.
 */
export async function runImport(
  fileInput: ImportFileInput,
  deps: RunImportDeps,
): Promise<ImportViewState> {
  try {
    const outcome = await deps.import(fileInput);
    return stateFromResult(outcome.result);
  } catch {
    return errorState();
  }
}

/** Singular/plural helper for count messaging. */
function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

// ---------------------------------------------------------------------------
// Optional rendering (minimal structural element types — no DOM lib reliance)
// ---------------------------------------------------------------------------

/**
 * Minimal structural shape of a renderable element. Deliberately does NOT depend
 * on the ambient DOM lib so this module type-checks even where `"DOM"` is absent
 * from `lib`. A real `HTMLElement` is structurally assignable to this.
 */
export interface ImportElement {
  /** Replaced wholesale when the view renders its content. */
  textContent: string | null;
  /** Optional ARIA/status hook so the rendered outcome can be announced. */
  setAttribute?: (name: string, value: string) => void;
}

/** What {@link renderImport} wrote into the container, for assertions. */
export interface RenderedImport {
  /** The status the view rendered. */
  status: ImportStatus;
  /** The text written into the container. */
  text: string;
}

/**
 * Renders the current {@link ImportViewState} into a structural container. Thin
 * by design — it projects the already-computed state as text and marks the
 * container with status semantics so the outcome can be announced.
 *
 *  - `done`     → the imported/skipped counts message (R14.9).
 *  - `rejected` → the orchestrator's rejection message (R14.2).
 *  - `error`    → the retry-able error message.
 *  - `importing`/`idle` → a neutral status line.
 *
 * @param container A structural element to render into.
 * @param state The view state to project.
 * @returns A {@link RenderedImport} describing what was rendered.
 */
export function renderImport(
  container: ImportElement,
  state: ImportViewState,
): RenderedImport {
  const text = textForState(state);
  container.textContent = text;
  if (container.setAttribute !== undefined) {
    container.setAttribute("role", "status");
    // Errors and rejections are assertive; routine progress is polite.
    const live = state.status === "error" || state.status === "rejected" ? "assertive" : "polite";
    container.setAttribute("aria-live", live);
    container.setAttribute("data-import-status", state.status);
  }
  return { status: state.status, text };
}

/** The text projected for a given state (pure). */
function textForState(state: ImportViewState): string {
  switch (state.status) {
    case "idle":
      return "Choose a chat-record file to import.";
    case "importing":
      return "Importing your chat record\u2026";
    case "done":
      return (
        state.message ??
        `Imported ${state.imported ?? 0} messages; skipped ${state.skipped ?? 0}.`
      );
    case "rejected":
    case "error":
      return state.message ?? IMPORT_ERROR_MESSAGE;
  }
}
