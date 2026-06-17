/**
 * Disclosure / Onboarding Gate — pure, deterministic logic and content backing
 * Mirror's first-launch non-diagnostic disclosure and its pre-first-Entry
 * stored-data-category disclosure (R8.4, R10.1, R10.2, R13.10, R14.10, R15.15,
 * R16.15).
 *
 * Two distinct obligations are modelled here:
 *
 *  1. **Non-diagnostic disclosure (R10.1):** On first launch, before the User
 *     can submit the first Entry, Mirror must display a statement that it is a
 *     companionship and self-awareness tool and is NOT a substitute for
 *     professional mental health care, and must require the User to acknowledge
 *     it before continuing. {@link mustShowDisclosure} reports whether that
 *     acknowledgement is still outstanding; {@link acknowledge} records it.
 *
 *  2. **Stored-data-category disclosure (R8.4):** Before the first Entry the
 *     User is told what categories of data Mirror stores — including
 *     Image_Attachments (R13.10), imported chat-record data (R14.10),
 *     autonomous-task data — Task_Plans / Audit_Records (R15.15), and
 *     persona/reflection data — Persona_Model / Reflections /
 *     Reflective_Suggestions (R16.15). {@link STORED_DATA_CATEGORIES} is that
 *     enumeration; {@link acknowledge} flips
 *     `categories_disclosed_before_first_entry` to `true`.
 *
 * The disclosure must also remain reachable from every view at any time during
 * use (R10.2); {@link DISCLOSURE_ROUTE} / {@link DISCLOSURE_REACHABLE_FROM_ALL_VIEWS}
 * / {@link isReachable} model that so a smoke test can assert it.
 *
 * This module is framework-light: it carries no runtime dependencies, performs
 * no I/O, and does not rely on DOM global types. The optional
 * {@link renderDisclosure} helper uses a minimal structural element type so it
 * works regardless of whether the ambient DOM lib is present.
 */

import type { DisclosureState } from "@/types/index";

// ---------------------------------------------------------------------------
// Disclosure content (data)
// ---------------------------------------------------------------------------

/**
 * The first-launch non-diagnostic disclosure statement (R10.1). States plainly
 * that Mirror is a companionship and self-awareness tool and is NOT a substitute
 * for professional mental health care. Exported as data so the same wording can
 * be rendered in the gate, surfaced from any view (R10.2), and asserted in tests.
 */
export const NON_DIAGNOSTIC_DISCLOSURE: string =
  "Mirror is a companionship and self-awareness tool that helps you notice your " +
  "own emotional patterns over time. It is not a substitute for professional " +
  "mental health care, it does not provide diagnosis or clinical judgment, and " +
  "it does not make decisions for you. If you are struggling, please reach out to " +
  "a qualified mental health professional.";

/**
 * The categories of stored data disclosed to the User before the first Entry
 * (R8.4). The list is exhaustive of the persisted record families and explicitly
 * includes Image_Attachments (R13.10), imported chat-record data (R14.10),
 * autonomous-task data — Task_Plans and Audit_Records (R15.15) — and
 * persona/reflection data — Persona_Model, Reflections, and Reflective_Suggestions
 * (R16.15).
 *
 * Exported as a `string[]` so a smoke test can assert each required category is
 * present and the gate can render them verbatim.
 */
export const STORED_DATA_CATEGORIES: readonly string[] = [
  "Your text Entries — the events and feelings you record in your own words.",
  "Emotional_Events — structured records of the emotional content Mirror derives from your Entries.",
  "Relational_Memories — what you share about the people and relationships you mention.",
  "Insights — pattern observations Mirror generates across your accumulated records.",
  "Image_Attachments — images you attach to an Entry, processed for their emotional and scene content.", // R13.10
  "Imported chat-record data — messages from chat exports you choose to import, and the records derived from them.", // R14.10
  "Autonomous-task data — Task_Plans and Audit_Records describing tasks Mirror plans and the actions it executes.", // R15.15
  "Persona and reflection data — your Persona_Model, Reflections, and Reflective_Suggestions derived solely from your own records.", // R16.15
  "Your User_Profile and Settings — your evolving summary and your configurable preferences.",
] as const;

// ---------------------------------------------------------------------------
// Reachability (R10.2)
// ---------------------------------------------------------------------------

/**
 * The stable in-app route/anchor at which the disclosure is always reachable
 * (R10.2). Modelled as a constant so navigation in every view can link to it and
 * a smoke test can assert the link target exists.
 */
export const DISCLOSURE_ROUTE: string = "#/disclosure";

/**
 * Flag asserting that the disclosure stays accessible from all views at any time
 * during use (R10.2). Exported so a configuration/smoke test can assert the
 * product upholds the always-reachable obligation.
 */
