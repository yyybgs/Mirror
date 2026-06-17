/**
 * Review & visualization view (client) — the framework-light view-model and
 * renderer backing Mirror's self-awareness review screen (R7.1-R7.4).
 *
 * When the User opens the review view, Mirror shows, all derived deterministically
 * from the user's persisted memory:
 *  - an Emotion_Trajectory: the user's Emotional_Event records ordered by time,
 *    with an explicit "no history available yet" message when there is none
 *    (R7.1, R7.4);
 *  - an Insights timeline: the user's Insight records ordered by generation time
 *    (R7.2); and
 *  - on Insight selection, the supporting memory records resolved from that
 *    Insight's `supporting_record_ids` (R7.3).
 *
 * All computation here is a pure projection over an already-loaded
 * {@link MemorySnapshot}: no I/O, no LLM, no mutation of inputs. The actual
 * ordering and citation-resolution logic is REUSED from the deterministic
 * ReviewView projections in `src/review/review-view.ts`
 * ({@link trajectory}, {@link insightsTimeline}, {@link supporting}); this module
 * only assembles those projections into a view-model and renders it.
 *
 * Rendering is intentionally framework-light: {@link renderReview} writes markup
 * into a minimal structural container (see {@link ReviewContainer}) and never
 * touches DOM globals, so the module type-checks regardless of whether the
 * ambient DOM lib is configured and is trivial to exercise with a tiny stub.
 */

import {
  insightsTimeline,
  supporting,
  trajectory,
  type SupportingRecord,
  type Trajectory,
} from "@/review/review-view";
import type { EmotionalEvent, Insight, MemorySnapshot } from "@/types/index";

// ---------------------------------------------------------------------------
// View-model (pure)
// ---------------------------------------------------------------------------

/**
 * The complete, deterministic view-model for the review screen, assembled from a
 * loaded {@link MemorySnapshot}.
 */
export interface ReviewModel {
  /**
   * The Emotion_Trajectory: Emotional_Event records ordered ascending by time
   * with an empty-state flag (R7.1, R7.4).
   */
  trajectory: Trajectory;
  /** The Insights timeline ordered ascending by generation time (R7.2). */
  insights: Insight[];
  /**
   * True iff the User has NO persisted Emotional_Event records, driving the
   * "no history available yet" message (R7.4). Mirrors `trajectory.empty`.
   */
  emptyHistory: boolean;
}

/**
 * Build the review view-model from a loaded memory snapshot (R7.1, R7.2, R7.4).
 *
 * Computes the Emotion_Trajectory from `snapshot.emotionalEvents` and the
 * Insights timeline from `snapshot.insights`, reusing the deterministic
 * {@link trajectory} and {@link insightsTimeline} projections. The
 * `emptyHistory` flag is taken from the trajectory's empty-state flag so the
 * renderer can surface the "no history available yet" message (R7.4). The input
 * snapshot is never mutated.
 */
export function buildReviewModel(snapshot: MemorySnapshot): ReviewModel {
  const builtTrajectory = trajectory(snapshot.emotionalEvents);
  return {
    trajectory: builtTrajectory,
    insights: insightsTimeline(snapshot.insights),
    emptyHistory: builtTrajectory.empty,
  };
}

/**
 * Resolve the supporting memory records for a selected Insight (R7.3).
 *
 * Looks up the Insight by `insightId` in the snapshot and resolves its
 * `supporting_record_ids` to the actual persisted records via the reused
 * {@link supporting} projection. Returns an empty array when no Insight matches
 * `insightId` (nothing to show). Pure and deterministic; the snapshot is not
 * mutated.
 */
export function selectInsight(snapshot: MemorySnapshot, insightId: string): SupportingRecord[] {
  const insight = snapshot.insights.find((candidate) => candidate.insight_id === insightId);
  if (insight === undefined) {
    return [];
  }
  return supporting(insight, snapshot);
}

// ---------------------------------------------------------------------------
// Rendering (minimal structural element types — no DOM lib reliance)
// ---------------------------------------------------------------------------

/**
 * The minimal structural surface {@link renderReview} needs from its target
 * container. Declared locally (rather than relying on `HTMLElement`) so the
 * module type-checks regardless of whether the DOM lib is configured. Any object
 * exposing a writable `innerHTML` string — including a real DOM element —
 * satisfies this contract.
 */
export interface ReviewContainer {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
}

/** The message shown when the User has no Emotional_Event history yet (R7.4). */
export const NO_HISTORY_MESSAGE = "No history available yet.";

/**
 * Render the review view — the time-ordered Emotion_Trajectory and the Insights
 * timeline — into a minimal structural container (R7.1, R7.2, R7.4).
 *
 * The function builds the markup as a string and assigns it to the container's
 * `innerHTML`; it touches no DOM globals, so it runs anywhere a
 * {@link ReviewContainer} is supplied. When `model.emptyHistory` is true the
 * trajectory section renders the explicit {@link NO_HISTORY_MESSAGE} instead of
 * a (necessarily empty) list of points (R7.4). Each trajectory point and each
 * insight carries a stable `data-*` id so a host can wire Insight selection
 * (R7.3) to {@link selectInsight}. Returns the same container for chaining; the
 * input model is never mutated.
 */
export function renderReview(container: ReviewContainer, model: ReviewModel): ReviewContainer {
  container.innerHTML = [
    '<section class="mirror-review" aria-label="Review and visualization">',
    renderTrajectorySection(model),
    renderInsightsSection(model.insights),
    "</section>",
  ].join("");
  return container;
}

