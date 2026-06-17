/**
 * Reflection / Guidance view — the framework-light client surface for Mirror's
 * Deliberation_Support output (R16.3, R16.4).
 *
 * When the User submits a Deliberation_Request ("I'm torn between A and B…") or
 * an explicit Guidance_Request ("what should I do?"), {@link reflect} from
 * `@/deliberation/deliberation-support` returns a discriminated {@link
 * ReflectResult}: either a {@link Reflection} (deliberation, R16.3), exactly one
 * {@link ReflectiveSuggestion} (guidance, R16.4, R16.5), or a non-producing
 * outcome (no request, crisis, insufficient history, over budget, or a
 * previously dismissed form). This module projects that union onto the screen
 * without any UI framework and without relying on the ambient DOM globals:
 *
 *  - {@link renderReflection} is a PURE projector. It writes markup for the given
 *    {@link ReflectResult} into a minimal structural container and returns it.
 *    For a `reflection` it renders the leaning, the framing observation, the
 *    weighed options, and the cited supporting records (R16.3, R16.8). For a
 *    `suggestion` it renders the inclination, the SINGLE Outcome_Projection
 *    explicitly labelled as one possibility (R16.5), and the cited supporting
 *    records (R16.4, R16.8). For every non-producing kind it renders a neutral,
 *    non-directive message — insufficient history shows the grounding count vs.
 *    the threshold (R16.13), crisis defers to crisis resources (R16.11), blocked
 *    notes the budget (R16.12), and none / dismissed-form show an empty state.
 *
 *  - {@link createReflectionController} is a thin, optional submit helper. It
 *    delegates the User's input to an INJECTED `reflect`-like function (which the
 *    caller binds to the real Deliberation_Support, closing over persona,
 *    snapshot, cost state, etc.), stores the latest {@link ReflectResult}, and
 *    re-derives nothing of its own — it simply hands the result back so the
 *    caller can re-render with {@link renderReflection}. The handler never
 *    throws: a failure from the delegate surfaces as a `status: "error"` result.
 *
 * The projection logic lives entirely in {@link renderReflection}, which touches
 * no DOM globals and performs no I/O, so it is trivial to exercise in tests with
 * a tiny stub container. The view never decides for the User; it only displays
 * what Deliberation_Support produced.
 */

import type {
  OutcomeProjection,
  Reflection,
  ReflectiveSuggestion,
  SupportingRecordId,
} from "@/types/index";
import type { ReflectResult } from "@/deliberation/deliberation-support";

// ---------------------------------------------------------------------------
// Rendering (minimal structural element types — no DOM-global reliance)
// ---------------------------------------------------------------------------

/**
 * The minimal structural surface {@link renderReflection} needs from its target
 * container. Declared locally (rather than relying on `HTMLElement`) so this
 * module type-checks regardless of whether the DOM lib is configured. Any object
 * exposing a writable `innerHTML` string — including a real DOM element —
 * satisfies this contract.
 */
