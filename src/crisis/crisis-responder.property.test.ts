// Feature: life-emotion-companion, Property 24: Crisis responses always provide a professional contact
//
// Property 24: For any options — omitted entirely, a blank/whitespace-only
// message, an empty contacts list, or arbitrary non-empty overrides — the
// resources(...) builder ALWAYS returns a non-empty supportive `message`
// string AND a `contacts` list with at least one entry, where every contact
// exposes a non-empty actionable contact channel. This is the R9.2 guarantee
// that a crisis response always presents at least one professional crisis
// support contact, alongside the R9.4 supportive, non-empty message.
//
// Validates: Requirements 9.2, 9.4

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  resources,
  type CrisisContact,
  type CrisisResourcesOptions,
} from "./crisis-responder";

/** True iff `text` has at least one non-whitespace character. */
function hasContent(text: string): boolean {
  return /\S/u.test(text);
}

/**
 * An arbitrary non-empty contact: name and contact channel are constrained to
 * carry at least one non-whitespace character so a valid override genuinely
 * supplies a reachable channel. `description` is optionally present.
 */
const nonEmptyContact: fc.Arbitrary<CrisisContact> = fc.record(
  {
    name: fc.string({ minLength: 1 }).filter(hasContent),
    contact: fc.string({ minLength: 1 }).filter(hasContent),
    description: fc.option(fc.string(), { nil: undefined }),
  },
  { requiredKeys: ["name", "contact"] },
);

/**
 * Arbitrary options spanning every relevant shape:
 * - `message`: omitted, blank/whitespace-only (must fall back), or arbitrary.
 * - `contacts`: omitted, empty (must fall back), or a non-empty override.
 */
const options: fc.Arbitrary<CrisisResourcesOptions> = fc.record(
  {
    message: fc.oneof(
      fc.constant(undefined),
      fc.constantFrom("", "   ", "\t\n", " \u00a0 "), // blank -> fallback
      fc.string(), // arbitrary, may or may not have content
    ),
    contacts: fc.oneof(
      fc.constant(undefined),
      fc.constant([] as CrisisContact[]), // empty -> fallback
      fc.array(nonEmptyContact, { minLength: 1, maxLength: 5 }), // override
    ),
  },
  { requiredKeys: [] },
);

describe("Property 24: Crisis responses always provide a professional contact", () => {
  it("always returns a non-empty message and at least one contact with a non-empty channel", () => {
    fc.assert(
      fc.property(options, (opts) => {
        const result = resources(opts);

        // R9.4: the supportive message is always a non-empty string.
        expect(typeof result.message).toBe("string");
        expect(hasContent(result.message)).toBe(true);

        // R9.2: at least one crisis support contact is always present...
        expect(Array.isArray(result.contacts)).toBe(true);
        expect(result.contacts.length).toBeGreaterThanOrEqual(1);

        // ...and every presented contact exposes a non-empty actionable channel.
        for (const contact of result.contacts) {
          expect(typeof contact.contact).toBe("string");
          expect(hasContent(contact.contact)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("holds when called with no options at all (defaults guarantee a contact)", () => {
    const result = resources();
    expect(hasContent(result.message)).toBe(true);
    expect(result.contacts.length).toBeGreaterThanOrEqual(1);
    expect(result.contacts.every((c) => hasContent(c.contact))).toBe(true);
  });
});
