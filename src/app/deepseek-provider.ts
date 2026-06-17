/**
 * DeepSeek LLM provider — a real {@link LLMProvider} backed by DeepSeek's
 * OpenAI-compatible Chat Completions API.
 *
 * It plugs into the existing {@link LlmGateway}, so the Non-Diagnostic Guard
 * still runs over every response and the gateway's never-throw contract still
 * holds (a network/HTTP/parse failure here surfaces as a typed `ok: false`
 * outcome upstream, never an exception that unwinds the run).
 *
 * Security / transport:
 *   By default the provider calls the RELATIVE path `/api/deepseek/chat/completions`,
 *   which the Vite dev server proxies to `https://api.deepseek.com/chat/completions`
 *   while injecting the `Authorization` header from the server-side
 *   `DEEPSEEK_API_KEY`. That keeps the API key OUT of the client bundle and avoids
 *   browser CORS. A direct-call mode (`apiKey` set) is supported for non-browser
 *   or trusted contexts, but it exposes the key to wherever the code runs.
 */

import type {
  LLMProvider,
  LlmGenerationRequest,
  LlmProviderResponse,
  LlmUsage,
} from "@/llm/llm-gateway";

/** Construction options for {@link createDeepSeekProvider}. */
export interface DeepSeekProviderOptions {
  /**
   * Chat-completions endpoint the provider POSTs to. Defaults to the dev-proxy
   * path `"/api/deepseek/chat/completions"` (key injected server-side).
   */
  endpoint?: string;
  /**
   * API key for DIRECT calls. When set, sent as `Authorization: Bearer <key>`.
   * Leave unset to use the secure dev proxy. NOT recommended in the browser.
   */
  apiKey?: string;
  /** Model id. Defaults to `"deepseek-chat"`. */
  model?: string;
  /** Sampling temperature passed through to the API. Defaults to `0.7`. */
  temperature?: number;
  /** Per-call timeout in milliseconds before the request is aborted. Defaults to 30000. */
  timeoutMs?: number;
  /** Injectable `fetch` (for tests/non-browser). Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
}

/** Minimal shape of the OpenAI-compatible chat-completions response we read. */
interface ChatCompletionResponse {
  choices?: Array<{
    message?: { content?: unknown };
    finish_reason?: unknown;
  }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
  };
}

const DEFAULT_ENDPOINT = "/api/deepseek/chat/completions";
const DEFAULT_MODEL = "deepseek-chat";
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Create an {@link LLMProvider} that calls DeepSeek's Chat Completions API.
 *
 * `generate` builds a two-message conversation (optional system framing + the
 * user prompt), POSTs it, and maps the reply to {@link LlmProviderResponse}. It
 * throws on a network error, a non-2xx status, or a malformed/empty body; the
 * {@link LlmGateway} catches that and returns a recoverable failure outcome.
 */
export function createDeepSeekProvider(options: DeepSeekProviderOptions = {}): LLMProvider {
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const model = options.model ?? DEFAULT_MODEL;
  const temperature = options.temperature ?? DEFAULT_TEMPERATURE;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  return {
    async generate(request: LlmGenerationRequest): Promise<LlmProviderResponse> {
      const messages: Array<{ role: "system" | "user"; content: string }> = [];
      if (typeof request.system === "string" && request.system.length > 0) {
        messages.push({ role: "system", content: request.system });
      }
      messages.push({ role: "user", content: request.prompt });

      const body: Record<string, unknown> = {
        model,
        messages,
        temperature: request.temperature ?? temperature,
        stream: false,
      };
      if (typeof request.maxTokens === "number") {
        body.max_tokens = request.maxTokens;
      }

      const headers: Record<string, string> = { "content-type": "application/json" };
      if (options.apiKey !== undefined && options.apiKey.length > 0) {
        headers.Authorization = `Bearer ${options.apiKey}`;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        const detail = await safeText(response);
        throw new Error(`DeepSeek request failed: ${response.status} ${response.statusText} ${detail}`.trim());
      }

      const data = (await response.json()) as ChatCompletionResponse;
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length === 0) {
        throw new Error("DeepSeek response contained no text content");
      }

      const result: LlmProviderResponse = { text: content };
      const finishReason = data.choices?.[0]?.finish_reason;
      if (typeof finishReason === "string") {
        result.finishReason = finishReason;
      }
      const usage = mapUsage(data.usage);
      if (usage !== undefined) {
        result.usage = usage;
      }
      return result;
    },
  };
}

/** Map DeepSeek's snake_case usage to the gateway's {@link LlmUsage}, when present. */
function mapUsage(usage: ChatCompletionResponse["usage"]): LlmUsage | undefined {
  if (usage === undefined || usage === null) {
    return undefined;
  }
  const mapped: LlmUsage = {};
  if (typeof usage.prompt_tokens === "number") {
    mapped.promptTokens = usage.prompt_tokens;
  }
  if (typeof usage.completion_tokens === "number") {
    mapped.completionTokens = usage.completion_tokens;
  }
  return mapped;
}

/** Read a response body as text without throwing (best-effort error detail). */
async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 500);
  } catch {
    return "";
  }
}
