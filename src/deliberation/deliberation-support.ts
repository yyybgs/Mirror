/**
 * Deliberation_Support — reflective guidance grounded in the User's own
 * Persona_Model and cited memory, never deciding for the User (R16).
 *
 * In response to a Deliberation_Request ("I'm torn between A and B…") or an
 * explicit Guidance_Request ("what should I do?"), this subsystem reflects which
 * option the User's OWN patterns lean toward — as an observation of their modeled
 * tendencies, not a directive. It never makes, finalizes, or executes a decision.
 *
 * The pipeline (all deterministic given the injected seams):
 *  1. {@link classifyRequest} — total classification into
 *     `"deliberation" | "guidance" | "neither"`. "neither" yields no output
 *     (R16.6).
 *  2. Crisis screen — a Crisis_Signal suppresses any reflective output and routes
 *     to crisis resources upstream (R16.11).
 *  3. Grounding gate — the cited candidate records are resolved against the
 *     snapshot (in code, via the Citation_Verifier); only records that actually
 *     resolve may be cited (R16.8). If the number of resolvable relevant records
 *     is below the Minimum_Grounding_Threshold, an insufficient-history result is
 *     returned rather than a fabricated leaning (R16.13).
 *  4. Cost gate — every phrasing/persona LLM call is recorded against the
 *     Cost_Governor and is blockable when over budget (R16.12).
 *  5. Phrasing — the (mockable) phrasing seam drafts the observation text; the
 *     output is framed as the User's own tendency, passed through the
 *     Non-Diagnostic Guard (R16.10), and assembled into either a {@link Reflection}
 *     (deliberation, R16.3) or exactly one {@link ReflectiveSuggestion} carrying
 *     exactly one possibility-marked {@link OutcomeProjection} (guidance, R16.4,
 *     R16.5).
 *  6. Dismissal — {@link recordDismissal} marks an output dismissed; a freshly
 *     produced output whose form matches a previously dismissed one is suppressed
 *     so it is not re-presented in the same form, refining subsequent outputs
 *     (R16.14, analogous to Insight dismissal).
 *
 * Non-determinism is injected and mockable: the request classifier, the crisis
 * lexicon, and the phrasing seam. Everything else — the gates, citation
 * resolution, budgeting, guarding, and assembly — is pure, so with mocked deps
 * `reflect` is a deterministic function of its inputs and never throws for an
 * upstream failure (the phrasing seam returns data, not exceptions).
 */

import { classify as classifyCrisis } from "@/crisis/crisis-detector";
import {
  canCall,
  record as recordCall,
  type CostGovernorState,
} from "@/cost/cost-governor";
import { enforce, type NonDiagnosticLexicon } from "@/guard/non-diagnostic-guard";
import { verifyCitations } from "@/citation/citation-verifier";
import type {
  MemorySnapshot,
  OutcomeProjection,
  PersonaModel,
  Reflection,
  ReflectiveRequestType,
  ReflectiveSuggestion,
  Settings,
  SupportingRecordId,
} from "@/types/index";

// ---------------------------------------------------------------------------
// Request classification (R16.3, R16.4, R16.6)
// ---------------------------------------------------------------------------

/**
 * The mockable request classifier. Given the User's input it returns the
 * reflective request type. Injectable so tests can force a branch and production
 * can swap in a model-backed classifier; defaults to {@link defaultClassifier}.
 */
export type RequestClassifier = (input: string) => ReflectiveRequestType;

/** Phrases that signal an explicit Guidance_Request ("what should I do?"). */
const DEFAULT_GUIDANCE_CUES: readonly string[] = [
  "what should i do",
  "what should i say",
  "what would you do",
  "what do i do",
  "tell me what to do",
  "should i",
  "what ought i",
];

/** Phrases that signal a Deliberation_Request (weighing two or more options). */
const DEFAULT_DELIBERATION_CUES: readonly string[] = [
  "torn between",
  "can't decide",
  "cannot decide",
  "deciding between",
  "choose between",
  "on one hand",
  "or should i",
  "not sure whether",
  "weighing",
];

/** Normalize text for cue matching: lowercase, collapse whitespace, trim. */
function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}