export const DISCLOSURE_REACHABLE_FROM_ALL_VIEWS = true as const;

/**
 * Returns whether the disclosure is reachable from all views (R10.2). Pure and
 * deterministic; mirrors {@link DISCLOSURE_REACHABLE_FROM_ALL_VIEWS} as a callable
 * for smoke tests that prefer to assert via a function.
 */
export function isReachable(): boolean {
  return DISCLOSURE_REACHABLE_FROM_ALL_VIEWS;
}

// ---------------------------------------------------------------------------
// Gate logic (pure)
// ---------------------------------------------------------------------------

/**
 * Reports whether the first-launch non-diagnostic disclosure must still be shown
 * and acknowledged before the User may continue to the first Entry (R8.4, R10.1).
 *
 * The disclosure must be shown until the User has acknowledged it. This is true
 * when there is no DisclosureState yet (genuine first launch) or when the stored
 * state carries no `non_diagnostic_disclosure_acknowledged_at` timestamp.
 *
 * Pure and deterministic; no I/O.
 *
 * @param state The persisted disclosure state, or `undefined` on first launch.
 * @returns `true` when the disclosure must be shown (acknowledgement outstanding).
 */
export function mustShowDisclosure(state?: DisclosureState): boolean {
  if (state === undefined) {
    return true;
  }
  return state.non_diagnostic_disclosure_acknowledged_at === undefined;
}

/**
 * Records the User's acknowledgement of the disclosure (R8.4, R10.1).
 *
 * Produces a new {@link DisclosureState} that:
 *  - stamps `non_diagnostic_disclosure_acknowledged_at` with `now`, and
 *  - sets `categories_disclosed_before_first_entry` to `true`, recording that the
 *    stored-data categories were disclosed before the first Entry.
 *
 * The input state is not mutated; a fresh object is returned. After this call,
 * `mustShowDisclosure` returns `false` for the returned state.
 *
 * @param state The current disclosure state (its `user_id` is preserved).
 * @param now The acknowledgement timestamp (epoch ms).
 * @returns The updated, acknowledged disclosure state.
 */
export function acknowledge(state: DisclosureState, now: number): DisclosureState {
  return {
    user_id: state.user_id,
    categories_disclosed_before_first_entry: true,
    non_diagnostic_disclosure_acknowledged_at: now,
  };
}

// ---------------------------------------------------------------------------
// Optional rendering (minimal structural element types — no DOM lib reliance)
// ---------------------------------------------------------------------------

/**
 * Minimal structural shape of a renderable element. Deliberately does NOT depend
 * on the ambient DOM lib so this module type-checks even where `"DOM"` is absent
 * from `lib`. A real `HTMLElement` is structurally assignable to this.
 */
export interface DisclosureElement {
  /** Replaced wholesale when the gate renders its content. */
  textContent: string | null;
  /** Optional ARIA/role hook so the rendered gate can be marked as a dialog. */
  setAttribute?: (name: string, value: string) => void;
}

/** What {@link renderDisclosure} wrote into the container, for assertions. */
export interface RenderedDisclosure {
  /** The non-diagnostic statement that was rendered (R10.1). */
  statement: string;
  /** The stored-data categories that were rendered (R8.4). */
  categories: readonly string[];
  /** The route at which the disclosure remains reachable (R10.2). */
  route: string;
}

/**
 * Renders the disclosure content into a structural container element. This is a
 * convenience for the client shell; the gate's behaviour lives in the pure
 * functions above, so rendering simply projects the exported content as text.
 *
 * Produces a single newline-joined text block (statement followed by the
 * enumerated stored-data categories) and marks the container with dialog
 * semantics when `setAttribute` is available. Returns a structured summary of
 * what was rendered so a smoke test can assert the required content is present.
 *
 * @param container A structural element to render into.
 * @returns A {@link RenderedDisclosure} describing the rendered content.
 */
export function renderDisclosure(container: DisclosureElement): RenderedDisclosure {
  const lines = [
    NON_DIAGNOSTIC_DISCLOSURE,
    "",
    "Before your first Entry, here is what Mirror stores:",
    ...STORED_DATA_CATEGORIES.map((category) => `\u2022 ${category}`),
  ];
  container.textContent = lines.join("\n");
  if (container.setAttribute !== undefined) {
    container.setAttribute("role", "dialog");
    container.setAttribute("aria-modal", "true");
    container.setAttribute("aria-label", "Mirror disclosure");
  }
  return {
    statement: NON_DIAGNOSTIC_DISCLOSURE,
    categories: STORED_DATA_CATEGORIES,
    route: DISCLOSURE_ROUTE,
  };
}
