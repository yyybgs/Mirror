/**
 * LLM_Gateway — the single, narrow seam through which ALL generation flows.
 *
 * The system is a "deterministic shell around a non-deterministic core": LLM
 * calls produce non-deterministic prose, so the system isolates that
 * non-determinism behind narrow gateways. This module is that gateway for text
 * (and, in due course, multimodal) generation. The UI never talks to the model
 * directly — every generated token is mediated here so that the Non-Diagnostic
 * Guard is ALWAYS applied before any text reaches a caller (R10.3).
 *
 * Resilience contract (why `generate` never throws):
 *   The provider is an UNTRUSTED upstream async node — a network/model call that
 *   can reject, time out, or return a payload whose shape we did not guarantee.
 *   A single malformed response must NOT crash the whole run. Therefore
 *   {@link LlmGateway.generate}:
 *     1. catches any error thrown/rejected by the provider,
 *     2. validates the awaited response against a runtime schema
 *        ({@link validateProviderResponse}) rather than trusting its shape, and
 *     3. on either failure, logs the problem through an injectable
 *        {@link GatewayLogger} and returns a typed FAILURE outcome
 *        ({ ok: false, ... }) instead of throwing.
 *   Callers therefore branch on `outcome.ok`: a failure means "abandon this
 *   subtask and continue with the next one", never an exception that unwinds an
 *   entire batch.
 *
 * Responsibilities are otherwise intentionally minimal — the gateway is *thin*:
 *   - Route the request to an injected, mockable {@link LLMProvider}.
 *   - Pass the provider's validated output text through the Non-Diagnostic
 *     Guard's {@link enforce} backstop, so no clinical condition label, severity
 *     rating, or prognosis can reach a caller even if prompt-level steering
 *     failed (R10.3).
 *
 * The clinical lexicon used by the guard is injectable (defaulting to the
 * guard's built-in lexicon) so callers can tune or mock the non-diagnostic
 * boundary.
 */

import {
  enforce,
  type NonDiagnosticLexicon,
  type StrippedSpan,
} from "@/guard/non-diagnostic-guard";

/**
 * A reference to an image to be interpreted alongside a prompt. This is the room
 * left for the future vision variant; the Vision_Analyzer (task 14.1) builds on
 * top of the gateway. Providers that do not support vision may ignore it.
 */
export interface LlmImageRef {
  /** Opaque storage/blob reference for the image bytes (R8.1). */
  storage_ref: string;
  /** Detected image format token (e.g. "jpeg", "png"). */
  format: string;
}

/**
 * A generation request handed to the gateway and, in turn, to the provider.
 *
 * Text generation needs only `prompt`. The optional fields define the shape for
 * richer calls without forcing every caller to supply them:
 *  - `system` carries instruction/persona framing separate from the user prompt;
 *  - `images` leaves room for the vision variant (text + image);
 *  - `temperature` / `maxTokens` are advisory generation parameters a provider
 *    may honor or ignore.
 */
export interface LlmGenerationRequest {
  /** The prompt to generate from. Required for every generation. */
  prompt: string;
  /** Optional system/instruction framing applied ahead of the prompt. */
  system?: string;
  /** Optional images for a multimodal (vision) call; empty/omitted for text-only. */
  images?: readonly LlmImageRef[];
  /** Optional advisory sampling temperature. */
  temperature?: number;
  /** Optional advisory cap on generated tokens. */
  maxTokens?: number;
}

/** Token-usage accounting a provider may optionally supply. */
export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
}

/**
 * The raw response returned by an {@link LLMProvider}, before the Non-Diagnostic
 * Guard is applied. `text` is the model's generated prose; the optional metadata
 * is passed through untouched for callers that want it.
 *
 * NOTE: because the provider is untrusted, a value typed as this interface at
 * compile time is NOT assumed to actually conform at runtime — every provider
 * result is re-validated by {@link validateProviderResponse} before use.
 */
export interface LlmProviderResponse {
  /** The model's generated text, exactly as produced (pre-guard). */
  text: string;
  /** Optional reason the generation stopped (e.g. "stop", "length"). */
  finishReason?: string;
  /** Optional token-usage accounting, if the provider supplies it. */
  usage?: LlmUsage;
}

/**
 * The mockable generation backend. The real implementation calls the external
 * LLM provider (text + vision); tests inject a stub. The gateway depends only on
 * this narrow interface, never on a concrete provider.
 *
 * The provider MAY reject its promise or throw synchronously; the gateway treats
 * any such error as a recoverable provider failure (it never propagates).
 */
export interface LLMProvider {
  /** Perform one generation for `request`, returning the raw (pre-guard) output. */
  generate(request: LlmGenerationRequest): Promise<LlmProviderResponse>;
}

/**
 * Minimal logging seam for surfacing recoverable provider problems (R10.3
 * resilience). Injectable so tests can capture logs and production can route
 * them to its real logger; defaults to {@link defaultGatewayLogger}.
 */
export interface GatewayLogger {
  /** Record a recoverable error with an optional structured detail. */
  error(message: string, detail?: unknown): void;
}