/**
 * The default, total request classifier (R16.3, R16.4, R16.6).
 *
 * A guidance cue takes precedence (an explicit "what should I do?" is a
 * Guidance_Request even when options are also being weighed); otherwise a
 * deliberation cue classifies the input as a Deliberation_Request; otherwise the
 * input is "neither" and produces no output.
 */
export const defaultClassifier: RequestClassifier = (input) => {
  const text = normalize(input);
  if (DEFAULT_GUIDANCE_CUES.some((cue) => text.includes(cue))) {
    return "guidance";
  }
  if (DEFAULT_DELIBERATION_CUES.some((cue) => text.includes(cue))) {
    return "deliberation";
  }
  return "neither";
};

/**
 * Classify a reflective request — total and deterministic (R16.3, R16.4, R16.6).
 * Delegates to the injected `classifier` (default {@link defaultClassifier}).
 */
export function classifyRequest(
  input: string,
  classifier: RequestClassifier = defaultClassifier,
): ReflectiveRequestType {
  return classifier(input);
}

// ---------------------------------------------------------------------------
// Grounding threshold (R16.13)
// ---------------------------------------------------------------------------

/**
 * True iff the number of resolvable relevant records meets the
 * Minimum_Grounding_Threshold (R16.13). Below it, Deliberation_Support reports
 * insufficient history rather than reflecting a fabricated leaning.
 */
export function hasSufficientGrounding(relevantCount: number, threshold: number): boolean {
  return relevantCount >= threshold;
}

// ---------------------------------------------------------------------------
// Phrasing seam (mockable LLM) (R16.3, R16.4, R16.5, R16.7)
// ---------------------------------------------------------------------------

/** Context handed to the phrasing seam to draft a reflective output. */
export interface PhrasingContext {
  /** The reflective request type being phrased. */
  requestType: Exclude<ReflectiveRequestType, "neither">;
  /** The User's input. */
  input: string;
  /** The User's digital-twin model (own records only). */
  persona: PersonaModel;
  /** The resolvable supporting record ids the output may cite (R16.8). */
  supportingRecordIds: readonly SupportingRecordId[];
}

/** A deliberation phrasing: the leaning plus the framing observation text. */
export interface ReflectionPhrasing {
  /** The option(s) the User's own patterns lean toward (R16.3). */
  leaning: string;
  /** Observation text framed as the User's own modeled tendency (R16.7). */
  observationText: string;
  /** The options the User was weighing, as understood from the input. */
  options: string[];
}

/** A guidance phrasing: the inclination plus exactly one outcome description. */
export interface SuggestionPhrasing {
  /** The User's own likely inclination, framed as an observation (R16.4, R16.7). */
  inclinationText: string;
  /** Description of ONE possible outcome of following that inclination (R16.5). */
  outcomeProjectionDescription: string;
}

/**
 * The mockable phrasing seam (the LLM prose step). It returns data — never
 * throws — so a failure surfaces as content the gates already validate. Defaults
 * to {@link defaultPhrasing}, a deterministic, non-directive, own-tendency stub.
 */
export interface PhrasingGateway {
  reflection(context: PhrasingContext): ReflectionPhrasing;
  suggestion(context: PhrasingContext): SuggestionPhrasing;
}

/**
 * Deterministic default phrasing. Frames everything strictly as an observation
 * of the User's OWN recurring patterns — never advice, instruction, or a "you
 * should" (R16.7). A real deployment injects a model-backed seam; the gates and
 * guarantees in {@link reflect} are identical either way.
 */
export const defaultPhrasing: PhrasingGateway = {
  reflection(context) {
    const n = context.supportingRecordIds.length;
    return {
      leaning: "the option that fits your past choices",
      observationText: `Across ${n} of your own records, your patterns have tended toward the option that fits how you've responded before.`,
      options: [],
    };
  },
  suggestion(context) {
    const n = context.supportingRecordIds.length;
    return {
      inclinationText: `Based on ${n} of your past records and your consistent style, you would likely tend to follow what has felt right to you before.`,
      outcomeProjectionDescription:
        "One possible outcome is that this stays aligned with what has mattered to you previously.",
    };
  },
};

// ---------------------------------------------------------------------------
// reflect (R16.3-R16.14)
// ---------------------------------------------------------------------------