export interface ReflectionContainer {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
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

/**
 * Render the list of cited supporting record ids that ground a reflective output
 * (R16.8). Each citation carries a `data-supporting-id` for traceability; an
 * empty list still renders its (empty) container so the structure is stable.
 */
function renderSupportingRecords(ids: readonly SupportingRecordId[]): string {
  const items = ids
    .map(
      (id) =>
        `<li class="mirror-reflection__citation" data-supporting-id="${escapeHtml(
          id,
        )}">${escapeHtml(id)}</li>`,
    )
    .join("");
  return [
    `<section class="mirror-reflection__citations" data-citation-count="${ids.length}">`,
    `<h4 class="mirror-reflection__citations-title">Drawn from your own records (${ids.length})</h4>`,
    `<ul class="mirror-reflection__citation-list">${items}</ul>`,
    "</section>",
  ].join("");
}

/**
 * Render the weighed options of a Deliberation_Request's Reflection. An empty
 * options list (the phrasing seam may not echo explicit options) renders an
 * empty list rather than being omitted, keeping the structure stable.
 */
function renderOptions(options: readonly string[]): string {
  const items = options
    .map(
      (option) =>
        `<li class="mirror-reflection__option">${escapeHtml(option)}</li>`,
    )
    .join("");
  return [
    `<section class="mirror-reflection__options" data-option-count="${options.length}">`,
    `<h4 class="mirror-reflection__options-title">Options you were weighing (${options.length})</h4>`,
    `<ul class="mirror-reflection__option-list">${items}</ul>`,
    "</section>",
  ].join("");
}

/**
 * Render a Reflection produced for a Deliberation_Request (R16.3): the leaning
 * the User's own patterns tend toward, the framing observation text, the weighed
 * options, and the cited supporting records (R16.8). The leaning and observation
 * are observations of the User's own modeled tendencies, never directives.
 */
function renderReflectionBody(reflection: Reflection): string {
  return [
    '<article class="mirror-reflection__output"',
    ' data-kind="reflection"',
    ` data-request-type="${escapeHtml(reflection.request_type)}"`,
    ` data-reflection-id="${escapeHtml(reflection.reflection_id)}">`,
    '<h3 class="mirror-reflection__heading">Reflecting your own patterns</h3>',
    `<p class="mirror-reflection__leaning" data-field="leaning">${escapeHtml(
      reflection.leaning,
    )}</p>`,
    `<p class="mirror-reflection__observation" data-field="observation">${escapeHtml(
      reflection.observation_text,
    )}</p>`,
    renderOptions(reflection.options),
    renderSupportingRecords(reflection.supporting_record_ids),
    "</article>",
  ].join("");
}

/**
 * Render the single Outcome_Projection of a Reflective_Suggestion (R16.5). The
 * projection is explicitly labelled as ONE possibility — never a guaranteed
 * result and never pressure to act — and is marked `data-marked-as-possibility`
 * to make that framing testable.
 */
function renderOutcomeProjection(projection: OutcomeProjection): string {
  return [
    '<section class="mirror-reflection__projection"',
    ' data-field="outcome-projection"',
    ` data-marked-as-possibility="${projection.marked_as_possibility}">`,
    '<h4 class="mirror-reflection__projection-title">One possibility</h4>',
    '<p class="mirror-reflection__projection-note">This is one possible outcome, not a guaranteed result or pressure to act.</p>',
    `<p class="mirror-reflection__projection-text">${escapeHtml(
      projection.description,
    )}</p>`,
    "</section>",
  ].join("");
}

/**
 * Render a Reflective_Suggestion produced for a Guidance_Request (R16.4): the
 * User's own likely inclination (an observation, not advice), the SINGLE
 * Outcome_Projection marked as a possibility (R16.5), and the cited supporting
 * records (R16.8).
 */
function renderSuggestionBody(suggestion: ReflectiveSuggestion): string {
  return [
    '<article class="mirror-reflection__output"',
    ' data-kind="suggestion"',
    ` data-request-type="${escapeHtml(suggestion.request_type)}"`,
    ` data-suggestion-id="${escapeHtml(suggestion.suggestion_id)}">`,
    '<h3 class="mirror-reflection__heading">Reflecting your own inclination</h3>',
    `<p class="mirror-reflection__inclination" data-field="inclination">${escapeHtml(
      suggestion.inclination_text,
    )}</p>`,
    renderOutcomeProjection(suggestion.outcome_projection),
    renderSupportingRecords(suggestion.supporting_record_ids),
    "</article>",
  ].join("");
}

/**
 * Render a neutral, non-directive message for a non-producing {@link
 * ReflectResult}. Each carries `data-kind` for testability:
 *
 *  - `none` / `dismissed_form` — a neutral empty state (R16.6, R16.14);
 *  - `crisis` — defers to crisis resources, no reflective output (R16.11);
 *  - `insufficient_history` — states there is not yet enough of the User's own
 *    history, surfacing the grounding count vs. the threshold (R16.13);
 *  - `blocked` — notes the reflective budget was reached (R16.12).
 */
function renderNonProducing(result: ReflectResult): string {
  let kind = "";
  let title = "";
  let message = "";
  let extraAttrs = "";

  switch (result.kind) {
    case "crisis":
      kind = "crisis";
      title = "Here for you";
      message =
        "It sounds like this may be a hard moment. Mirror is stepping back from reflection and pointing you toward crisis support resources instead.";
      break;
    case "insufficient_history":
      kind = "insufficient_history";
      title = "Not enough of your history yet";
      message = `Mirror doesn't yet have enough of your own records to reflect a leaning here — it has ${result.groundingCount} of the ${result.threshold} it looks for. As you record more, it will be able to reflect your patterns back to you.`;
      extraAttrs = ` data-grounding-count="${result.groundingCount}" data-threshold="${result.threshold}"`;
      break;
    case "blocked":
      kind = "blocked";
      title = "Reflection paused";
      message =
        "Mirror has reached its reflection budget for now, so it isn't generating a new reflection. You can try again a little later.";
      extraAttrs = ` data-reason="${escapeHtml(result.reason)}"`;
      break;
    case "dismissed_form":
      kind = "dismissed_form";
      title = "Nothing new to add";
      message =
        "Mirror would have reflected something close to what you've already set aside, so it isn't repeating it here.";
      break;
    case "none":
    default:
      kind = "none";
      title = "Nothing to reflect";
      message =
        "Share what you're weighing, or ask what you'd be inclined to do, and Mirror will reflect your own patterns back to you.";
      break;
  }

  return [
    `<div class="mirror-reflection__empty" data-kind="${escapeHtml(kind)}"${extraAttrs}>`,
    `<h3 class="mirror-reflection__empty-title">${escapeHtml(title)}</h3>`,
    `<p class="mirror-reflection__empty-message">${escapeHtml(message)}</p>`,
    "</div>",
  ].join("");
}

/**
 * Render a {@link ReflectResult} into a minimal structural container (R16.3,
 * R16.4).
 *
 * Dispatches on the discriminated `kind`:
 *
 *  - `reflection` → the deliberation Reflection: leaning, observation, weighed
 *    options, and cited supporting records (R16.3, R16.8);
 *  - `suggestion` → the guidance Reflective_Suggestion: inclination, the SINGLE
 *    possibility-marked Outcome_Projection, and cited supporting records (R16.4,
 *    R16.5, R16.8);
 *  - every other kind → a neutral, non-directive message via {@link
 *    renderNonProducing}.
 *
 * The outer wrapper carries `data-kind` (and `data-request-type` for produced
 * outputs) so callers and tests can assert which branch rendered. The function
 * builds the markup as a string and assigns it to the container's `innerHTML`;
 * it touches no DOM globals, so it runs anywhere a {@link ReflectionContainer}
 * is supplied (a real element, or a test stub). Returns the same container for
 * chaining; the input result is never mutated.
 *
 * @param container A structural element to render into.
 * @param result The discriminated outcome from Deliberation_Support's `reflect`.
 * @returns The same `container`.
 */
export function renderReflection(
  container: ReflectionContainer,
  result: ReflectResult,
): ReflectionContainer {
  let body: string;
  let requestTypeAttr = "";

  switch (result.kind) {
    case "reflection":
      body = renderReflectionBody(result.reflection);
      requestTypeAttr = ` data-request-type="${escapeHtml(result.reflection.request_type)}"`;
      break;
    case "suggestion":
      body = renderSuggestionBody(result.suggestion);
      requestTypeAttr = ` data-request-type="${escapeHtml(result.suggestion.request_type)}"`;
      break;
    default:
      body = renderNonProducing(result);
      break;
  }

  container.innerHTML = [
    `<div class="mirror-reflection" data-kind="${escapeHtml(result.kind)}"${requestTypeAttr}>`,
    '<header class="mirror-reflection__header">',
    '<h2 class="mirror-reflection__title">Reflection</h2>',
    "</header>",
    body,
    "</div>",
  ].join("");

  return container;
}

// ---------------------------------------------------------------------------
// Submit helper (delegates to an injected reflect-like function)
// ---------------------------------------------------------------------------

/**
 * The injected reflective seam the controller delegates to. The caller binds
 * this to the real Deliberation_Support — closing over the User's persona,
 * snapshot, cost state, threshold, and `now` — so the view never constructs any
 * of those itself; it only hands the User's input through. May be synchronous or
 * asynchronous; the controller awaits either form.
 */
export type ReflectSubmit = (input: string) => Promise<ReflectResult> | ReflectResult;

/** How a submit concluded. `"error"` means the injected seam threw. */
export type ReflectSubmitStatus = "ok" | "error";

/**
 * The result of a single {@link ReflectionController.submit}. It always carries
 * the latest {@link ReflectResult} the controller holds so the caller can
 * re-render immediately, regardless of outcome. On `"error"` the result is the
 * last successful one (or a `none` placeholder before any success) and {@link
 * ReflectSubmitResult.error} carries the message; the handler never throws.
 */
export interface ReflectSubmitResult {
  /** `"ok"` when the seam completed; `"error"` when it threw. */
  readonly status: ReflectSubmitStatus;
  /** The current result to render (unchanged from prior state on error). */
  readonly result: ReflectResult;
  /** Human-readable failure message, present iff `status === "error"`. */
  readonly error?: string;
}

/**
 * A thin, stateful submit controller that holds the latest {@link ReflectResult},
 * delegates each User submission to the injected reflective seam, and stores the
 * outcome for re-render. It performs no projection itself — pair it with {@link
 * renderReflection} to display {@link ReflectionController.getResult}.
 */
export interface ReflectionController {
  /** The latest result (a `none` placeholder before the first submission). */
  getResult(): ReflectResult;
  /** Submit the User's input through the injected seam and store the outcome. */
  submit(input: string): Promise<ReflectSubmitResult>;
}

/** Extract a human-readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : "Unknown error";
}

/**
 * Create a {@link ReflectionController} bound to an injected reflective seam
 * (R16.3, R16.4).
 *
 * The controller starts holding a `{ kind: "none" }` result. Each {@link
 * ReflectionController.submit} delegates to {@link ReflectSubmit}, stores the
 * returned {@link ReflectResult}, and reports it back so the caller can re-render
 * with {@link renderReflection}. No handler throws: any error from the seam is
 * caught and reported as `status: "error"` while the held result is left
 * unchanged.
 *
 * @param submit The injected reflective seam (bound to Deliberation_Support).
 * @param initialResult The result to hold before the first submission.
 */
export function createReflectionController(
  submit: ReflectSubmit,
  initialResult: ReflectResult = { kind: "none" },
): ReflectionController {
  let result: ReflectResult = initialResult;

  return {
    getResult: () => result,

    async submit(input: string): Promise<ReflectSubmitResult> {
      try {
        result = await submit(input);
        return { status: "ok", result };
      } catch (error) {
        return { status: "error", result, error: errorMessage(error) };
      }
    },
  };
}