/** Default logger: writes to `console.error`. */
export const defaultGatewayLogger: GatewayLogger = {
  error(message: string, detail?: unknown): void {
    if (detail === undefined) {
      console.error(message);
    } else {
      console.error(message, detail);
    }
  },
};

/**
 * A successful generation. `text` is the guarded output callers should present;
 * `raw` and the guard fields expose what the guard did without ever leaking
 * clinical content through `text`.
 */
export interface LlmGenerationSuccess {
  /** Discriminant: this generation succeeded. */
  ok: true;
  /**
   * The guarded text — guaranteed free of any clinical condition label, severity
   * rating, or prognosis expressible by the active lexicon (R10.3).
   */
  text: string;
  /** The provider's original, pre-guard text (for audit/logging only). */
  raw: string;
  /** True iff the guard stripped any clinical content from the provider output. */
  guardModified: boolean;
  /** Every span the guard removed, in the order encountered (empty when none). */
  stripped: StrippedSpan[];
  /** The provider's finish reason, passed through unchanged when present. */
  finishReason?: string;
  /** The provider's token usage, passed through unchanged when present. */
  usage?: LlmUsage;
}

/** Why a generation failed without throwing (the caller should skip + continue). */
export type LlmGenerationFailureReason =
  /** The provider rejected/threw (network error, timeout, etc.). */
  | "provider_error"
  /** The awaited provider response did not conform to the expected schema. */
  | "invalid_response"
  /** Post-validation processing (e.g. the guard) failed unexpectedly. */
  | "processing_error";

/**
 * A recoverable generation failure. The gateway has already logged it; the
 * caller should abandon this subtask and continue with the next one rather than
 * treating it as fatal.
 */
export interface LlmGenerationFailure {
  /** Discriminant: this generation failed (recoverably). */
  ok: false;
  /** The class of failure. */
  reason: LlmGenerationFailureReason;
  /** Human-readable summary suitable for surfacing to an operator. */
  message: string;
  /** Per-field schema problems, present when `reason` is `"invalid_response"`. */
  issues?: string[];
  /** The original thrown/rejected value, present for `"provider_error"`/`"processing_error"`. */
  cause?: unknown;
}

/**
 * The outcome of {@link LlmGateway.generate}: either a {@link LlmGenerationSuccess}
 * (`ok: true`) or a recoverable {@link LlmGenerationFailure} (`ok: false`). The
 * gateway never throws for a provider/validation problem, so callers branch on
 * `ok` and skip-and-continue on failure.
 */
export type LlmGenerationOutcome = LlmGenerationSuccess | LlmGenerationFailure;

/** Result of runtime-validating an untrusted provider response. */
export type ProviderResponseValidation =
  | { ok: true; value: LlmProviderResponse }
  | { ok: false; issues: string[] };

/**
 * Runtime schema validation for an untrusted provider response (the core of the
 * hardening). Returns the typed response when it conforms, or the list of
 * per-field problems when it does not — never throws.
 *
 * Conformance rules:
 *  - the response is a non-null object;
 *  - `text` is a string (the one required field);
 *  - `finishReason`, when present, is a string;
 *  - `usage`, when present, is an object whose `promptTokens`/`completionTokens`
 *    are numbers when present.
 *
 * Unknown extra properties are ignored (forward-compatible).
 */
