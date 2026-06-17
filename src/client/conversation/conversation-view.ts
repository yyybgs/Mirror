/**
 * Conversation view — the framework-light (vanilla TypeScript) view-model and
 * renderer backing Mirror's multi-turn empathetic dialogue (R3.1, R3.3).
 *
 * The view's job is narrow and deterministic: own the conversation's
 * multi-turn {@link ConversationTurn} history, thread it through the
 * {@link ConversationEngine}, and surface the latest empathetic reply for
 * display. All of the model-backed reasoning — empathy, grounding, the
 * non-directive framing — lives in the engine; this module never constructs an
 * engine, never performs I/O, and never calls a model directly. Instead the
 * engine's `respond` is *injected* as {@link ConversationResponder} so the
 * view-model's message-threading logic stays pure and testable.
 *
 * Three things are exported:
 *
 *  - {@link createConversationState} — builds the initial, empty
 *    {@link ConversationViewState} for a User's conversation.
 *
 *  - {@link sendMessage} — the pure (modulo the injected async `respond`)
 *    state transition for one User turn. It calls the injected engine with the
 *    current history plus the new message and returns a *new* state carrying the
 *    engine's returned history (the multi-turn context carried forward, R3.3)
 *    and the latest assistant reply (R3.1). It never mutates its input and never
 *    throws: a failed engine outcome (`generationFailed`) is surfaced as a
 *    status, not an exception.
 *
 *  - {@link renderConversation} — projects a {@link ConversationViewState} into
 *    a minimal structural container, listing each turn (user / assistant) for
 *    display. DOM usage is intentionally minimal and typed structurally (see
 *    {@link ConversationContainer}) so the module type-checks and runs without
 *    depending on any DOM global.
 *
 * Because {@link sendMessage} returns a fresh state and the input is never
 * mutated, tests can drive several turns in sequence and assert that the history
 * grows monotonically across turns.
 */

import type {
  ConversationRequest,
  ConversationResponse,
  ConversationTurn,
} from "@/conversation/conversation-engine";
import type { MemoryRecord } from "@/retrieval/memory-retriever";
import type { SupportingRecordId } from "@/types/index";

/**
 * Lifecycle status of the conversation view.
 *
 *  - `"idle"`      — no turn has been exchanged yet (fresh conversation).
 *  - `"sending"`   — a User turn is in flight (set via {@link beginSending}).
 *  - `"ready"`     — the engine returned an empathetic reply for the last turn.
 *  - `"failed"`    — the engine reported `generationFailed` for the last turn;
 *                    a safe fallback reply is still present and the conversation
 *                    can continue (R3 resilience).
 */
export type ConversationStatus = "idle" | "sending" | "ready" | "failed";

/**
 * The immutable view-model state for one conversation.
 *
 * `history` is the multi-turn transcript threaded across turns (R3.3); it is the
 * exact history the {@link ConversationEngine} returned for the most recent turn,
 * so it already includes both the User's message and the engine's reply.
 * `latestReply` mirrors the most recent assistant turn's text for convenient
 * display (R3.1).
 */
export interface ConversationViewState {
  /** Account the conversation belongs to. */
  readonly userId: string;
  /** The multi-turn conversation transcript carried forward across turns (R3.3). */
  readonly history: readonly ConversationTurn[];
  /** Current lifecycle status of the view. */
  readonly status: ConversationStatus;
  /** The latest empathetic assistant reply, if any (R3.1). */
  readonly latestReply?: string;
}

/**
 * The injected engine seam: the {@link ConversationEngine}'s `respond`.
 *
 * The view depends only on this function shape, not on a concrete engine, so the
 * engine (and its LLM gateway, grounding, etc.) is supplied from the outside and
 * the view's threading logic can be exercised with a tiny stand-in.
 */
export type ConversationResponder = (
  request: ConversationRequest,
) => Promise<ConversationResponse>;

/**
 * Dependencies for {@link sendMessage}: the injected engine `respond` plus the
 * optional prior-memory context for this turn.
 */
export interface SendMessageDeps {
  /** The injected engine respond (R3.1–R3.5). */
  readonly respond: ConversationResponder;
  /** The current Retrieval_Set for this turn; may be empty/omitted (R3.2, R3.5). */
  readonly retrieved?: readonly MemoryRecord[];
  /** Record ids explicitly cited as supporting, passed through to the engine (R18.4). */
  readonly citedSupportingIds?: readonly SupportingRecordId[];
}

/**
 * Build the initial, empty state for a User's conversation.
 *
 * Pure and deterministic; performs no I/O. The returned state has an empty
 * history and `"idle"` status.
 *
 * @param userId The account the conversation belongs to.
 * @returns A fresh {@link ConversationViewState}.
 */
