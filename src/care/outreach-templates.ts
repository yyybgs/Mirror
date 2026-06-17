/**
 * Proactive_Care outreach copy templates (R6.1, R6.5, R6.6).
 *
 * Proactive_Care may initiate contact with the User — a greeting after a period
 * of inactivity (R6.1) or a reflected Insight when an emotional-state trigger
 * fires (R6.6). The {@link shouldReachOut} decision core and the
 * {@link evaluateAndDeliver} scheduler decide *whether* and *which kind* of
 * outreach to deliver; this module supplies the static, human-authored copy that
 * frames that outreach.
 *
 * R6.5 places a hard content boundary on every outreach template: it must
 * exclude guilt-inducing statements, engagement-streak / countdown pressure, and
 * any prompt that conditions the User's continued well-being on continued use of
 * Mirror. The copy is therefore kept as exported, inspectable constants so the
 * no-guilt / no-streak-pressure checklist can review each template directly and
 * two independent reviewers reach the same pass/fail conclusion (R6.5).
 *
 * Templates are pure data: no I/O, no LLM, no interpolation that could smuggle in
 * disallowed framing. A reflected Insight (R6.6) carries the Insight's own gently
 * framed text as its body; the greeting templates here are the standalone copy
 * Mirror uses to open contact without waiting for the User.
 */

import type { OutreachRecord } from "../types/index";

/**
 * A single piece of proactive-outreach copy.
 *
 * `kind` matches {@link OutreachRecord.kind} so a template can be paired with the
 * outreach the scheduler chose to deliver. `text` is the standalone, non-empty,
 * supportive message shown to the User; it is authored to satisfy the R6.5
 * content boundary (no guilt, no streak/countdown pressure, no well-being
 * conditioning).
 */
export interface OutreachTemplate {
  /** Stable identifier for the template, used by tests and selection logic. */
  id: string;
  /** Which kind of outreach this copy frames (R6.1 greeting / R6.6 insight). */
  kind: OutreachRecord["kind"];
  /** The supportive, non-directive outreach copy presented to the User (R6.5). */
  text: string;
}

/**
 * The greeting outreach templates (R6.1, R6.5).
 *
 * Each is a low-pressure, supportive opening that invites — never obligates — the
 * User to record or reflect. The copy intentionally:
 *  - makes no reference to streaks, counts, days away, or "coming back",
 *  - assigns no guilt for time elapsed since the last interaction, and
 *  - never frames the User's well-being as dependent on using Mirror.
 */
export const GREETING_OUTREACH_TEMPLATES: readonly OutreachTemplate[] = [
  {
    id: "greeting.gentle-checkin",
    kind: "greeting",
    text:
      "Hi — I was thinking of you and wanted to say hello. There's no need to " +
      "do anything with this; whenever you feel like sharing what's on your " +
      "mind, I'm here to listen.",
  },
  {
    id: "greeting.open-door",
    kind: "greeting",
    text:
      "Hello. Whatever today has held for you, it's okay. If you'd like to put " +
      "any of it into words, I'm here whenever the moment feels right for you.",
  },
  {
    id: "greeting.no-pressure-reflection",
    kind: "greeting",
    text:
      "Hey, just checking in. There's nothing you need to keep up with here — " +
      "if something is sitting with you and you want to notice it together, I'm " +
      "glad to listen.",
  },
];

/**
 * The framing copy that precedes a reflected Insight delivered as outreach (R6.6,
 * R6.5). The Insight's own gently-framed body is appended by the caller; this
 * lead-in keeps the outreach supportive and non-directive and free of guilt or
 * streak pressure.
 */
export const INSIGHT_OUTREACH_TEMPLATES: readonly OutreachTemplate[] = [
  {
    id: "insight.gentle-mirror",
    kind: "insight",
    text:
      "Something in what you've shared over time stood out to me, and I wanted " +
      "to gently reflect it back — only if it's useful to you.",
  },
  {
    id: "insight.offered-observation",
    kind: "insight",
    text:
      "I noticed a small pattern across some of your recent reflections. Here " +
      "it is to look at together, with no conclusions attached.",
  },
];

/** Every outreach template across both kinds (R6.1, R6.6) — the full review set. */
export const ALL_OUTREACH_TEMPLATES: readonly OutreachTemplate[] = [
  ...GREETING_OUTREACH_TEMPLATES,
  ...INSIGHT_OUTREACH_TEMPLATES,
];

/**
 * Return the outreach templates for a given outreach `kind` (R6.1, R6.6). Pure
 * and deterministic; the returned array is a fresh copy so callers cannot mutate
 * the exported template sets.
 */
export function templatesForKind(
  kind: OutreachRecord["kind"],
): OutreachTemplate[] {
  return ALL_OUTREACH_TEMPLATES.filter((t) => t.kind === kind).map((t) => ({
    ...t,
  }));
}