export function validateProviderResponse(raw: unknown): ProviderResponseValidation {
  const issues: string[] = [];

  if (raw === null || typeof raw !== "object") {
    return { ok: false, issues: ["response must be a non-null object"] };
  }

  const obj = raw as Record<string, unknown>;

  if (typeof obj.text !== "string") {
    issues.push("`text` is required and must be a string");
  }

  if (obj.finishReason !== undefined && typeof obj.finishReason !== "string") {
    issues.push("`finishReason` must be a string when present");
  }

  if (obj.usage !== undefined) {
    if (obj.usage === null || typeof obj.usage !== "object") {
      issues.push("`usage` must be an object when present");
    } else {
      const usage = obj.usage as Record<string, unknown>;
      if (usage.promptTokens !== undefined && typeof usage.promptTokens !== "number") {
        issues.push("`usage.promptTokens` must be a number when present");
      }
      if (
        usage.completionTokens !== undefined &&
        typeof usage.completionTokens !== "number"
      ) {
        issues.push("`usage.completionTokens` must be a number when present");
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  // Build a normalized, defensively-copied value carrying only known fields.
  const value: LlmProviderResponse = { text: obj.text as string };
  if (typeof obj.finishReason === "string") {
    value.finishReason = obj.finishReason;
  }
  if (obj.usage !== undefined && obj.usage !== null && typeof obj.usage === "object") {
    const usage = obj.usage as Record<string, unknown>;
    const normalizedUsage: LlmUsage = {};
    if (typeof usage.promptTokens === "number") {
      normalizedUsage.promptTokens = usage.promptTokens;
    }
    if (typeof usage.completionTokens === "number") {
      normalizedUsage.completionTokens = usage.completionTokens;
    }
    value.usage = normalizedUsage;
  }

  return { ok: true, value };
}

/** Render an unknown thrown value as a human-readable message. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * LLM_Gateway: routes every generation through an injected provider, validates
 * the provider's response against a runtime schema, and runs the validated
 * output through the Non-Diagnostic Guard before returning it (R10.3).
 *
 * The gateway is deliberately thin and holds no model logic of its own. It is
 * constructed with the provider (mockable), an optional partial lexicon used to
 * tune/override the guard, and an optional logger; any lexicon category not
 * supplied falls back to the guard's built-in defaults.
 */
export class LlmGateway {
  private readonly provider: LLMProvider;
  private readonly lexicon: Partial<NonDiagnosticLexicon>;
  private readonly logger: GatewayLogger;

  /**
   * @param provider The mockable generation backend. All generation is routed here.
   * @param options  Optional guard `lexicon` overrides and a `logger`. A bare
   *                 `Partial<NonDiagnosticLexicon>` is also accepted for backward
   *                 compatibility (treated as the lexicon).
   */
  constructor(
    provider: LLMProvider,
    options: LlmGatewayOptions | Partial<NonDiagnosticLexicon> = {},
  ) {
    this.provider = provider;
    // Backward-compatible: a plain lexicon object (no `lexicon`/`logger` keys)
    // is treated as the lexicon itself.
    const normalized = isGatewayOptions(options) ? options : { lexicon: options };
    this.lexicon = normalized.lexicon ?? {};
    this.logger = normalized.logger ?? defaultGatewayLogger;
  }

  /**
   * Generate text for `request`, routing through the injected provider, then
   * validating and guarding the result (R10.3) — WITHOUT ever throwing for a
   * provider or validation problem.
   *
   * On success returns `{ ok: true, text, ... }` where `text` is the guarded
   * output. On a provider rejection/throw, a response that fails schema
   * validation, or an unexpected post-processing error, the problem is logged
   * via the injected {@link GatewayLogger} and a `{ ok: false, reason, ... }`
   * outcome is returned so the caller can abandon this subtask and continue.
   */
  async generate(request: LlmGenerationRequest): Promise<LlmGenerationOutcome> {
    // 1. Fetch from the untrusted upstream node, never letting it crash the run.
    let raw: unknown;
    try {
      raw = await this.provider.generate(request);
    } catch (error) {
      this.logger.error(
        "LLM_Gateway: provider threw/rejected during generation; abandoning this subtask",
        error,
      );
      return {
        ok: false,
        reason: "provider_error",
        message: `LLM provider failed: ${describeError(error)}`,
        cause: error,
      };
    }

    // 2. Validate the response shape rather than trusting it.
    const validation = validateProviderResponse(raw);
    if (!validation.ok) {
      this.logger.error(
        "LLM_Gateway: provider response failed schema validation; abandoning this subtask",
        { issues: validation.issues, raw },
      );
      return {
        ok: false,
        reason: "invalid_response",
        message: "LLM provider returned a response that failed schema validation",
        issues: validation.issues,
      };
    }

    // 3. Guard and assemble the success result; treat any unexpected failure here
    //    as recoverable too, so a single bad generation still cannot crash the run.
    try {
      const response = validation.value;
      const guarded = enforce(response.text, this.lexicon);
      const result: LlmGenerationSuccess = {
        ok: true,
        text: guarded.text,
        raw: response.text,
        guardModified: guarded.modified,
        stripped: guarded.stripped,
      };
      if (response.finishReason !== undefined) {
        result.finishReason = response.finishReason;
      }
      if (response.usage !== undefined) {
        result.usage = response.usage;
      }
      return result;
    } catch (error) {
      this.logger.error(
        "LLM_Gateway: failed to post-process a valid provider response; abandoning this subtask",
        error,
      );
      return {
        ok: false,
        reason: "processing_error",
        message: `Failed to process LLM response: ${describeError(error)}`,
        cause: error,
      };
    }
  }
}

/** Construction options for {@link LlmGateway}. */
export interface LlmGatewayOptions {
  /** Overrides for the Non-Diagnostic Guard lexicon; omitted categories use defaults. */
  lexicon?: Partial<NonDiagnosticLexicon>;
  /** Logger for recoverable provider/validation failures; defaults to console.error. */
  logger?: GatewayLogger;
}

/** True iff `value` looks like {@link LlmGatewayOptions} rather than a bare lexicon. */
function isGatewayOptions(
  value: LlmGatewayOptions | Partial<NonDiagnosticLexicon>,
): value is LlmGatewayOptions {
  if (value === null || typeof value !== "object") {
    return false;
  }
  return "lexicon" in value || "logger" in value;
}

/**
 * Convenience factory mirroring {@link LlmGateway}'s constructor, for call sites
 * that prefer a function over `new`.
 */
export function createLlmGateway(
  provider: LLMProvider,
  options: LlmGatewayOptions | Partial<NonDiagnosticLexicon> = {},
): LlmGateway {
  return new LlmGateway(provider, options);
}