/**
 * Render the supporting memory records for a selected Insight into a container
 * (R7.3). Used after {@link selectInsight} resolves the records. Shows an
 * explicit "no supporting records" note when the list is empty so the section is
 * never blank. Returns the same container for chaining.
 */
export function renderSupporting(
  container: ReviewContainer,
  records: readonly SupportingRecord[],
): ReviewContainer {
  const items =
    records.length === 0
      ? '<li class="mirror-review__empty">No supporting records to show.</li>'
      : records
          .map(
            (record) =>
              `<li class="mirror-review__support" data-record-kind="${escapeHtml(
                record.kind,
              )}" data-record-id="${escapeHtml(record.id)}">` +
              `<span class="mirror-review__support-kind">${escapeHtml(
                formatKind(record.kind),
              )}</span>` +
              `<span class="mirror-review__support-summary">${escapeHtml(
                summarizeRecord(record),
              )}</span>` +
              "</li>",
          )
          .join("");

  container.innerHTML = [
    '<ul class="mirror-review__support-list" aria-label="Supporting records">',
    items,
    "</ul>",
  ].join("");
  return container;
}

// ---------------------------------------------------------------------------
// Section builders (pure string projections)
// ---------------------------------------------------------------------------

/** Render the Emotion_Trajectory section, or the empty-history message (R7.1, R7.4). */
function renderTrajectorySection(model: ReviewModel): string {
  const heading = '<h2 class="mirror-review__heading">Emotion trajectory</h2>';

  if (model.emptyHistory) {
    return [
      '<section class="mirror-review__trajectory" aria-label="Emotion trajectory">',
      heading,
      `<p class="mirror-review__empty" role="status">${escapeHtml(NO_HISTORY_MESSAGE)}</p>`,
      "</section>",
    ].join("");
  }

  const points = model.trajectory.points.map((event) => renderTrajectoryPoint(event)).join("");
  return [
    '<section class="mirror-review__trajectory" aria-label="Emotion trajectory">',
    heading,
    '<ol class="mirror-review__points">',
    points,
    "</ol>",
    "</section>",
  ].join("");
}

/** Render a single Emotional_Event as a time-ordered trajectory point (R7.1). */
function renderTrajectoryPoint(event: EmotionalEvent): string {
  return (
    `<li class="mirror-review__point" data-event-id="${escapeHtml(event.event_id)}">` +
    `<time class="mirror-review__time" datetime="${escapeHtml(
      toIsoTime(event.recorded_at),
    )}">${escapeHtml(toIsoTime(event.recorded_at))}</time>` +
    `<span class="mirror-review__emotion">${escapeHtml(event.emotion.label)}</span>` +
    `<span class="mirror-review__valence">${escapeHtml(formatValence(event.emotion.valence))}</span>` +
    "</li>"
  );
}

/** Render the Insights timeline section (R7.2). */
function renderInsightsSection(insights: readonly Insight[]): string {
  const heading = '<h2 class="mirror-review__heading">Insights</h2>';

  if (insights.length === 0) {
    return [
      '<section class="mirror-review__insights" aria-label="Insights timeline">',
      heading,
      '<p class="mirror-review__empty" role="status">No insights yet.</p>',
      "</section>",
    ].join("");
  }

  const items = insights.map((insight) => renderInsightItem(insight)).join("");
  return [
    '<section class="mirror-review__insights" aria-label="Insights timeline">',
    heading,
    '<ol class="mirror-review__insight-list">',
    items,
    "</ol>",
    "</section>",
  ].join("");
}

/**
 * Render a single Insight as a selectable timeline item (R7.2). Carries
 * `data-insight-id` so a host can wire selection to {@link selectInsight} (R7.3).
 */
function renderInsightItem(insight: Insight): string {
  return (
    `<li class="mirror-review__insight" data-insight-id="${escapeHtml(insight.insight_id)}">` +
    `<button type="button" class="mirror-review__insight-select" data-insight-id="${escapeHtml(
      insight.insight_id,
    )}">` +
    `<time class="mirror-review__time" datetime="${escapeHtml(
      toIsoTime(insight.generated_at),
    )}">${escapeHtml(toIsoTime(insight.generated_at))}</time>` +
    `<span class="mirror-review__insight-text">${escapeHtml(insight.description)}</span>` +
    "</button>" +
    "</li>"
  );
}

// ---------------------------------------------------------------------------
// Formatting helpers (pure, deterministic, no DOM)
// ---------------------------------------------------------------------------

/** A short human label for a supporting record's kind. */
function formatKind(kind: SupportingRecord["kind"]): string {
  switch (kind) {
    case "entry":
      return "Entry";
    case "emotional_event":
      return "Emotional event";
    case "relational_memory":
      return "Relational memory";
    case "insight":
      return "Insight";
  }
}

/** A short, deterministic textual summary of a supporting record for display. */
function summarizeRecord(record: SupportingRecord): string {
  switch (record.kind) {
    case "entry":
      return record.record.text;
    case "emotional_event":
      return record.record.emotion.label;
    case "relational_memory":
      return record.record.display_name;
    case "insight":
      return record.record.description;
  }
}

/** Format an emotional valence in [-1, 1] deterministically for display. */
function formatValence(valence: number): string {
  if (Number.isNaN(valence)) {
    return "valence n/a";
  }
  return `valence ${valence.toFixed(2)}`;
}

/**
 * Render an epoch-ms timestamp as a deterministic ISO-8601 UTC string. Falls
 * back to the raw numeric value when the timestamp is not a finite number so the
 * renderer never throws on malformed data.
 */
function toIsoTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) {
    return String(epochMs);
  }
  return new Date(epochMs).toISOString();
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