export function createConversationState(userId: string): ConversationViewState {
  return { userId, history: [], status: "idle" };
}

/**
 * Mark the view as having a turn in flight, without changing the transcript.
 *
 * This is an optional convenience for a UI that wants to reflect a pending
 * request (e.g. disable the input) before {@link sendMessage}'s promise
 * resolves. Pure and non-mutating: it returns a new state with `status` set to
 * `"sending"` and the history unchanged.
 *
 * @param state The current view state.
 * @returns A new state with `"sending"` status.
 */
export function beginSending(state: ConversationViewState): ConversationViewState {
  return { ...state, status: "sending" };
}

/**
 * Send one User message and fold the engine's reply into a new state (R3.1, R3.3).
 *
 * The transition:
 *  1. Calls the injected `deps.respond` with the *current* history and the new
 *     message (plus any retrieved memory / cited ids for this turn). The engine
 *     appends the User's message and its own reply to the history it returns, so
 *     the view does not append turns itself — it adopts the engine's returned
 *     history, keeping the multi-turn context threaded forward (R3.3).
 *  2. Produces a new state carrying that returned history and the latest
 *     assistant reply for display (R3.1).
 *  3. Maps a recoverable engine failure (`generationFailed`) to the `"failed"`
 *     status. The engine never throws for a provider/validation problem — it
 *     returns a safe fallback reply and an extended history — so the
 *     conversation can continue. This function likewise never throws for that
 *     case.
 *
 * A blank message (empty or whitespace-only) is a no-op: the engine is not
 * called and the input state is returned unchanged, so an accidental empty
 * submit cannot pollute the transcript.
 *
 * The input `state` is never mutated; a fresh {@link ConversationViewState} is
 * returned.
 *
 * @param state The current view state.
 * @param message The User's latest message.
 * @param deps The injected engine `respond` and optional per-turn context.
 * @returns The updated view state after this turn.
 */
export async function sendMessage(
  state: ConversationViewState,
  message: string,
  deps: SendMessageDeps,
): Promise<ConversationViewState> {
  if (message.trim().length === 0) {
    return state;
  }

  const response = await deps.respond({
    userId: state.userId,
    message,
    history: state.history,
    retrieved: deps.retrieved,
    citedSupportingIds: deps.citedSupportingIds,
  });

  return {
    userId: state.userId,
    history: response.history,
    status: response.generationFailed ? "failed" : "ready",
    latestReply: response.text,
  };
}

/**
 * The minimal structural surface {@link renderConversation} needs from its
 * target container. Declared locally rather than relying on `HTMLElement` so the
 * module is decoupled from any DOM global; any object exposing a writable
 * `innerHTML` string — including a real DOM element — satisfies it.
 */
export interface ConversationContainer {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
}

/**
 * Render the conversation transcript into a structural container for display.
 *
 * Lists every turn in order, labelling each by role (user / assistant), and
 * surfaces an empty-state hint when the conversation has not started. When the
 * last turn failed to generate, a status note is shown alongside the (fallback)
 * reply so the User understands the reply is a graceful degradation rather than
 * a normal answer.
 *
 * The function builds markup as a string and assigns it to `container.innerHTML`;
 * it touches no DOM globals and does not mutate `state`. Returns the same
 * container for chaining.
 *
 * @param container A structural element to render into.
 * @param state The conversation state to project.
 * @returns The same `container`.
 */
export function renderConversation(
  container: ConversationContainer,
  state: ConversationViewState,
): ConversationContainer {
  const turns = state.history
    .map((turn) => {
      const roleClass = turn.role === "user" ? "is-user" : "is-assistant";
      const label = turn.role === "user" ? "You" : "Mirror";
      return [
        `<li class="mirror-conversation__turn ${roleClass}" data-role="${turn.role}">`,
        `<span class="mirror-conversation__role">${escapeHtml(label)}</span>`,
        `<span class="mirror-conversation__text">${escapeHtml(turn.text)}</span>`,
        "</li>",
      ].join("");
    })
    .join("");

  const body =
    state.history.length > 0
      ? `<ol class="mirror-conversation__thread">${turns}</ol>`
      : '<p class="mirror-conversation__empty">Start the conversation whenever you\u2019re ready.</p>';

  const statusNote =
    state.status === "failed"
      ? '<p class="mirror-conversation__status" role="alert">Mirror had trouble responding. You can try again.</p>'
      : "";

  container.innerHTML = [
    '<section class="mirror-conversation" aria-label="Conversation">',
    body,
    statusNote,
    "</section>",
  ].join("");

  return container;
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
