/**
 * 应用层「画像」聚合 —— 从内存快照实时统计出“Mirror 眼中的你”所需的数据。
 *
 * 纯函数、确定性、零网络：不动任何核心模块，只读取 snapshot 里已持久化的记录与
 * 情绪事件。情绪倾向基于已被 LLM 真实分析过的 valence；提到的人在关系记忆为空时，
 * 退而用一份中文称谓词典从记录正文里做轻量启发式抽取（仅用于展示）。
 */

import type { MemorySnapshot } from "@/types/index";

export interface NamedCount {
  label: string;
  count: number;
}

export interface PersonaStats {
  /** 「今天」记录条数（不含倾诉沉淀的 convmsg）。 */
  recordEntries: number;
  /** 倾诉里沉淀为记忆的消息条数。 */
  convEntries: number;
  /** 最早 / 最近一条记录的时间戳（无记录则为 null）。 */
  firstAt: number | null;
  lastAt: number | null;
  /** 参与情绪统计的事件数。 */
  emotionCount: number;
  /** 积极 / 消极 / 中性占比（0..1，三者相加约为 1）。 */
  positiveRatio: number;
  negativeRatio: number;
  neutralRatio: number;
  /** 平均情绪值（valence，-1..1）。 */
  avgValence: number;
  /** 高频情绪标签（降序，最多 5）。 */
  topEmotions: NamedCount[];
  /** 高频主题（降序，最多 6）。 */
  topThemes: NamedCount[];
  /** 提到的人 / 称谓（最多 8）。 */
  people: string[];
}

/** 中文常见关系称谓（关系记忆为空时，从正文里轻量抽取，仅供展示）。 */
const RELATION_LEXICON: readonly string[] = [
  "妈妈", "母亲", "爸爸", "父亲", "爷爷", "奶奶", "外婆", "外公", "姥姥", "姥爷",
  "老婆", "妻子", "老公", "丈夫", "男朋友", "女朋友", "男友", "女友", "对象",
  "孩子", "儿子", "女儿", "宝宝", "哥哥", "姐姐", "弟弟", "妹妹",
  "老板", "领导", "同事", "下属", "客户", "朋友", "闺蜜", "兄弟", "室友", "老师", "同学",
];

function rankCounts(counts: Map<string, number>, limit: number): NamedCount[] {
  return [...counts.entries()]
    .filter(([label]) => label.trim().length > 0)
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : 1))
    .slice(0, limit);
}

/** 从快照计算画像统计。纯函数。 */
export function computePersonaStats(snapshot: MemorySnapshot): PersonaStats {
  const recordEntries = snapshot.entries.filter((e) => !e.entry_id.startsWith("convmsg"));
  const convEntries = snapshot.entries.filter((e) => e.entry_id.startsWith("convmsg"));

  const times = snapshot.entries.map((e) => e.created_at).filter((t) => Number.isFinite(t));
  const firstAt = times.length > 0 ? Math.min(...times) : null;
  const lastAt = times.length > 0 ? Math.max(...times) : null;

  const events = snapshot.emotionalEvents;
  const emotionCount = events.length;
  let positive = 0;
  let negative = 0;
  let neutral = 0;
  let valenceSum = 0;
  const emotionCounts = new Map<string, number>();
  const themeCounts = new Map<string, number>();
  for (const ev of events) {
    const v = ev.emotion.valence;
    valenceSum += v;
    if (v > 0.15) positive += 1;
    else if (v < -0.15) negative += 1;
    else neutral += 1;
    const label = ev.emotion.label.trim();
    if (label.length > 0 && label !== "中性") {
      emotionCounts.set(label, (emotionCounts.get(label) ?? 0) + 1);
    }
    for (const theme of ev.emotion.themes) {
      const t = theme.trim();
      if (t.length > 0) themeCounts.set(t, (themeCounts.get(t) ?? 0) + 1);
    }
  }
  const denom = emotionCount === 0 ? 1 : emotionCount;

  // 提到的人：优先用关系记忆；为空时从正文里按称谓词典轻量抽取。
  const peopleSet = new Set<string>();
  for (const r of snapshot.relationalMemories) {
    const name = r.display_name.trim();
    if (name.length > 0) peopleSet.add(name);
  }
  if (peopleSet.size === 0) {
    const corpus = recordEntries.map((e) => e.text).join("\n");
    for (const term of RELATION_LEXICON) {
      if (corpus.includes(term)) peopleSet.add(term);
    }
  }

  return {
    recordEntries: recordEntries.length,
    convEntries: convEntries.length,
    firstAt,
    lastAt,
    emotionCount,
    positiveRatio: positive / denom,
    negativeRatio: negative / denom,
    neutralRatio: neutral / denom,
    avgValence: emotionCount === 0 ? 0 : valenceSum / emotionCount,
    topEmotions: rankCounts(emotionCounts, 5),
    topThemes: rankCounts(themeCounts, 6),
    people: [...peopleSet].slice(0, 8),
  };
}

/** 把统计压成一段给 LLM 的纯文本摘要（喂给 sketchPersona）。 */
export function personaStatsSummary(stats: PersonaStats): string {
  const pct = (n: number): string => `${Math.round(n * 100)}%`;
  const lines = [
    `记录条数：${stats.recordEntries}（倾诉沉淀 ${stats.convEntries}）`,
    `情绪事件：${stats.emotionCount}，平均情绪值 ${stats.avgValence.toFixed(2)}`,
    `情绪占比：积极 ${pct(stats.positiveRatio)} / 中性 ${pct(stats.neutralRatio)} / 消极 ${pct(stats.negativeRatio)}`,
    `高频情绪：${stats.topEmotions.map((e) => `${e.label}×${e.count}`).join("、") || "（暂无）"}`,
    `高频主题：${stats.topThemes.map((t) => `${t.label}×${t.count}`).join("、") || "（暂无）"}`,
    `提到的人：${stats.people.join("、") || "（暂无）"}`,
  ];
  return lines.join("\n");
}
