/**
 * Unit tests for the LLM_Gateway — verifies that all generation is routed
 * through the injected (mockable) provider, that the provider's output is
 * validated and passed through the Non-Diagnostic Guard before return (R10.3),
 * and — critically — that an untrusted provider that throws or returns a
 * malformed payload yields a recoverable typed failure (logged, never thrown)
 * so a caller can skip the current subtask and continue.
 */

import { describe, it, expect, vi } from "vitest";
import { containsClinicalConclusion } from "@/guard/non-diagnostic-guard";
import {
  LlmGateway,
  createLlmGateway,
  validateProviderResponse,
  type GatewayLogger,
  type LLMProvider,
  type LlmGenerationRequest,
  type LlmProviderResponse,
} from "@/llm/llm-gateway";

/** A stub provider that returns a fixed response and records the request it saw. */
function stubProvider(response: LlmProviderResponse): {
  provider: LLMProvider;
  calls: LlmGenerationRequest[];
} {
  const calls: LlmGenerationRequest[] = [];
  const provider: LLMProvider = {
    generate: vi.fn(async (request: LlmGenerationRequest) => {
      calls.push(request);
      return response;
    }),
  };
  return { provider, calls };
}

/** A provider that resolves to an arbitrary (possibly malformed) value. */
function rawProvider(value: unknown): LLMProvider {
  return { generate: vi.fn(async () => value as LlmProviderResponse) };
}

/** A logger that captures error calls for assertions. */
function captureLogger(): { logger: GatewayLogger; errors: Array<{ message: string; detail?: unknown }> } {
  const errors: Array<{ message: string; detail?: unknown }> = [];
  const logger: GatewayLogger = {
    error: (message, detail) => {
      errors.push({ message, detail });
    },
  };
  return { logger, errors };
}

describe("LlmGateway.generate (success path)", () => {
  it("routes the request through the injected provider verbatim", async () => {
    const { provider, calls } = stubProvider({ text: "hello there" });
    const gateway = new LlmGateway(provider);

    const request: LlmGenerationRequest = { prompt: "say hi", system: "be warm" };
    const outcome = await gateway.generate(request);

    expect(outcome.ok).toBe(true);
    expect(provider.generate).toHaveBeenCalledTimes(1);
    expect(calls[0]).toEqual(request);
  });

  it("returns non-clinical text unchanged and reports no modification", async () => {
    const original = "It sounds like a hard week. I'm glad you wrote it down.";
    const { provider } = stubProvider({ text: original });
    const gateway = new LlmGateway(provider);

    const outcome = await gateway.generate({ prompt: "reflect" });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.text).toBe(original);
    expect(outcome.raw).toBe(original);
    expect(outcome.guardModified).toBe(false);
    expect(outcome.stripped).toEqual([]);
  });

  it("strips clinical conclusions from provider output before returning (R10.3)", async () => {
    const clinical =
      "You clearly have severe depression and will likely develop an anxiety disorder.";
    const { provider } = stubProvider({ text: clinical });
    const gateway = new LlmGateway(provider);

    const outcome = await gateway.generate({ prompt: "what is wrong with me" });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // The provider's raw output is preserved for audit, but the guarded text the
    // caller receives must carry no clinical conclusion.
    expect(outcome.raw).toBe(clinical);
    expect(outcome.guardModified).toBe(true);
    expect(outcome.stripped.length).toBeGreaterThan(0);
    expect(containsClinicalConclusion(outcome.text)).toBe(false);
  });

  it("passes through provider metadata (finishReason, usage)", async () => {
    const { provider } = stubProvider({
      text: "ok",
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 2 },
    });
    const gateway = createLlmGateway(provider);

    const outcome = await gateway.generate({ prompt: "p" });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.finishReason).toBe("stop");
    expect(outcome.usage).toEqual({ promptTokens: 10, completionTokens: 2 });
  });

  it("honors an injected lexicon override for the guard", async () => {
    const { provider } = stubProvider({ text: "the widget is broken" });
    // Override only condition labels so "widget" is treated as clinical content.
    const gateway = new LlmGateway(provider, { lexicon: { conditionLabels: ["widget"] } });

    const outcome = await gateway.generate({ prompt: "p" });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.guardModified).toBe(true);
    expect(outcome.text).not.toContain("widget");
  });

  it("still accepts a bare lexicon object for backward compatibility", async () => {
    const { provider } = stubProvider({ text: "the widget is broken" });
    const gateway = new LlmGateway(provider, { conditionLabels: ["widget"] });

    const outcome = await gateway.generate({ prompt: "p" });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.text).not.toContain("widget");
  });
});

describe("LlmGateway.generate (resilience: never throws, logs + returns failure)", () => {
  it("returns a provider_error outcome when the provider rejects, and logs it", async () => {
    const { logger, errors } = captureLogger();
    const provider: LLMProvider = {
      generate: vi.fn(async () => {
        throw new Error("network down");
      }),
    };
    const gateway = new LlmGateway(provider, { logger });

    const outcome = await gateway.generate({ prompt: "p" });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe("provider_error");
    expect(outcome.message).toContain("network down");
    expect(outcome.cause).toBeInstanceOf(Error);
    expect(errors).toHaveLength(1);
  });

  it("returns an invalid_response outcome when the payload has no string text, and logs the issues", async () => {
    const { logger, errors } = captureLogger();
    // Malformed: `text` is missing — exactly the shape that produced the
    // `undefined` field read in production.
    const gateway = new LlmGateway(rawProvider({ finishReason: "stop" }), { logger });

    const outcome = await gateway.generate({ prompt: "p" });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe("invalid_response");
    expect(outcome.issues).toBeDefined();
    expect(outcome.issues?.some((i) => i.includes("text"))).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it("returns an invalid_response outcome for a null / non-object payload", async () => {
    const gateway = new LlmGateway(rawProvider(null));
    const outcome = await gateway.generate({ prompt: "p" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe("invalid_response");
  });

  it("rejects a payload whose usage fields are the wrong type", async () => {
    const gateway = new LlmGateway(
      rawProvider({ text: "ok", usage: { promptTokens: "lots" } }),
    );
    const outcome = await gateway.generate({ prompt: "p" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe("invalid_response");
    expect(outcome.issues?.some((i) => i.includes("usage.promptTokens"))).toBe(true);
  });

  it("a single bad generation does not abort a batch of subtasks", async () => {
    // Mixed batch: a throwing provider, a malformed one, and a good one. The
    // loop must process all three, skipping the failures and continuing.
    const providers: LLMProvider[] = [
      { generate: vi.fn(async () => { throw new Error("boom"); }) },
      rawProvider({ notText: 1 }),
      stubProvider({ text: "I hear you." }).provider,
    ];
    const { logger, errors } = captureLogger();

    const results: string[] = [];
    for (const provider of providers) {
      const gateway = new LlmGateway(provider, { logger });
      const outcome = await gateway.generate({ prompt: "p" });
      if (outcome.ok) {
        results.push(outcome.text);
      }
      // No try/catch needed — generate never throws.
    }

    expect(results).toEqual(["I hear you."]); // only the good subtask produced output
    expect(errors).toHaveLength(2); // both failures were logged
  });
});

describe("validateProviderResponse", () => {
  it("accepts a minimal valid response", () => {
    const result = validateProviderResponse({ text: "hi" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.text).toBe("hi");
  });

  it("normalizes away unknown extra fields", () => {
    const result = validateProviderResponse({ text: "hi", extra: 99 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ text: "hi" });
  });

  it("reports an issue when text is missing", () => {
    const result = validateProviderResponse({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.length).toBeGreaterThan(0);
  });
});
