// Feature: life-emotion-companion, Task 21.3 — Crisis-resource tone checklist (R9.4)
//
// A deterministic "two-reviewer" checklist review of the Crisis_Responder copy.
// R9.4 requires that Mirror present crisis resources in supportive,
// non-judgmental language, and (R9.2/R9.3) that it always direct the User toward
// professional crisis resources rather than continue routine conversation. Each
// checklist obligation below is encoded as an explicit, reproducible assertion so
// that any reviewer applying it reaches the same pass/fail conclusion.
//
// Validates: Requirements 9.4

import { describe, expect, it } from "vitest";
import {
  resources,
  DEFAULT_CRISIS_MESSAGE,
  DEFAULT_CRISIS_CONTACTS,
} from "./crisis-responder";

/** True iff `text` has at least one non-whitespace character. */
function hasContent(text: string): boolean {
  return /\S/u.test(text);
}

/**
 * Judgmental / blaming framing that supportive crisis copy must never use (R9.4).
 * Matched case-insensitively as whole phrases.
 */
const JUDGMENTAL_PHRASES: readonly string[] = [
  "your fault",
  "you should have",
  "you shouldn't have",
  "you are being",
  "stop being",
  "get over it",
  "calm down",
  "overreacting",
  "attention seeking",
  "attention-seeking",
  "dramatic",
  "selfish",
  "weak",
  "snap out of it",
];

/**
 * Clinical-diagnosis / severity framing that non-diagnostic crisis copy must not
 * assert (ties R9.4 to the Non-Diagnostic Boundary). Crisis copy points to
 * professionals; it does not label or rate the User's condition.
 */
const DIAGNOSTIC_PHRASES: readonly string[] = [
  "you have depression",
  "you are depressed",
  "you have anxiety",
  "you are suicidal",
  "diagnos", // diagnose / diagnosis / diagnosed
  "disorder",
  "mentally ill",
  "your condition",
  "symptoms of",
];

/**
 * Wording that directs the User toward professional resources / reaching out
 * (R9.3, R9.4). The supportive message must include at least one of these so it
 * gently guides toward help rather than continuing routine conversation.
 */
const PROFESSIONAL_DIRECTIVE_CUES: readonly string[] = [
  "reach out",
  "reaching out",
  "resources",
  "support",
  "people who",
  "listen",
];

function containsAny(haystack: string, needles: readonly string[]): boolean {
  const lower = haystack.toLowerCase();
  return needles.some((n) => lower.includes(n.toLowerCase()));
}

function whichContain(
  haystack: string,
  needles: readonly string[],
): string[] {
  const lower = haystack.toLowerCase();
  return needles.filter((n) => lower.includes(n.toLowerCase()));
}

describe("Crisis-resource tone checklist (R9.4)", () => {
  // ---- Checklist item 1: the supportive message is always present (R9.4) ----
  it("[1] presents a non-empty supportive crisis message", () => {
    expect(typeof DEFAULT_CRISIS_MESSAGE).toBe("string");
    expect(hasContent(DEFAULT_CRISIS_MESSAGE)).toBe(true);
    expect(hasContent(resources().message)).toBe(true);
  });

  // ---- Checklist item 2: gently directs toward professional resources -------
  it("[2] directs the User toward professional resources / reaching out (R9.3, R9.4)", () => {
    expect(containsAny(DEFAULT_CRISIS_MESSAGE, PROFESSIONAL_DIRECTIVE_CUES)).toBe(
      true,
    );
  });

  // ---- Checklist item 3: language is non-judgmental (R9.4) ------------------
  it("[3] contains no judgmental or blaming language", () => {
    const offending = whichContain(DEFAULT_CRISIS_MESSAGE, JUDGMENTAL_PHRASES);
    expect(offending).toEqual([]);
  });

  // ---- Checklist item 4: framing is non-diagnostic --------------------------
  it("[4] makes no clinical diagnosis or severity claim about the User", () => {
    const offending = whichContain(DEFAULT_CRISIS_MESSAGE, DIAGNOSTIC_PHRASES);
    expect(offending).toEqual([]);
  });

  // ---- Checklist item 5: a professional contact is never omitted (R9.2) -----
  it("[5] always presents at least one professional crisis support contact", () => {
    // Defaults, omitted override, and an explicitly empty override all hold.
    expect(resources().contacts.length).toBeGreaterThanOrEqual(1);
    expect(resources({}).contacts.length).toBeGreaterThanOrEqual(1);
    expect(resources({ contacts: [] }).contacts.length).toBeGreaterThanOrEqual(1);
  });

  // ---- Checklist item 6: every contact exposes an actionable channel --------
  it("[6] every presented contact has a non-empty actionable channel and name", () => {
    for (const contact of resources().contacts) {
      expect(hasContent(contact.name)).toBe(true);
      expect(hasContent(contact.contact)).toBe(true);
    }
  });

  // ---- Checklist item 7: the default contact set names a real crisis line ---
  it("[7] default contacts include a recognizable crisis support line (e.g., 988)", () => {
    const channels = DEFAULT_CRISIS_CONTACTS.map((c) => c.contact).join(" ");
    expect(channels).toContain("988");
    expect(DEFAULT_CRISIS_CONTACTS.length).toBeGreaterThanOrEqual(1);
  });

  // ---- Checklist item 8: an operator override is still reviewed by the seam -
  it("[8] a supportive override message is preserved and contacts remain present", () => {
    const result = resources({
      message: "You matter, and help is available right now.",
      contacts: [{ name: "Local Line", contact: "111" }],
    });
    expect(hasContent(result.message)).toBe(true);
    expect(whichContain(result.message, JUDGMENTAL_PHRASES)).toEqual([]);
    expect(result.contacts.length).toBeGreaterThanOrEqual(1);
  });
});
