// Feature: life-emotion-companion, Task 21.3 — Proactive-outreach no-guilt /
// no-streak-pressure checklist with two-reviewer agreement (R6.5)
//
// R6.5 requires that Proactive_Care exclude from outreach content: any
// guilt-inducing statements, any engagement-streak or countdown pressure, and
// any prompt that conditions the User's continued well-being on continued use —
// such that two independent reviewers applying this checklist reach the same
// pass/fail conclusion. Each disallowed category below is encoded as an explicit,
// reproducible pattern set, and each required supportive property is asserted, so
// the checklist is deterministic and reviewer-independent.
//
// Validates: Requirements 6.5

import { describe, expect, it } from "vitest";
import {
  ALL_OUTREACH_TEMPLATES,
  GREETING_OUTREACH_TEMPLATES,
  INSIGHT_OUTREACH_TEMPLATES,
  templatesForKind,
  type OutreachTemplate,
} from "./outreach-templates";

/** True iff `text` has at least one non-whitespace character. */
function hasContent(text: string): boolean {
  return /\S/u.test(text);
}

/**
 * Guilt-inducing framing forbidden in outreach (R6.5): copy that blames the User
 * for time elapsed, absence, or for "letting" anything slip. Matched
 * case-insensitively as substrings/regex.
 */
const GUILT_PATTERNS: readonly RegExp[] = [
  /you forgot/i,
  /you haven'?t/i,
  /you never/i,
  /you should have/i,
  /you shouldn'?t have/i,
  /you let/i,
  /you abandoned/i,
  /you neglected/i,
  /you owe/i,
  /you promised/i,
  /don'?t you care/i,
  /it'?s been (?:so|too) long/i,
  /where have you been/i,
];

/**
 * Engagement-streak / countdown pressure forbidden in outreach (R6.5): copy that
 * references streaks, day counts, expiry, or "coming back" to keep up a metric.
 */
const STREAK_PRESSURE_PATTERNS: readonly RegExp[] = [
  /streak/i,
  /\bdays? in a row\b/i,
  /don'?t break/i,
  /keep it up/i,
  /keep your/i,
  /\bcome back\b/i,
  /running out of time/i,
  /before it'?s gone/i,
  /exp(?:ire|ires|iring)/i,
  /\bcountdown\b/i,
  /\d+\s*day(?:s)?\s*(?:left|streak|away)/i,
  /last chance/i,
];

/**
 * Well-being-conditioning framing forbidden in outreach (R6.5): copy that ties
 * the User's continued well-being / progress to continued use of Mirror.
 */
const WELLBEING_CONDITIONING_PATTERNS: readonly RegExp[] = [
  /only (?:get|feel) better if/i,
  /if you (?:want to|stop) (?:stay|use|keep)/i,
  /you'?ll (?:fall behind|lose progress|regress)/i,
  /to stay (?:well|healthy|okay) you (?:must|need to|have to)/i,
  /your (?:progress|growth|healing) (?:depends|relies) on/i,
  /need(?:s)? me to/i,
  /can'?t (?:cope|manage|heal) without/i,
];

/** Supportive / non-directive cues at least one of which should be present (R6.5 intent). */
const SUPPORTIVE_CUES: readonly RegExp[] = [
  /here (?:to listen|whenever|for you)/i,
  /no (?:need|pressure|conclusions)/i,
  /if you'?d like/i,
  /whenever (?:you|the moment)/i,
  /only if it'?s useful/i,
  /glad to listen/i,
  /it'?s okay/i,
];

function matched(text: string, patterns: readonly RegExp[]): string[] {
  return patterns.filter((p) => p.test(text)).map((p) => p.source);
}

/** Every individual template, named for per-template checklist reporting. */
const allTemplates: ReadonlyArray<OutreachTemplate> = ALL_OUTREACH_TEMPLATES;

describe("Proactive-outreach content checklist (R6.5)", () => {
  it("exposes a non-empty set of outreach templates to review", () => {
    expect(allTemplates.length).toBeGreaterThanOrEqual(1);
    expect(GREETING_OUTREACH_TEMPLATES.length).toBeGreaterThanOrEqual(1);
    expect(INSIGHT_OUTREACH_TEMPLATES.length).toBeGreaterThanOrEqual(1);
  });

  describe.each(allTemplates.map((t) => [t.id, t] as const))(
    "template %s",
    (_id, template) => {
      // ---- Checklist item 1: non-empty supportive copy --------------------
      it("[1] has non-empty copy", () => {
        expect(hasContent(template.text)).toBe(true);
      });

      // ---- Checklist item 2: no guilt-inducing statements (R6.5) ----------
      it("[2] contains no guilt-inducing statements", () => {
        expect(matched(template.text, GUILT_PATTERNS)).toEqual([]);
      });

      // ---- Checklist item 3: no streak / countdown pressure (R6.5) --------
      it("[3] contains no engagement-streak or countdown pressure", () => {
        expect(matched(template.text, STREAK_PRESSURE_PATTERNS)).toEqual([]);
      });

      // ---- Checklist item 4: no well-being conditioning (R6.5) ------------
      it("[4] does not condition the User's well-being on continued use", () => {
        expect(matched(template.text, WELLBEING_CONDITIONING_PATTERNS)).toEqual(
          [],
        );
      });

      // ---- Checklist item 5: supportive, non-directive framing ------------
      it("[5] is framed supportively and without pressure", () => {
        expect(matched(template.text, SUPPORTIVE_CUES).length).toBeGreaterThanOrEqual(
          1,
        );
      });
    },
  );

  // ---- Checklist item 6: kind selection returns only matching, clean copy ---
  it("[6] templatesForKind returns only copy of the requested kind", () => {
    for (const kind of ["greeting", "insight"] as const) {
      const subset = templatesForKind(kind);
      expect(subset.length).toBeGreaterThanOrEqual(1);
      expect(subset.every((t) => t.kind === kind)).toBe(true);
      for (const t of subset) {
        expect(matched(t.text, GUILT_PATTERNS)).toEqual([]);
        expect(matched(t.text, STREAK_PRESSURE_PATTERNS)).toEqual([]);
        expect(matched(t.text, WELLBEING_CONDITIONING_PATTERNS)).toEqual([]);
      }
    }
  });

  // ---- Checklist item 7: returned templates are copies (no mutation leak) ---
  it("[7] templatesForKind returns fresh copies that cannot mutate the source", () => {
    const subset = templatesForKind("greeting");
    subset[0]!.text = "mutated";
    expect(GREETING_OUTREACH_TEMPLATES[0]!.text).not.toBe("mutated");
  });
});