/** Inputs to a single {@link reflect} call. */
export interface ReflectInput {
  /** The User's input message. */
  input: string;
  /** The User's Persona_Model (derived only from own records, R16.1, R16.2). */
  persona: PersonaModel;
  /** Candidate supporting record ids to cite; only resolvable ones survive (R16.8). */
  candidateSupportingIds: readonly SupportingRecordId[];
  /** The User's persisted memory, used to resolve citations and count grounding. */
  snapshot: MemorySnapshot;
  /** The current Cost_Governor budget state (R16.12). */
  cost: CostGovernorState;
  /** Current time (ms); the budget window ends here and stamps the output. */
  now: number;
  /**
   * Previously dismissed reflective outputs whose form must not be re-presented
   * (R16.14). Defaults to none.
   */
  dismissed?: ReadonlyArray<Reflection | ReflectiveSuggestion>;
}

/** Injected, mostly-mockable collaborators for {@link reflect}. */
export interface ReflectDeps {
  /** Settings supplying the Minimum_Grounding_Threshold (R16.13). */
  settings: Pick<Settings, "minimum_grounding_threshold">;
  /** New-id generator for the produced Reflection / Reflective_Suggestion. */
  newId: () => string;
  /** Request classifier; defaults to {@link defaultClassifier}. */
  classifier?: RequestClassifier;
  /** Crisis lexicon override; defaults to the Crisis_Detector's built-in set (R16.11). */
  crisisLexicon?: readonly string[];
  /** Phrasing seam; defaults to {@link defaultPhrasing}. */
  phrasing?: PhrasingGateway;
  /** Non-Diagnostic Guard lexicon overrides; omitted categories use defaults (R16.10). */
  lexicon?: Partial<NonDiagnosticLexicon>;
}

/**
 * The discriminated outcome of {@link reflect}. A non-producing outcome carries
 * the updated cost state only when a budgeted call was actually attempted.
 */
export type ReflectResult =
  /** Input was "neither" — no reflective output produced (R16.6). */
  | { kind: "none" }
  /** A Crisis_Signal was detected — reflection suppressed, route to crisis (R16.11). */
  | { kind: "crisis" }
  /** Below the Minimum_Grounding_Threshold — not enough of the User's history yet (R16.13). */
  | { kind: "insufficient_history"; groundingCount: number; threshold: number }
  /** The phrasing call would exceed the budget — no output generated (R16.12). */
  | { kind: "blocked"; reason: "budget" }
  /**
   * The produced output repeats a previously dismissed form — suppressed
   * (R16.14). The phrasing call WAS made before the form could be known, so the
   * updated Cost_Governor state is returned and MUST be threaded back by the
   * caller: a budgeted call occurred and is recorded against the budget (R16.12).
   */
  | { kind: "dismissed_form"; cost: CostGovernorState }
  /** A Reflection for a Deliberation_Request (R16.3). */
  | { kind: "reflection"; reflection: Reflection; cost: CostGovernorState }
  /** A Reflective_Suggestion for a Guidance_Request (R16.4, R16.5). */
  | { kind: "suggestion"; suggestion: ReflectiveSuggestion; cost: CostGovernorState };

/** Separator joining the dismissal-fingerprint components (control char). */
const FINGERPRINT_SEPARATOR = "\u0000";

/**
 * The dismissal fingerprint capturing a reflective output's "form" (R16.14): its
 * request type plus the normalized core text (leaning/observation for a
 * Reflection, inclination for a Reflective_Suggestion). Two outputs that say the
 * same thing in the same way share a fingerprint.
 */
export function computeDismissalFingerprint(
  output: Reflection | ReflectiveSuggestion,
): string {
  if (output.request_type === "deliberation") {
    return [
      "deliberation",
      normalize(output.leaning),
      normalize(output.observation_text),
    ].join(FINGERPRINT_SEPARATOR);
  }
  return ["guidance", normalize(output.inclination_text)].join(FINGERPRINT_SEPARATOR);
}

/** The fingerprint of an output for suppression: stored value or computed form. */
function fingerprintOf(output: Reflection | ReflectiveSuggestion): string {
  return output.dismissal_fingerprint ?? computeDismissalFingerprint(output);
}

/**
 * Record the User's dismissal of a reflective output (R16.14): returns a new
 * output with `user_response: "dismissed"` and a guaranteed `dismissal_fingerprint`.
 * The input is never mutated.
 */
