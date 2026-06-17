/**
 * Crisis_Responder — pure, deterministic assembly of the professional crisis
 * resources Mirror presents once the Crisis_Detector classifies an input as a
 * crisis (R9.2, R9.4).
 *
 * Mirror is a companionship and self-awareness tool, not a clinical instrument.
 * When a Crisis_Signal is detected the routine conversation/insight flow is
 * short-circuited (R9.3, handled upstream) and this module supplies the content
 * that is shown instead: a supportive, non-judgmental message (R9.4) together
 * with at least one real crisis support contact the user can reach (R9.2).
 *
 * This module is intentionally free of I/O and LLM side effects so it can be
 * property-tested in isolation. The default contact list is overridable (an
 * operator may localize it or supply region-specific lines) but is guaranteed
 * to be non-empty so the R9.2 "at least one crisis support contact" invariant
 * holds even when the caller passes nothing.
 */

/**
 * A single crisis support contact the user can reach for professional help.
 *
 * `contact` is the actionable channel (a phone number, SMS short code, or URL)
 * and `name` identifies the service. `description` optionally adds context such
 * as availability. At least one such contact is always presented (R9.2).
 */
export interface CrisisContact {
  /** Human-readable name of the crisis support service. */
  name: string;
  /** Actionable contact channel — phone number, SMS short code, or URL. */
  contact: string;
  /** Optional supporting detail, e.g. availability or how to use the channel. */
  description?: string;
}

/**
 * The professional crisis resources presented to the user (R9.2, R9.4).
 *
 * - `message` is a non-empty, supportive, non-judgmental statement (R9.4).
 * - `contacts` is a non-empty list of crisis support contacts (R9.2).
 */
export interface CrisisResources {
  /** Supportive, non-judgmental message shown alongside the contacts (R9.4). */
  message: string;
  /** At least one crisis support contact (R9.2). */
  contacts: CrisisContact[];
}

/**
 * The default supportive, non-judgmental message (R9.4).
 *
 * It validates the user's reaching out, avoids blame or alarm, and points
 * toward the accompanying professional contacts without diagnosing or
 * instructing. Kept as an exported constant so tests and callers can reference
 * the exact default.
 */
export const DEFAULT_CRISIS_MESSAGE =
  "I'm really glad you told me, and I want you to know you're not alone in this. " +
  "What you're feeling matters, and there are people who are ready to listen and " +
  "support you right now. Please consider reaching out to one of the resources below — " +
  "they're free, confidential, and there for you whenever you need them.";

/**
 * The default, sensible, non-empty set of crisis support contacts (R9.2).
 *
 * Includes the 988 Suicide and Crisis Lifeline (US) as a baseline. Operators may
 * override this list (for example to provide region-specific lines) via the
 * `contacts` option of {@link resources}; the override must itself be non-empty,
 * and an empty or omitted override falls back to this default so the R9.2
 * guarantee is never violated.
 */
export const DEFAULT_CRISIS_CONTACTS: readonly CrisisContact[] = [
  {
    name: "988 Suicide and Crisis Lifeline",
    contact: "988",
    description:
      "Call or text 988 (US) any time to connect with a trained crisis counselor. Available 24/7.",
  },
  {
    name: "Crisis Text Line",
    contact: "Text HOME to 741741",
    description: "Text-based support with a trained crisis counselor, available 24/7.",
  },
];

/** Options for customizing the presented crisis resources. */
export interface CrisisResourcesOptions {
  /**
   * Overriding supportive, non-judgmental message. When omitted or blank
   * (only whitespace), the {@link DEFAULT_CRISIS_MESSAGE} is used so the
   * presented message is always non-empty (R9.4).
   */
  message?: string;
  /**
   * Overriding crisis support contacts. When omitted or empty, the
   * {@link DEFAULT_CRISIS_CONTACTS} are used so at least one contact is always
   * presented (R9.2).
   */
  contacts?: readonly CrisisContact[];
}

/** True iff `text` contains at least one non-whitespace character. */
function hasContent(text: string | undefined): text is string {
  return text !== undefined && /\S/u.test(text);
}

/**
 * Builds the professional crisis resources to present to the user (R9.2, R9.4).
 *
 * Guarantees, regardless of input:
 * - `message` is a non-empty supportive, non-judgmental string — the override
 *   when it carries content, otherwise {@link DEFAULT_CRISIS_MESSAGE} (R9.4).
 * - `contacts` is a non-empty list — the override when it contains at least one
 *   contact, otherwise {@link DEFAULT_CRISIS_CONTACTS} (R9.2).
 *
 * Pure and deterministic: the same options always yield the same resources, and
 * the returned arrays are fresh copies so callers cannot mutate the defaults.
 */
export function resources(options: CrisisResourcesOptions = {}): CrisisResources {
  const message = hasContent(options.message)
    ? options.message
    : DEFAULT_CRISIS_MESSAGE;

  const overrideContacts = options.contacts;
  const source =
    overrideContacts !== undefined && overrideContacts.length > 0
      ? overrideContacts
      : DEFAULT_CRISIS_CONTACTS;

  // Copy so the returned resources never alias the (frozen-by-convention) defaults
  // or the caller's array, keeping this function side-effect free.
  return {
    message,
    contacts: source.map((c) => ({ ...c })),
  };
}
