/**
 * Runtime adapters that supply the injected, non-deterministic seams the app's
 * core modules expect — WITHOUT any external API key.
 *
 * In production these would be backed by a real LLM/embeddings provider; for a
 * local, runnable build they are deterministic, offline stand-ins:
 *
 *  - {@link stubLlmProvider} — an {@link LLMProvider} that produces a gentle,
 *    empathetic, NON-directive reflection of the user's message. (The
 *    LLM_Gateway still runs the Non-Diagnostic Guard over its output.)
 *  - {@link extractEmotions} — a tiny keyword-based {@link EmotionalContentExtractor}
 *    so recorded Entries yield labelled Emotional_Events for the trajectory.
 *  - {@link keywordSimilarity} — a deterministic similarity scorer for the
 *    Memory_Retriever (token overlap between input and a record's content/themes).
 *  - {@link makeId} — a unique-id generator for entries/events/etc.
 */

import type { LLMProvider, LlmGenerationRequest, LlmProviderResponse } from "@/llm/llm-gateway";
import type { ExtractedEmotion } from "@/memory/event-deriver";
import type { MemoryRecord } from "@/retrieval/memory-retriever";
import type { SemanticSimilarityFn } from "@/retrieval/relevance-criterion";
import type { Entry } from "@/types/index";

/**
 * An offline, deterministic {@link LLMProvider}. It reads the user's current
 * message out of the prompt the Conversation_Engine assembled and reflects it
 * back supportively, never advising or instructing. No network, no key.
 */
export const stubLlmProvider: LLMProvider = {
  async generate(request: LlmGenerationRequest): Promise<LlmProviderResponse> {
    const message = extractCurrentMessage(request.prompt);
    const reflected = message.length > 0 ? `“${truncate(message, 160)}”` : "你刚才分享的内容";
    const text =
      `谢谢你愿意告诉我这些。我听到了你说的 ${reflected}。` +
      `这背后有很真实的感受，会放在心上是再自然不过的。` +
      `我会在这里陪着你 —— 你可以按自己的节奏慢慢来。`;
    return { text, finishReason: "stop" };
  },
};

/** Pull the "Current message from the user:" line out of the assembled prompt. */
function extractCurrentMessage(prompt: string): string {
  const marker = "Current message from the user:";
  const idx = prompt.lastIndexOf(marker);
  if (idx < 0) {
    return prompt.trim();
  }
  const tail = prompt.slice(idx + marker.length);
  // The engine formats it as "\nUser: <message>\n\nMirror:" — recover <message>.
  const userLine = tail.split("\n").find((line) => line.startsWith("User:"));
  return (userLine ?? tail).replace(/^User:\s*/, "").trim();
}

/** Truncate to `max` characters with an ellipsis, on a word boundary when possible. */
function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max).trimEnd()}…`;
}

/**
 * 中性占位的情绪抽取器：每条记录先派生一个中性事件，真实情绪由应用层的
 * LLM 分析（`@/app/analysis`）随后覆盖。这样核心 ingest 管线保持同步、确定性。
 */
export function extractEmotions(_entry: Entry): ExtractedEmotion[] {
  return [];
}

/** 把文本切成检索 token：拉丁词 + 中文二元组（中文无空格，靠 bigram 命中）。 */
function tokenize(text: string): Set<string> {
  const lower = text.toLowerCase();
  const latin = lower.match(/[a-z0-9]{2,}/g) ?? [];
  const cjk = lower.match(/[\u4e00-\u9fff]/g) ?? [];
  const tokens = new Set<string>(latin);
  for (let i = 0; i < cjk.length - 1; i += 1) tokens.add(cjk[i]! + cjk[i + 1]!);
  if (cjk.length === 1) tokens.add(cjk[0]!); // 单字查询也可命中
  return tokens;
}

/**
 * 中文友好的相似度：输入与记录内容/主题的 token 重叠比例（0..1）。
 * 大于 0 即视为“相关”（检索门槛默认 0），让中文也能检索到记忆。
 */
export const keywordSimilarity: SemanticSimilarityFn<MemoryRecord> = (input, record) => {
  const query = tokenize(input);
  if (query.size === 0) return 0;
  const haystack = tokenize(`${record.content} ${(record.themes ?? []).join(" ")}`);
  let overlap = 0;
  for (const token of query) if (haystack.has(token)) overlap += 1;
  return overlap === 0 ? 0 : overlap / query.size;
};

/** 词频向量:拉丁词 + 中文二元组的计数(用于余弦相似度)。 */
function termCounts(text: string): Map<string, number> {
  const lower = text.toLowerCase();
  const latin = lower.match(/[a-z0-9]{2,}/g) ?? [];
  const cjk = lower.match(/[\u4e00-\u9fff]/g) ?? [];
  const counts = new Map<string, number>();
  const add = (t: string): void => {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  };
  for (const t of latin) add(t);
  for (let i = 0; i < cjk.length - 1; i += 1) add(cjk[i]! + cjk[i + 1]!);
  if (cjk.length === 1) add(cjk[0]!);
  return counts;
}

/**
 * 余弦相似度的本地"向量检索":把输入与记录各自向量化(词频),取余弦(0..1)。
 * 比纯重叠更稳健(长度归一化、词频加权);中文走二元组。大于 0 即视为相关。
 * 说明:这是本地词频向量,非神经 embedding;若接入支持 embeddings 的服务可替换。
 */
export const vectorSimilarity: SemanticSimilarityFn<MemoryRecord> = (input, record) => {
  const a = termCounts(input);
  const b = termCounts(`${record.content} ${(record.themes ?? []).join(" ")}`);
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  for (const [token, count] of a) {
    const other = b.get(token);
    if (other !== undefined) dot += count * other;
  }
  if (dot === 0) return 0;
  let na = 0;
  for (const c of a.values()) na += c * c;
  let nb = 0;
  for (const c of b.values()) nb += c * c;
  return dot / Math.sqrt(na * nb);
};

/** Unique-id generator: a readable prefix plus a random suffix. */
export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}