export function recordDismissal<T extends Reflection | ReflectiveSuggestion>(
  output: T,
  fingerprint?: string,
): T {
  return {
    ...output,
    user_response: "dismissed",
    dismissal_fingerprint:
      fingerprint ?? output.dismissal_fingerprint ?? computeDismissalFingerprint(output),
  };
}

/**
 * Produce a reflective output for the User's input, or a non-producing outcome,
 * never deciding for the User (R16.3–R16.14).
 *
 * Gates run in order: classification (R16.6) → crisis screen (R16.11) → grounding
 * threshold (R16.13) → cost budget (R16.12); only then is the output phrased,
 * guarded (R16.10), cited against resolvable records (R16.8), and checked against
 * previously dismissed forms (R16.14). Pure and deterministic given the injected
 * seams; it does not throw for an upstream phrasing problem.
 */
export function reflect(input: ReflectInput, deps: ReflectDeps): ReflectResult {
  const classifier = deps.classifier ?? defaultClassifier;
  const phrasing = deps.phrasing ?? defaultPhrasing;
  const lexicon = deps.lexicon ?? {};

  // 1. Classify; "neither" produces nothing (R16.6).
  const requestType = classifier(input.input);
  if (requestType === "neither") {
    return { kind: "none" };
  }

  // 2. Crisis screen; a Crisis_Signal suppresses any reflective output (R16.11).
  const crisis = classifyCrisis(input.input, deps.crisisLexicon);
  if (crisis.crisis) {
    return { kind: "crisis" };
  }

  // 3. Grounding: cite ONLY records that resolve in the snapshot (R16.8), and
  //    require the resolvable count to meet the threshold (R16.13).
  const { resolved } = verifyCitations([...input.candidateSupportingIds], input.snapshot);
  const threshold = deps.settings.minimum_grounding_threshold;
  if (!hasSufficientGrounding(resolved.length, threshold)) {
    return { kind: "insufficient_history", groundingCount: resolved.length, threshold };
  }

  // 4. Cost gate: a reflective phrasing call is budgeted and blockable (R16.12).
  const decision = canCall(input.cost, input.now, /* isCrisis */ false);
  if (!decision.allowed) {
    return { kind: "blocked", reason: "budget" };
  }
  const cost = recordCall(input.cost, { caller: "deliberation", at: input.now });

  const context: PhrasingContext = {
    requestType,
    input: input.input,
    persona: input.persona,
    supportingRecordIds: resolved,
  };
  const dismissedFingerprints = new Set(
    (input.dismissed ?? [])
      .filter((d) => d.user_response === "dismissed")
      .map((d) => fingerprintOf(d)),
  );

  if (requestType === "deliberation") {
    const drafted = phrasing.reflection(context);
    const reflection: Reflection = {
      reflection_id: deps.newId(),
      user_id: input.persona.user_id,
      request_type: "deliberation",
      options: [...drafted.options],
      leaning: enforce(drafted.leaning, lexicon).text,
      observation_text: enforce(drafted.observationText, lexicon).text,
      supporting_record_ids: [...resolved],
      generated_at: input.now,
      user_response: "none",
    };
    // 6. Do not re-present a dismissed form (R16.14). The phrasing call already
    //    happened, so the recorded cost is returned and must be threaded back.
    if (dismissedFingerprints.has(computeDismissalFingerprint(reflection))) {
      return { kind: "dismissed_form", cost };
    }
    return { kind: "reflection", reflection, cost };
  }

  // requestType === "guidance": exactly one suggestion, exactly one projection.
  const drafted = phrasing.suggestion(context);
  const outcomeProjection: OutcomeProjection = {
    description: enforce(drafted.outcomeProjectionDescription, lexicon).text,
    marked_as_possibility: true,
  };
  const suggestion: ReflectiveSuggestion = {
    suggestion_id: deps.newId(),
    user_id: input.persona.user_id,
    request_type: "guidance",
    inclination_text: enforce(drafted.inclinationText, lexicon).text,
    outcome_projection: outcomeProjection,
    supporting_record_ids: [...resolved],
    generated_at: input.now,
    user_response: "none",
  };
  if (dismissedFingerprints.has(computeDismissalFingerprint(suggestion))) {
    return { kind: "dismissed_form", cost };
  }
  return { kind: "suggestion", suggestion, cost };
}
