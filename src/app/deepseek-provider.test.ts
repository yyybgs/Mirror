/**
 * Unit tests for the DeepSeek {@link LLMProvider} adapter.
 *
 * The provider is exercised with an INJECTED `fetchImpl`, so these are
 * deterministic and make no network calls: we assert the request it shapes
 * (model, system+user messages, endpoint) and how it maps a chat-completions
 * response â€?plus its throw-on-failure contract (the LlmGateway turns those
 * throws into recoverable `ok: false` outcomes).
 */

import { describe, it, expect, vi } from "vitest";
import { createDeepSeekProvider } from "./deepseek-provider";
import type { LlmGenerationRequest } from "@/llm/llm-gateway";

/** Build a minimal `Response`-like object for the injected fetch. */
function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    statusText: init?.status === 401 ? "Unauthorized" : "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const COMPLETION = {
  choices: [{ message: { content: "a gentle reply" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 12, completion_tokens: 7 },
};

describe("createDeepSeekProvider", () => {
  it("posts model + system/user messages to the configured endpoint and maps the reply", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(COMPLETION));
    const provider = createDeepSeekProvider({
      endpoint: "/api/deepseek/chat/completions",
      model: "deepseek-chat",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const request: LlmGenerationRequest = { prompt: "I feel adrift", system: "Be empathetic." };
    const result = await provider.generate(request);

    // Response mapping.
    expect(result.text).toBe("a gentle reply");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 7 });

    // Request shaping.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("/api/deepseek/chat/completions");
    const body = JSON.parse((init as RequestInit).body as string) as {
      model: string;
      stream: boolean;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe("deepseek-chat");
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([
      { role: "system", content: "Be empathetic." },
      { role: "user", content: "I feel adrift" },
    ]);
  });

  it("omits the system message when no system framing is provided", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(COMPLETION));
    const provider = createDeepSeekProvider({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await provider.generate({ prompt: "hello" });

    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(init.body as string) as { messages: Array<{ role: string }> };
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]!.role).toBe("user");
  });

  it("sends a Bearer Authorization header only in direct (apiKey) mode", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(COMPLETION));

    const direct = createDeepSeekProvider({
      apiKey: "sk-test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await direct.generate({ prompt: "hi" });
    const directHeaders = (fetchImpl.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(directHeaders.Authorization).toBe("Bearer sk-test");

    fetchImpl.mockClear();
    const proxied = createDeepSeekProvider({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await proxied.generate({ prompt: "hi" });
    const proxyHeaders = (fetchImpl.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(proxyHeaders.Authorization).toBeUndefined();
  });

  it("throws on a non-2xx response (gateway turns this into a recoverable failure)", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ error: "nope" }, { ok: false, status: 401 }));
    const provider = createDeepSeekProvider({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(provider.generate({ prompt: "hi" })).rejects.toThrow(/401/);
  });

  it("throws when the response carries no text content", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ choices: [{ message: {} }] }));
    const provider = createDeepSeekProvider({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(provider.generate({ prompt: "hi" })).rejects.toThrow(/no text content/);
  });
});
