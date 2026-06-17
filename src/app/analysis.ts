/**
 * 应用层 LLM 分析助手 —— 给「今天」记录做真实情绪分析、给「回顾」生成 mirror 的总结。
 *
 * 这些都走已接好的 LlmGateway（默认 DeepSeek，过非诊断守卫）。失败/离线时回退到
 * 本地中文关键词启发式或中性默认值，绝不抛错。
 */

import type { LlmGateway } from "@/llm/llm-gateway";

/** 一条记录的情绪内容（与 EmotionalEvent.emotion 同形）。 */
export interface EmotionResult {
  label: string;
  valence: number;
  themes: string[];
}

/** 本地中文/英文关键词启发式（离线或 LLM 失败时的回退）。 */
const EMOTION_LEXICON: ReadonlyArray<{ match: RegExp; label: string; valence: number; theme: string }> = [
  { match: /开心|高兴|快乐|愉快|兴奋|happy|glad|joy/i, label: "开心", valence: 0.8, theme: "喜悦" },
  { match: /感恩|感谢|温暖|被爱|grateful/i, label: "感恩", valence: 0.7, theme: "感恩" },
  { match: /平静|放松|安心|踏实|轻松|calm|relaxed/i, label: "平静", valence: 0.4, theme: "平静" },
  { match: /焦虑|担心|紧张|压力|不安|忐忑|anx|worry|stress/i, label: "焦虑", valence: -0.5, theme: "焦虑" },
  { match: /难过|伤心|低落|失落|沮丧|想哭|委屈|sad|down/i, label: "难过", valence: -0.6, theme: "低落" },
  { match: /生气|愤怒|烦躁|恼火|气愤|angry|mad/i, label: "烦躁", valence: -0.5, theme: "愤怒" },
  { match: /疲惫|累|精疲力竭|耗尽|tired|exhausted/i, label: "疲惫", valence: -0.3, theme: "疲惫" },
];

/** 关键词启发式：命中则给出情绪,否则返回 null。 */
export function keywordEmotion(text: string): EmotionResult | null {
  for (const rule of EMOTION_LEXICON) {
    if (rule.match.test(text)) {
      return { label: rule.label, valence: rule.valence, themes: [rule.theme] };
    }
  }
  return null;
}

/** 把 valence 夹到 [-1,1];非数字回退 0。 */
function clampValence(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/** 从可能带 ``` 包裹/前后缀的文本里抽出第一个 JSON 对象并解析。 */
function parseJsonObject(text: string): Record<string, unknown> | null {
  const match = /\{[\s\S]*\}/.exec(text);
  if (match === null) return null;
  try {
    const obj = JSON.parse(match[0]) as unknown;
    return obj !== null && typeof obj === "object" ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const EMOTION_SYSTEM = "你是一个情绪分析器。只输出一个 JSON 对象，不要任何多余文字或解释。";

/**
 * 用 LLM 分析一段中文记录的主要情绪,返回 {label, valence, themes}。
 * 失败/无法解析时回退到关键词启发式,再回退到中性。永不抛错。
 */
export async function analyzeEmotion(
  gateway: Pick<LlmGateway, "generate">,
  text: string,
): Promise<EmotionResult> {
  const prompt =
    `分析下面这段中文记录所表达的“主要情绪”。严格返回如下 JSON：\n` +
    `{"label":"2-4个字的情绪词","valence":-1到1之间的数字(负为消极,0为中性,正为积极),"themes":["1-3个主题词"]}\n` +
    `记录："""${text}"""`;

  try {
    const outcome = await gateway.generate({ system: EMOTION_SYSTEM, prompt, temperature: 0 });
    if (outcome.ok) {
      const obj = parseJsonObject(outcome.text);
      if (obj !== null && typeof obj.label === "string" && obj.label.trim().length > 0) {
        const themes = Array.isArray(obj.themes)
          ? obj.themes.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          : [];
        return { label: obj.label.trim().slice(0, 8), valence: clampValence(obj.valence), themes };
      }
    }
  } catch {
    /* 落到回退 */
  }
  return keywordEmotion(text) ?? { label: "中性", valence: 0, themes: [] };
}

const SUMMARY_SYSTEM =
  "你是 Mirror，一个温柔、不评判的陪伴者。用中文、像镜子一样把用户自己的情绪与主题温和地反映回去。" +
  "不要给建议，不要诊断，不要替用户做决定。2 到 4 句话，简短克制。";

/**
 * 基于用户最近的记录生成一段 mirror 的总结(中文)。失败时返回 null。
 */
export async function summarizeEntries(
  gateway: Pick<LlmGateway, "generate">,
  entries: ReadonlyArray<{ text: string; created_at: number }>,
): Promise<string | null> {
  if (entries.length === 0) return null;
  const corpus = [...entries]
    .sort((a, b) => a.created_at - b.created_at)
    .slice(-20)
    .map((e) => `- ${e.text}`)
    .join("\n");
  const prompt =
    `这是用户最近的一些记录。请像镜子一样，温和地把其中反复出现的情绪与主题反映给“你”（称呼用户为“你”）。\n\n${corpus}`;
  try {
    const outcome = await gateway.generate({ system: SUMMARY_SYSTEM, prompt, temperature: 0.6 });
    if (outcome.ok && outcome.text.trim().length > 0) return outcome.text.trim();
  } catch {
    /* 忽略 */
  }
  return null;
}

const PERSONA_SYSTEM =
  "你是 Mirror，一个稳定、客观的观察者。请用中文对这个人做一段有深度的“解读”，称呼对方为“你”。" +
  "要求：基于给到的统计与记录，给出具体、有条理的解读，而不是泛泛的概括。" +
  "请落到这几层并可以分点：" +
  "1) 你反复出现的情绪与主题，以及它们之间的联系；" +
  "2) 可能的模式与内在张力（例如某种情绪常和哪类处境/人一起出现、前后是否有矛盾或转变）；" +
  "3) 从不同角度给出几种可能的解释，并说明这只是基于现有记录的推测。" +
  "可以指出事实、模式、矛盾与不同视角。" +
  "但绝不要给建议、劝告、推荐或方案，不要替对方做决定，也不要空泛安慰或共情式附和、不要渲染情绪。" +
  "只依据给到的材料，不要编造材料里没有的事实；材料不足时如实说明哪里还看不清。";

/**
 * 基于用户记录 + 本地统计，生成一段“Mirror 眼中的你”的客观解读（中文）。失败返回 null。
 */
export async function sketchPersona(
  gateway: Pick<LlmGateway, "generate">,
  entries: ReadonlyArray<{ text: string; created_at: number }>,
  statsSummary: string,
): Promise<string | null> {
  if (entries.length === 0) return null;
  const corpus = [...entries]
    .sort((a, b) => a.created_at - b.created_at)
    .slice(-30)
    .map((e) => `- ${e.text}`)
    .join("\n");
  const prompt =
    `下面是关于一个人的统计摘要和最近的记录。请对“你”做一段客观、有条理的解读（可分点，但不要冗长堆砌）。\n\n` +
    `【统计摘要】\n${statsSummary}\n\n【最近的记录】\n${corpus}`;
  try {
    const outcome = await gateway.generate({ system: PERSONA_SYSTEM, prompt, temperature: 0.6 });
    if (outcome.ok && outcome.text.trim().length > 0) return outcome.text.trim();
  } catch {
    /* 忽略 */
  }
  return null;
}
