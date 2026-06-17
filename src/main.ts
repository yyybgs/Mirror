/**
 * Mirror — 运行时入口（中文界面 · Warm Editorial 设计）。
 *
 * 启动响应式 PWA 外壳，把既有的框架无关视图模型接到真实核心模块：加密
 * Memory_Store（localStorage）、危机优先的 ingest 管线、走单一 Retrieval_Gateway 的
 * Conversation_Engine、Deliberation_Support、Review 投影、设置 + 隐私控制。
 *
 * 界面采用 mirror 设计系统（暖纸质底、赤陶主色、鼠尾草辅色、Instrument Serif +
 * 思源宋/黑体、胶囊按钮、柔和卡片、固定左侧导航）。核心模块保持不变；本入口在应用层
 * 用中文 + 设计令牌重新渲染，并通过依赖注入把对话系统提示、危机资源、反思措辞替换为中文。
 */

import "@/styles/mirror.css";
import { mustShowDisclosure, acknowledge } from "@/client/disclosure/disclosure-gate";
import {
  initialRecordState,
  setText,
  beginSubmit,
  submitFromState,
  type RecordViewState,
} from "@/client/record/record-view";
import {
  createConversationState,
  beginSending,
  sendMessage,
  type ConversationViewState,
} from "@/client/conversation/conversation-view";
import { createConversationEngine } from "@/conversation/conversation-engine";
import type { ConversationTurn } from "@/conversation/conversation-engine";
import { buildReviewModel, selectInsight } from "@/client/review/review-view-client";
import type { SupportingRecord } from "@/review/review-view";
import { reflect, type ReflectResult, type PhrasingGateway } from "@/deliberation/deliberation-support";
import { createSettingsController, type SettingsController } from "@/client/settings/settings-view";
import type { SettingsViewControls } from "@/client/settings/settings-view";
import { SETTINGS_BOUNDS, type SettingsStore } from "@/settings/settings";
import { MAX_ENTRY_CODE_POINTS } from "@/validation/entry-validator";
import { createMemoryStore } from "@/storage/memory-store";
import { createMemoryRetriever, type MemoryRecord } from "@/retrieval/memory-retriever";
import { createLlmGateway } from "@/llm/llm-gateway";
import { createState } from "@/cost/cost-governor";
import {
  approve as approveStep,
  cancel as cancelPlan,
  createTaskAgent,
  executePlan,
  isDecomposed,
  reject as rejectStep,
  undo as undoAction,
  type ExecutePlanDeps,
  type PlanGateway,
} from "@/task/task-agent";
import { buildTaskModel } from "@/client/task/task-view";
import { classify as classifyCrisis } from "@/crisis/crisis-detector";
import {
  ingestEntry,
  type IngestInput,
  type IngestResult,
  type IngestDeps,
  type IngestPersistencePort,
} from "@/pipeline/ingest-pipeline";
import type { ThemedRecord } from "@/memory/insight-eligibility";
import type {
  DisclosureState,
  MemorySnapshot,
  PersonaModel,
  Insight,
  Goal,
  TaskPlan,
  AuditRecord,
} from "@/types/index";
import type { CrisisResources } from "@/crisis/crisis-responder";
import { createLocalStorageRawStore } from "@/app/local-raw-store";
import { stubLlmProvider, extractEmotions, vectorSimilarity, makeId } from "@/app/runtime";
import { createDeepSeekProvider } from "@/app/deepseek-provider";
import { analyzeEmotion, summarizeEntries, sketchPersona } from "@/app/analysis";
import { classifyFile, extractText, readImage, type ImageAttachment } from "@/app/files";
import { computePersonaStats, personaStatsSummary, type PersonaStats } from "@/app/persona";

// ---------------------------------------------------------------------------
// 常量与状态
// ---------------------------------------------------------------------------

const USER_ID = "local-user";
const DISCLOSURE_KEY = "mirror:disclosure-state";
const CONVERSATION_KEY = "mirror:conversation";
const ATTACHMENT_PREFIX = "mirror:att:";
const PERSONA_SKETCH_KEY = "mirror:persona-sketch";

/** 读取某条记录的图片附件。 */
function loadAttachments(entryId: string): ImageAttachment[] {
  const raw = localStorage.getItem(ATTACHMENT_PREFIX + entryId);
  if (raw === null) return [];
  try {
    const arr = JSON.parse(raw) as ImageAttachment[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** 保存某条记录的图片附件(超出 localStorage 容量时忽略,不影响记录本身)。 */
function saveAttachments(entryId: string, images: ImageAttachment[]): void {
  if (images.length === 0) return;
  try {
    localStorage.setItem(ATTACHMENT_PREFIX + entryId, JSON.stringify(images));
  } catch {
    /* 容量超限:放弃存图,记录正文已保存 */
  }
}

/** 今天页:待保存的图片附件;倾诉页:待发送的单个附件。 */
let pendingImages: ImageAttachment[] = [];
/** 今天页:附件处理过程中的提示文案(如“最多 3 张”“图片过大”)。 */
let recordAttachNote: string | null = null;
/** 倾诉页:待随下一条消息发送的文本/PDF 抽取内容。 */
let pendingConvText: { name: string; text: string } | null = null;
/** 倾诉页:待展示的图片附件(无法被分析,仅作提示)。 */
let pendingConvImage: ImageAttachment | null = null;
/** 倾诉页:附件处理过程中的提示文案。 */
let convAttachNote: string | null = null;

/** Pending user message shown optimistically while mirror is "thinking". */
let pendingUserMessage: string | null = null;
/** Active typewriter interval handle (cleared on re-render / new send). */
let typingTimer: number | undefined;

interface Route {
  id: string;
  label: string;
  icon: string;
  eyebrow: string;
  title: string;
  wide?: boolean;
}

function dateEyebrow(): string {
  const d = new Date();
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 · 周${"日一二三四五六"[d.getDay()]}`;
}

const ROUTES: readonly Route[] = [
  { id: "today", label: "今天", icon: "sun", eyebrow: dateEyebrow(), title: "今天" },
  { id: "conversation", label: "倾诉", icon: "message", eyebrow: "倾诉 · 与 mirror 对话", title: "倾诉" },
  { id: "review", label: "回顾", icon: "chart", eyebrow: "回顾 · 你的轨迹", title: "回顾", wide: true },
  { id: "persona", label: "画像", icon: "user", eyebrow: "画像 · Mirror 眼中的你", title: "画像" },
  { id: "reflection", label: "反思", icon: "sprout", eyebrow: "反思 · 与自己对话", title: "反思" },
  { id: "task", label: "任务", icon: "target", eyebrow: "任务 · 有界自主执行", title: "任务", wide: true },
  { id: "settings", label: "设置", icon: "sliders", eyebrow: "设置", title: "设置" },
];

const ZH_DISCLOSURE =
  "Mirror 是一个陪伴与自我觉察的工具，帮助你随着时间留意自己的情绪模式。" +
  "它不能替代专业的心理健康服务，不提供诊断或临床判断，也不会替你做决定。" +
  "如果你正陷入困境，请联系专业的心理健康人士。";

const ZH_STORED_CATEGORIES: readonly string[] = [
  "你的文字记录 —— 你用自己的话写下的事件与感受。",
  "情绪事件 —— Mirror 从你的记录中提炼出的结构化情绪内容。",
  "关系记忆 —— 你提到的人与关系的相关信息。",
  "洞察 —— Mirror 在你累积的记录中发现的模式观察。",
  "图片附件、导入的聊天记录及其派生数据。",
  "自主任务数据 —— 任务计划与执行审计记录。",
  "人格与反思数据 —— 仅由你自己的记录派生。",
  "你的个人画像与设置。",
];

const ZH_SYSTEM_PROMPT = [
  "你是 Mirror，一个稳定、客观的陪伴者。",
  "请始终用中文回应。绝对不要使用任何括号内的动作、神态、旁白或场景描写（例如“（目光平静地注视着你）”“（停顿）”这类），不要扮演表情或动作，只用正常的话语直接说。",
  "先客观地接住：用平实的话复述/确认你听到的事实与处境，让对方感到被稳稳接住，而不是被安慰或被情绪化地附和。保持冷静、平实、不渲染情绪，不用夸张措辞或感叹。",
  "当用户要求你分析某件事（包括星座、人格类型、性格、关系、处境等）时，就直接给出客观、具体、有条理的分析，可以分点。不要回避、不要用“这只是标签”之类的话搪塞，也不要用反问代替分析。",
  "你可以指出其中的事实、模式、矛盾、不同角度与可能的解释；分析之后可以再邀请用户补充细节，但邀请不能取代分析本身。",
  "但绝不要给出指点、建议、劝告、推荐或方案，也不要替用户做任何决定（包括是否结束、继续、离开或修复一段关系）。",
  "只能引用提供给你的记忆上下文里出现过的过往事件，绝不编造或臆测上下文中没有的过往事实。",
].join("");

const ZH_NO_RECORD = "关于这件事，你的记录里我还没有相关内容。";
const ZH_GENERATION_FAILED = "我现在有点难以回应，我们待会儿再试一次。";

const ZH_CRISIS_RESOURCES: { message: string; contacts: Array<{ name: string; contact: string }> } = {
  message:
    "听起来你正经历非常艰难的时刻。你并不孤单，也值得被专业的人好好支持。" +
    "如果你有伤害自己的念头，请立刻联系下面的专业资源，或拨打紧急电话。",
  contacts: [
    { name: "希望24热线（全国）", contact: "400-161-9995" },
    { name: "北京心理危机研究与干预中心", contact: "010-82951332" },
    { name: "紧急情况", contact: "120 / 110" },
  ],
};

const zhPhrasing: PhrasingGateway = {
  reflection(context) {
    const n = context.supportingRecordIds.length;
    return {
      leaning: "更贴近你过往选择的那个方向",
      observationText: `在你自己的 ${n} 条记录里，你的倾向更偏向你以往应对类似情况的方式。`,
      options: [],
    };
  },
  suggestion(context) {
    const n = context.supportingRecordIds.length;
    return {
      inclinationText: `根据你过往的 ${n} 条记录和一贯的风格，你大概会倾向于选择以往让你觉得踏实的那条路。`,
      outcomeProjectionDescription: "一种可能是，这会与过去对你重要的东西保持一致。",
    };
  },
};

const store = createMemoryStore({ raw: createLocalStorageRawStore() });
let snapshot: MemorySnapshot;
let disclosureState: DisclosureState | undefined;
let recordState: RecordViewState = initialRecordState();
let conversationState: ConversationViewState = createConversationState(USER_ID);
let settingsController: SettingsController;
let taskPlan: TaskPlan | null = null;
let taskAudits: AuditRecord[] = [];
let taskCost = createState();
let taskNote: string | null = null;
let taskBusy = false;

const llmProvider = import.meta.env.VITE_USE_DEEPSEEK
  ? createDeepSeekProvider({
      endpoint: import.meta.env.VITE_DEEPSEEK_ENDPOINT,
      model: import.meta.env.VITE_DEEPSEEK_MODEL,
      apiKey: import.meta.env.VITE_DEEPSEEK_API_KEY,
    })
  : stubLlmProvider;

const gateway = createLlmGateway(llmProvider);
const engine = createConversationEngine({
  gateway,
  systemPrompt: ZH_SYSTEM_PROMPT,
  noRecordStatement: ZH_NO_RECORD,
  generationFailedStatement: ZH_GENERATION_FAILED,
});
const retriever = createMemoryRetriever({ similarity: vectorSimilarity });

/** 把长文切成带重叠的块（中文按字符）。短文本原样返回一块。 */
function chunkText(text: string, size = 140, overlap = 30): string[] {
  const t = text.trim();
  if (t.length <= size) return [t];
  const chunks: string[] = [];
  let start = 0;
  while (start < t.length) {
    chunks.push(t.slice(start, start + size));
    if (start + size >= t.length) break;
    start += size - overlap;
  }
  return chunks;
}

/** 把快照投影成可检索记录：长记录切块，叠加情绪事件/关系/洞察（应用层,可切块）。 */
function buildMemoryRecords(s: MemorySnapshot): MemoryRecord[] {
  const records: MemoryRecord[] = [];
  for (const e of s.entries) {
    const chunks = chunkText(e.text);
    chunks.forEach((chunk, i) => {
      records.push({
        id: chunks.length > 1 ? `${e.entry_id}#${i}` : e.entry_id,
        user_id: e.user_id,
        content: chunk,
        timestamp: e.created_at,
      });
    });
  }
  for (const ev of s.emotionalEvents) {
    records.push({
      id: ev.event_id,
      user_id: ev.user_id,
      content: `${ev.emotion.label} ${ev.scene ?? ""}`.trim(),
      themes: ev.emotion.themes,
      timestamp: ev.recorded_at,
    });
  }
  for (const r of s.relationalMemories) {
    records.push({
      id: r.relation_id,
      user_id: r.user_id,
      content: `${r.display_name} ${r.themes.join(" ")}`.trim(),
      themes: r.themes,
      timestamp: r.last_updated_at,
    });
  }
  for (const ins of s.insights) {
    records.push({
      id: ins.insight_id,
      user_id: ins.user_id,
      content: ins.description,
      themes: [ins.pattern_key],
      timestamp: ins.generated_at,
    });
  }
  return records;
}

/** 单一检索入口：应用层投影 + 切块 + 向量检索，按 retrieval_limit 截断。 */
function retrieveForInput(input: string): MemoryRecord[] {
  return retriever.retrieve(input, buildMemoryRecords(snapshot), USER_ID, Date.now(), {
    retrieval_limit: snapshot.settings.retrieval_limit,
  });
}

// ---------------------------------------------------------------------------
// Ingest 接线
// ---------------------------------------------------------------------------

function themedFrom(s: MemorySnapshot): ThemedRecord[] {
  return [
    ...s.emotionalEvents.map((ev) => ({
      record_id: ev.event_id,
      themes: ev.emotion.themes,
      emotional_state: ev.emotion.label,
    })),
    ...s.relationalMemories.map((r) => ({
      record_id: r.relation_id,
      themes: r.themes,
      person_key: r.person_key,
    })),
  ];
}

const ingestPort: IngestPersistencePort = {
  putEntry: (entry) => store.putEntry(USER_ID, entry),
  putEmotionalEvent: (event) => store.putEmotionalEvent(USER_ID, event),
  putRelationalMemory: (memory) => store.putRelationalMemory(USER_ID, memory),
  putProfile: (profile) => store.putProfile(USER_ID, profile),
  listRelationalMemories: async (uid) => (await store.loadAll(uid)).relationalMemories,
  listThemedRecords: async (uid) => themedFrom(await store.loadAll(uid)),
  getProfile: async (uid) => (await store.loadAll(uid)).profile,
};

const ingestDeps: IngestDeps = {
  store: ingestPort,
  extractEmotions,
  extractPeople: () => [],
  now: () => Date.now(),
  newEntryId: () => makeId("entry"),
  newRelationId: () => makeId("rel"),
  crisisResources: ZH_CRISIS_RESOURCES,
};

async function submitEntry(input: IngestInput): Promise<IngestResult> {
  const result = await ingestEntry(input, ingestDeps);
  snapshot = await store.loadAll(USER_ID);
  if (result.kind === "ingested") {
    await enrichEntryEmotion(result.entry.entry_id);
  }
  return result;
}

/**
 * 把「倾诉」里用户说的话沉淀为可检索记忆（带 `convmsg-` 来源标记，不进「今天」列表）。
 * 仍走危机优先的 ingest 管线，并做真实情绪分析。太短的消息(<4 字)跳过以减少噪声。
 */
async function memorizeMessage(text: string): Promise<void> {
  if (text.trim().length < 4) return;
  const res = await ingestEntry(
    { userId: USER_ID, text },
    { ...ingestDeps, newEntryId: () => makeId("convmsg") },
  );
  snapshot = await store.loadAll(USER_ID);
  if (res.kind === "ingested") await enrichEntryEmotion(res.entry.entry_id);
}

/**
 * 用 LLM 对刚保存的记录做真实情绪分析，覆盖那条中性的派生情绪事件（valence 等）。
 * 失败/离线时 analyzeEmotion 会回退到关键词或中性。完成后刷新快照。
 */
async function enrichEntryEmotion(entryId: string): Promise<void> {
  const entry = snapshot.entries.find((e) => e.entry_id === entryId);
  const event = snapshot.emotionalEvents.find((e) => e.entry_id === entryId);
  if (entry === undefined || event === undefined) return;
  const emo = await analyzeEmotion(gateway, entry.text);
  await store.putEmotionalEvent(USER_ID, {
    ...event,
    emotion: { label: emo.label, valence: emo.valence, themes: emo.themes },
  });
  snapshot = await store.loadAll(USER_ID);
}

// ---------------------------------------------------------------------------
// 设置接线
// ---------------------------------------------------------------------------

const settingsStore: SettingsStore = {
  save: (value) => {
    snapshot = { ...snapshot, settings: value };
    void store.putSettings(USER_ID, value);
  },
  load: (_userId) => snapshot.settings,
};

const settingsControls: SettingsViewControls = {
  store: settingsStore,
  exportAll: (uid) => store.export(uid),
  deleteAll: async (uid) => {
    await store.deleteAll(uid);
    snapshot = await store.loadAll(uid);
  },
  deleteEntry: async (uid, entryId) => {
    await store.deleteEntry(uid, entryId);
    snapshot = await store.loadAll(uid);
  },
};

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

function personaFor(s: MemorySnapshot): PersonaModel {
  return (
    s.personaModel ?? {
      user_id: USER_ID,
      recurring_themes: s.profile?.recurring_themes ?? [],
      emotional_tendencies: s.profile?.emotional_tendencies ?? [],
      values_priorities: [],
      communication_style: [],
      important_people: s.profile?.named_people ?? [],
      source_record_ids: [],
      updated_at: Date.now(),
    }
  );
}

function currentRoute(): string {
  const hash = window.location.hash.replace(/^#\//, "").trim();
  if (hash === "disclosure") return "disclosure";
  return ROUTES.some((r) => r.id === hash) ? hash : "today";
}

function el<T extends Element = HTMLElement>(root: ParentNode, selector: string): T | null {
  return root.querySelector<T>(selector);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isoTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return String(epochMs);
  return new Date(epochMs).toLocaleString("zh-CN", { hour12: false });
}

/**
 * 兜底清洗:去掉模型回复里的“括号旁白/动作/神态”(如“（目光平静地注视着你）”)。
 * 只清理较短(<=40 字)的括号内容,避免误删正常的长括号说明。全角与行首半角都清理。
 */
function stripStageDirections(text: string): string {
  return text
    .replace(/（[^（）]{0,40}）/g, "")
    .replace(/^\s*\([^()]{0,40}\)\s*/, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// 内联 SVG 图标（线性、圆角端点，呼应 Lucide 气质）。
const ICONS: Record<string, string> = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  message: '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7A8.4 8.4 0 0 1 4 11.5 8.5 8.5 0 0 1 12.5 3 8.5 8.5 0 0 1 21 11.5z"/>',
  chart: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
  sprout: '<path d="M7 20h10"/><path d="M12 20V9"/><path d="M12 13C12 10 9.5 8 6.5 8 6.5 11 9 13 12 13z"/><path d="M12 11c0-2.5 2.5-4 5-4 0 2.5-2.5 4-5 4z"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  upload: '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 21h14"/>',
  sliders: '<line x1="4" y1="8" x2="20" y2="8"/><circle cx="9" cy="8" r="2"/><line x1="4" y1="16" x2="20" y2="16"/><circle cx="15" cy="16" r="2"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  send: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  check: '<path d="m20 6-11 11-5-5"/>',
  flame: '<path d="M12 2c1.2 3.5 4 4.6 4 8a4 4 0 0 1-8 0c0-1.6.8-2.7 1.8-3.6C10 8.2 11.4 8 12 6c.2 1.4 1.2 2 1.5 2.8"/>',
  mirror: '<circle cx="12" cy="12" r="9"/><line x1="5" y1="12" x2="19" y2="12"/><circle cx="12" cy="8.4" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="15.6" r="1.1" fill="currentColor" stroke="none" opacity="0.4"/>',
};

function icon(name: string, size = 18): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`
  );
}

/** 把中文情绪标签映射到情绪光谱色,用于轨迹/标签着色。 */
function moodColor(label: string): string {
  if (label.includes("开心") || label.includes("喜悦")) return "var(--mood-joy)";
  if (label.includes("平静") || label.includes("反思")) return "var(--mood-calm)";
  if (label.includes("难过") || label.includes("低落")) return "var(--mood-low)";
  if (label.includes("焦虑")) return "var(--mood-anxious)";
  if (label.includes("烦躁") || label.includes("愤怒")) return "var(--mood-anger)";
  if (label.includes("感恩")) return "var(--mood-gratitude)";
  return "var(--mood-calm)";
}

function tag(label: string): string {
  const color = moodColor(label);
  return `<span class="tag" style="color:${color}"><span class="tag__dot"></span>${escapeHtml(label)}</span>`;
}

function crisisHtml(resources: CrisisResources): string {
  const contacts = resources.contacts
    .map((c) => `<li>${escapeHtml(c.name)}：${escapeHtml(c.contact)}</li>`)
    .join("");
  return `<aside class="crisis" role="alert"><p>${escapeHtml(resources.message)}</p><ul>${contacts}</ul></aside>`;
}

// ---------------------------------------------------------------------------
// 顶层渲染 + 路由
// ---------------------------------------------------------------------------

function render(): void {
  const app = document.getElementById("app");
  if (app === null) return;

  if (mustShowDisclosure(disclosureState)) {
    renderDisclosureGate(app);
    return;
  }

  const route = currentRoute();
  const meta = ROUTES.find((r) => r.id === route);
  const eyebrow = route === "disclosure" ? "关于 mirror" : meta?.eyebrow ?? "";
  const title = route === "disclosure" ? "须知" : meta?.title ?? "今天";
  const wide = meta?.wide ?? false;
  const entryCount = snapshot.entries.filter((e) => !e.entry_id.startsWith("convmsg")).length;

  const navHtml = ROUTES.map((r) => {
    const active = r.id === route ? " is-active" : "";
    return `<a class="nav__item${active}" href="#/${r.id}">${icon(r.icon)}<span>${r.label}</span></a>`;
  }).join("");

  app.innerHTML = [
    '<div class="app">',
    '<aside class="sidebar">',
    `<div class="brand">${icon("mirror", 26)}<span class="brand__word">Mirror</span></div>`,
    `<nav class="nav">${navHtml}</nav>`,
    '<div class="sidebar__footer">',
    `<div class="streak">${icon("flame")}<div><div class="streak__n">${entryCount} 条</div><div class="streak__cap">记录在案</div></div></div>`,
    '<div class="user"><div class="user__avatar">你</div><div><div class="user__name">你</div><div class="user__plan">本地 · 数据仅存于此设备</div></div></div>',
    "</div>",
    "</aside>",
    '<main class="main">',
    '<header class="topbar"><div>',
    `<div class="m-eyebrow" style="margin-bottom:6px">${escapeHtml(eyebrow)}</div>`,
    `<h1 class="topbar__title">${escapeHtml(title)}</h1>`,
    "</div></header>",
    `<div class="scroll"><div class="measure${wide ? " measure--wide" : ""}" id="view-root"></div></div>`,
    "</main>",
    "</div>",
  ].join("");

  const viewRoot = document.getElementById("view-root");
  if (viewRoot !== null) renderRoute(viewRoot, route);
}

function renderRoute(root: HTMLElement, route: string): void {
  switch (route) {
    case "conversation":
      renderConversationRoute(root);
      break;
    case "review":
      renderReviewRoute(root);
      break;
    case "persona":
      renderPersonaRoute(root);
      break;
    case "reflection":
      renderReflectionRoute(root);
      break;
    case "task":
      renderTaskRoute(root);
      break;
    case "settings":
      renderSettingsRoute(root);
      break;
    case "disclosure":
      root.innerHTML = `<div class="card">${disclosureBodyHtml()}</div>`;
      break;
    case "today":
    default:
      renderRecordRoute(root);
      break;
  }
}

// ---------------------------------------------------------------------------
// 披露门
// ---------------------------------------------------------------------------

function disclosureBodyHtml(): string {
  const categories = ZH_STORED_CATEGORIES.map((c) => `<li>${escapeHtml(c)}</li>`).join("");
  return [
    `<p class="gate__sub">Mirror 会陪你梳理感受，但它不能替代专业帮助。</p>`,
    `<p class="hint">${escapeHtml(ZH_DISCLOSURE)}</p>`,
    `<div class="m-eyebrow">在你第一次记录之前，Mirror 会存储</div>`,
    `<ul class="gate__list">${categories}</ul>`,
  ].join("");
}

function renderDisclosureGate(app: HTMLElement): void {
  app.innerHTML = [
    '<main class="gate" role="dialog" aria-modal="true" aria-label="mirror 须知">',
    '<div class="gate__card">',
    `<div class="gate__brand">${icon("mirror", 30)}<span class="gate__brand-word">Mirror</span></div>`,
    '<h1 class="gate__title">欢迎使用 Mirror</h1>',
    disclosureBodyHtml(),
    '<div class="row-end"><button class="btn btn--primary" id="gate-accept">' + icon("check") + "我已了解，继续</button></div>",
    "</div>",
    "</main>",
  ].join("");

  el<HTMLButtonElement>(app, "#gate-accept")?.addEventListener("click", () => {
    const base: DisclosureState =
      disclosureState ?? { user_id: USER_ID, categories_disclosed_before_first_entry: false };
    disclosureState = acknowledge(base, Date.now());
    localStorage.setItem(DISCLOSURE_KEY, JSON.stringify(disclosureState));
    if (!window.location.hash) window.location.hash = "#/today";
    render();
  });
}

// ---------------------------------------------------------------------------
// 今天 / 记录
// ---------------------------------------------------------------------------

function recordStatusHtml(): string {
  if (recordState.status === "error" && recordState.error !== undefined) {
    const message =
      recordState.charCount > MAX_ENTRY_CODE_POINTS
        ? `内容有点长 —— 最多 ${MAX_ENTRY_CODE_POINTS} 字，当前 ${recordState.charCount} 字，删减一下再保存吧。`
        : recordState.retryable
          ? "保存没有完成 —— 你的文字还在。请再试一次。"
          : "请先写下一些内容再保存，哪怕只是几个字也好。";
    return `<p class="error-text" role="alert">${escapeHtml(message)}</p>`;
  }
  if (recordState.status === "confirmed") return '<p class="ok-text" role="status">已保存到今天，谢谢你愿意和我分享。</p>';
  if (recordState.status === "crisis" && recordState.crisisResources !== undefined) {
    return crisisHtml(recordState.crisisResources);
  }
  return "";
}

function attachmentThumbs(images: ImageAttachment[]): string {
  if (images.length === 0) return "";
  const thumbs = images
    .map(
      (im) =>
        `<img class="thumb" src="${im.dataUrl}" alt="${escapeHtml(im.name)}" title="${escapeHtml(im.name)}" />`,
    )
    .join("");
  return `<div class="attach-row">${thumbs}</div>`;
}

function recentEntriesHtml(): string {
  const recent = [...snapshot.entries]
    .filter((e) => !e.entry_id.startsWith("convmsg"))
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 8);
  if (recent.length === 0) {
    return '<p class="hint">还没有记录。此刻发生了什么？你有什么感受？</p>';
  }
  const items = recent
    .map((entry) => {
      const ev = snapshot.emotionalEvents.find((e) => e.entry_id === entry.entry_id);
      const moodTag = ev !== undefined ? tag(ev.emotion.label) : "";
      const atts = loadAttachments(entry.entry_id);
      return [
        '<article class="entry">',
        `<div class="entry__time">${escapeHtml(isoTime(entry.created_at))}</div>`,
        '<div class="entry__body">',
        `<div class="entry__head">${moodTag}</div>`,
        `<p class="entry__text">${escapeHtml(entry.text)}</p>`,
        attachmentThumbs(atts),
        "</div></article>",
      ].join("");
    })
    .join("");
  return [
    '<section style="display:flex;flex-direction:column;gap:14px">',
    `<div class="section-head"><h2 class="section-title">今天的记录</h2><span class="count">${recent.length} 条</span></div>`,
    `<div style="display:flex;flex-direction:column;gap:10px">${items}</div>`,
    "</section>",
  ].join("");
}

/** 处理「今天」选中的文件:文本/PDF 并入正文,图片读入待保存列表。 */
async function processRecordFiles(files: FileList, textarea: HTMLTextAreaElement | null): Promise<void> {
  recordAttachNote = null;
  let body = textarea?.value ?? recordState.text;
  for (const file of Array.from(files)) {
    const kind = classifyFile(file);
    if (kind === "image") {
      if (pendingImages.length >= 3) {
        recordAttachNote = "最多附加 3 张图片。";
        continue;
      }
      try {
        pendingImages.push(await readImage(file));
      } catch (error) {
        recordAttachNote = error instanceof Error ? error.message : "图片读取失败。";
      }
    } else if (kind === "text" || kind === "pdf") {
      try {
        const text = await extractText(file);
        if (text.length > 0) body = body.length > 0 ? `${body}\n\n【${file.name}】\n${text}` : `【${file.name}】\n${text}`;
      } catch {
        recordAttachNote = `无法读取 ${file.name}。`;
      }
    } else {
      recordAttachNote = `暂不支持的文件类型：${file.name}`;
    }
  }
  recordState = setText(recordState, body);
}

function renderRecordRoute(root: HTMLElement): void {
  const disabled = recordState.status === "submitting" ? " disabled" : "";
  root.innerHTML = [
    '<section class="card">',
    '<span class="m-eyebrow">记录此刻</span>',
    `<textarea class="textarea" aria-label="你的文字" placeholder="此刻发生了什么？你有什么感受？不必工整，写给自己就好。"${disabled}>${escapeHtml(
      recordState.text,
    )}</textarea>`,
    attachmentThumbs(pendingImages),
    pendingImages.length > 0
      ? '<div class="row-end"><button class="btn btn--ghost record__attach-clear" type="button">清除图片</button></div>'
      : "",
    recordAttachNote !== null ? `<p class="hint">${escapeHtml(recordAttachNote)}</p>` : "",
    recordStatusHtml(),
    '<input id="record-file" type="file" multiple accept="image/*,.txt,.md,.csv,.json,.pdf" style="display:none" />',
    '<div class="record__bar">',
    `<button class="btn btn--ghost record__attach" type="button"${disabled}>${icon("upload")}添加附件</button>`,
    '<div class="row-end">',
    `<span class="count">${recordState.charCount} / ${MAX_ENTRY_CODE_POINTS}</span>`,
    `<button class="btn btn--primary record__save"${disabled}>${icon("check")}保存</button>`,
    "</div></div>",
    "</section>",
    recentEntriesHtml(),
  ].join("");

  const textarea = el<HTMLTextAreaElement>(root, ".textarea");
  const fileInput = el<HTMLInputElement>(root, "#record-file");

  el<HTMLButtonElement>(root, ".record__attach")?.addEventListener("click", () => fileInput?.click());
  el<HTMLButtonElement>(root, ".record__attach-clear")?.addEventListener("click", () => {
    pendingImages = [];
    recordAttachNote = null;
    renderRecordRoute(root);
  });
  fileInput?.addEventListener("change", async () => {
    if (fileInput.files === null || fileInput.files.length === 0) return;
    await processRecordFiles(fileInput.files, textarea);
    renderRecordRoute(root);
  });

  el<HTMLButtonElement>(root, ".record__save")?.addEventListener("click", async () => {
    if (textarea !== null) recordState = setText(recordState, textarea.value);
    // 仅有图片、没有文字时,给一条占位文字以通过校验。
    if (recordState.text.trim().length === 0 && pendingImages.length > 0) {
      recordState = setText(recordState, `图片记录：${pendingImages.map((i) => i.name).join("、")}`);
    }
    recordState = beginSubmit(recordState);
    renderRecordRoute(root);
    const { state, result } = await submitFromState(recordState, { userId: USER_ID, submit: submitEntry });
    if (result.kind === "confirmed") {
      saveAttachments(result.confirmation.entryId, pendingImages);
      pendingImages = [];
      recordAttachNote = null;
      snapshot = await store.loadAll(USER_ID);
    }
    recordState = state;
    renderRecordRoute(root);
  });
}

// ---------------------------------------------------------------------------
// 倾诉 / 对话
// ---------------------------------------------------------------------------

/** Persist the conversation transcript so it survives a page refresh. */
function saveConversation(): void {
  try {
    localStorage.setItem(CONVERSATION_KEY, JSON.stringify(conversationState.history));
  } catch {
    /* storage full / unavailable — non-fatal */
  }
}

/** Restore the conversation transcript saved by {@link saveConversation}. */
function loadConversation(): ConversationViewState {
  const raw = localStorage.getItem(CONVERSATION_KEY);
  if (raw === null) return createConversationState(USER_ID);
  try {
    const turns = JSON.parse(raw) as ConversationTurn[];
    return { userId: USER_ID, history: Array.isArray(turns) ? turns : [], status: "idle" };
  } catch {
    return createConversationState(USER_ID);
  }
}

/** Avatar for a conversation turn: mirror's logo mark, or the user's initial. */
function convAvatar(role: ConversationTurn["role"]): string {
  return role === "user"
    ? '<div class="msg__avatar msg__avatar--user">你</div>'
    : `<div class="msg__avatar msg__avatar--mirror">${icon("mirror", 24)}</div>`;
}

/** One message row: avatar + bubble. `textContentSafe` is plain text (escaped here). */
function msgRow(role: ConversationTurn["role"], text: string, idAttr = ""): string {
  const who = role === "user" ? "你" : "Mirror";
  const bubbleCls = role === "user" ? "bubble--user" : "bubble--assistant";
  return [
    `<div class="msg ${role === "user" ? "msg--user" : "msg--assistant"}"${idAttr}>`,
    convAvatar(role),
    `<div class="bubble ${bubbleCls}"><span class="bubble__role">${who}</span>`,
    `<span class="bubble__text">${text}</span></div>`,
    "</div>",
  ].join("");
}

/** The "mirror is thinking" row: avatar + three breathing dots. */
function thinkingRow(): string {
  return [
    '<div class="msg msg--assistant">',
    convAvatar("assistant"),
    '<div class="bubble bubble--assistant"><span class="bubble__role">Mirror</span>',
    `<span class="thinking"><span class="spin">${icon("loader", 18)}</span>正在思考…</span></div>`,
    "</div>",
  ].join("");
}

/** Scroll the main scroll region to the bottom (newest message). */
function scrollConversationToBottom(): void {
  const region = document.querySelector(".scroll");
  if (region instanceof HTMLElement) region.scrollTop = region.scrollHeight;
}

/** Reveal `full` into `textEl` one character at a time (~50 chars/sec). */
function typeInto(textEl: HTMLElement, full: string): void {
  window.clearInterval(typingTimer);
  let i = 0;
  typingTimer = window.setInterval(() => {
    if (!textEl.isConnected) {
      window.clearInterval(typingTimer);
      return;
    }
    i = Math.min(full.length, i + 1);
    textEl.textContent = full.slice(0, i);
    scrollConversationToBottom();
    if (i >= full.length) window.clearInterval(typingTimer);
  }, 20);
}

/** 处理「倾诉」选中的文件:文本/PDF 抽成文字随下条消息发送;图片仅提示无法分析。 */
async function processConvFiles(files: FileList): Promise<void> {
  convAttachNote = null;
  for (const file of Array.from(files)) {
    const kind = classifyFile(file);
    if (kind === "text" || kind === "pdf") {
      try {
        const text = await extractText(file, 6000);
        if (text.length > 0) {
          pendingConvText = { name: file.name, text };
          convAttachNote = `已附加 ${file.name}，发送时会一并交给 Mirror 分析。`;
        } else {
          convAttachNote = `${file.name} 里没有可读取的文字。`;
        }
      } catch {
        convAttachNote = `无法读取 ${file.name}。`;
      }
    } else if (kind === "image") {
      try {
        pendingConvImage = await readImage(file);
        convAttachNote = "图片只能展示，Mirror 是纯文本模型，无法分析图片内容。";
      } catch (error) {
        convAttachNote = error instanceof Error ? error.message : "图片读取失败。";
      }
    } else {
      convAttachNote = `暂不支持的文件类型：${file.name}`;
    }
  }
}

/** 待发送附件的小提示条(文件名 / 图片缩略图 + 清除按钮)。 */
function convPendingHtml(): string {
  const chips: string[] = [];
  if (pendingConvText !== null) {
    chips.push(`<span class="chip">${icon("upload", 14)}${escapeHtml(pendingConvText.name)}</span>`);
  }
  if (pendingConvImage !== null) {
    chips.push(
      `<img class="thumb" src="${pendingConvImage.dataUrl}" alt="${escapeHtml(pendingConvImage.name)}" title="${escapeHtml(pendingConvImage.name)}" />`,
    );
  }
  if (chips.length === 0 && convAttachNote === null) return "";
  const clear = chips.length > 0
    ? '<button class="btn btn--ghost conv__attach-clear" type="button">清除附件</button>'
    : "";
  const note = convAttachNote !== null ? `<span class="hint">${escapeHtml(convAttachNote)}</span>` : "";
  return `<div class="attach-row">${chips.join("")}${note}${clear}</div>`;
}

function renderConversationRoute(root: HTMLElement, animateLast = false): void {
  window.clearInterval(typingTimer);
  const history = conversationState.history;
  const lastIdx = history.length - 1;
  const animIdx =
    animateLast && lastIdx >= 0 && history[lastIdx]!.role === "assistant" ? lastIdx : -1;

  const rows = history
    .map((turn, i) =>
      msgRow(turn.role, i === animIdx ? "" : escapeHtml(turn.text), i === animIdx ? ' id="typing-row"' : ""),
    )
    .join("");

  const pending =
    pendingUserMessage !== null ? msgRow("user", escapeHtml(pendingUserMessage)) + thinkingRow() : "";

  const hasContent = history.length > 0 || pendingUserMessage !== null;
  const body = hasContent
    ? `<div class="thread">${rows}${pending}</div>`
    : '<div class="card"><span class="m-eyebrow">倾诉</span><p class="hint">我在听，慢慢说。准备好了就开始吧。</p></div>';

  const failed =
    conversationState.status === "failed" && pendingUserMessage === null
      ? '<p class="error-text" role="alert">Mirror 暂时无法回复，你可以再试一次。</p>'
      : "";

  const disabled = pendingUserMessage !== null ? " disabled" : "";
  root.innerHTML = [
    body,
    failed,
    convPendingHtml(),
    '<input id="conv-file" type="file" multiple accept="image/*,.txt,.md,.csv,.json,.pdf" style="display:none" />',
    '<form class="composer" id="composer">',
    `<button class="btn btn--ghost btn--icon conv__attach" type="button" aria-label="添加附件"${disabled}>${icon("upload")}</button>`,
    `<input class="input" id="composer-input" type="text" autocomplete="off" placeholder="说说你的心里话…"${disabled} />`,
    `<button class="btn btn--primary btn--icon" type="submit" aria-label="发送"${disabled}>${icon("send")}</button>`,
    "</form>",
  ].join("");

  const form = el<HTMLFormElement>(root, "#composer");
  const input = el<HTMLInputElement>(root, "#composer-input");
  const convFile = el<HTMLInputElement>(root, "#conv-file");
  if (pendingUserMessage === null) input?.focus();
  scrollConversationToBottom();

  el<HTMLButtonElement>(root, ".conv__attach")?.addEventListener("click", () => convFile?.click());
  el<HTMLButtonElement>(root, ".conv__attach-clear")?.addEventListener("click", () => {
    pendingConvText = null;
    pendingConvImage = null;
    convAttachNote = null;
    renderConversationRoute(root);
  });
  convFile?.addEventListener("change", async () => {
    if (convFile.files === null || convFile.files.length === 0) return;
    await processConvFiles(convFile.files);
    renderConversationRoute(root);
  });

  if (animIdx >= 0) {
    const textEl = el<HTMLElement>(root, "#typing-row .bubble__text");
    if (textEl !== null) typeInto(textEl, history[animIdx]!.text);
  }

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const typed = input?.value ?? "";
    if (typed.trim().length === 0 && pendingConvText === null) return;

    // 把附件文字并入要发送的消息(图片无法分析,仅在界面提示过)。
    let message = typed;
    if (pendingConvText !== null) {
      const att = `【附件：${pendingConvText.name}】\n${pendingConvText.text}`;
      message = typed.trim().length > 0 ? `${typed}\n\n${att}` : att;
    }
    const displayMessage = message;

    // 发送后清空待发送附件。
    pendingConvText = null;
    pendingConvImage = null;
    convAttachNote = null;

    pendingUserMessage = displayMessage;
    conversationState = beginSending(conversationState);
    renderConversationRoute(root);

    const retrieved = retrieveForInput(message);
    conversationState = await sendMessage(conversationState, message, {
      respond: (request) => engine.respond(request),
      retrieved,
    });

    // 兜底清洗:去掉最后一条助手回复里的括号旁白/动作。
    const turns = conversationState.history;
    const last = turns.length - 1;
    if (last >= 0 && turns[last]!.role === "assistant") {
      const cleaned = stripStageDirections(turns[last]!.text);
      if (cleaned !== turns[last]!.text) {
        const newHistory = turns.slice();
        newHistory[last] = { ...turns[last]!, text: cleaned };
        conversationState = { ...conversationState, history: newHistory, latestReply: cleaned };
      }
    }

    pendingUserMessage = null;
    saveConversation();

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    renderConversationRoute(root, !reduceMotion);

    // 把这句话沉淀为可检索记忆(后台进行,不阻塞 UI;下一轮检索即可用到)。
    void memorizeMessage(message);
  });
}

// ---------------------------------------------------------------------------
// 回顾
// ---------------------------------------------------------------------------

const SUPPORT_KIND_LABEL: Record<SupportingRecord["kind"], string> = {
  entry: "记录",
  emotional_event: "情绪事件",
  relational_memory: "关系记忆",
  insight: "洞察",
};

function supportSummary(record: SupportingRecord): string {
  switch (record.kind) {
    case "entry":
      return record.record.text;
    case "emotional_event":
      return record.record.emotion.label;
    case "relational_memory":
      return record.record.display_name;
    case "insight":
      return record.record.description;
  }
}

/** 短日期 M/D（折线图 x 轴端点标签）。 */
function shortDate(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return "";
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * 把情绪轨迹画成 SVG 折线图：valence ∈ [-1,1] 映射到 Y 轴（上积极、中中性、下消极），
 * 按时间顺序等距排布在 X 轴上。点按情绪着色，悬停显示时间/情绪/数值。
 */
function trajectoryChartHtml(
  points: ReadonlyArray<{ recorded_at: number; emotion: { label: string; valence: number } }>,
): string {
  const n = points.length;
  const W = 720;
  const H = 220;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const x = (i: number): number => (n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
  const y = (v: number): number => padT + ((1 - v) / 2) * plotH;
  const yTop = y(1);
  const yMid = y(0);
  const yBot = y(-1);

  const grid = [
    `<line class="chart__grid" x1="${padL}" y1="${yTop}" x2="${W - padR}" y2="${yTop}"/>`,
    `<line class="chart__grid chart__grid--mid" x1="${padL}" y1="${yMid}" x2="${W - padR}" y2="${yMid}"/>`,
    `<line class="chart__grid" x1="${padL}" y1="${yBot}" x2="${W - padR}" y2="${yBot}"/>`,
    `<text class="chart__axis" x="${padL - 8}" y="${yTop + 4}" text-anchor="end">积极</text>`,
    `<text class="chart__axis" x="${padL - 8}" y="${yMid + 4}" text-anchor="end">中性</text>`,
    `<text class="chart__axis" x="${padL - 8}" y="${yBot + 4}" text-anchor="end">消极</text>`,
  ].join("");

  const coords = points.map((p, i) => ({ px: x(i), py: y(p.emotion.valence), p }));
  const line = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.px.toFixed(1)} ${c.py.toFixed(1)}`).join(" ");
  const last = coords[coords.length - 1]!;
  const first = coords[0]!;
  const area = `${line} L${last.px.toFixed(1)} ${yMid.toFixed(1)} L${first.px.toFixed(1)} ${yMid.toFixed(1)} Z`;

  const dots = coords
    .map((c) => {
      const color = moodColor(c.p.emotion.label);
      const title = `${isoTime(c.p.recorded_at)} · ${c.p.emotion.label} · ${c.p.emotion.valence.toFixed(2)}`;
      return (
        `<circle cx="${c.px.toFixed(1)}" cy="${c.py.toFixed(1)}" r="4" fill="${color}" ` +
        `stroke="var(--surface-card)" stroke-width="1.5"><title>${escapeHtml(title)}</title></circle>`
      );
    })
    .join("");

  const areaSvg = n > 1 ? `<path d="${area}" fill="url(#moodFill)" stroke="none"/>` : "";
  const lineSvg =
    n > 1
      ? `<path d="${line}" fill="none" stroke="var(--clay-500)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`
      : "";
  const xLabels =
    `<text class="chart__axis" x="${first.px.toFixed(1)}" y="${H - 8}" text-anchor="middle">${escapeHtml(shortDate(points[0]!.recorded_at))}</text>` +
    (n > 1
      ? `<text class="chart__axis" x="${last.px.toFixed(1)}" y="${H - 8}" text-anchor="middle">${escapeHtml(shortDate(points[n - 1]!.recorded_at))}</text>`
      : "");

  return [
    `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="情绪轨迹折线图">`,
    '<defs><linearGradient id="moodFill" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="var(--clay-300)" stop-opacity="0.28"/>',
    '<stop offset="100%" stop-color="var(--clay-300)" stop-opacity="0"/></linearGradient></defs>',
    grid,
    areaSvg,
    lineSvg,
    dots,
    xLabels,
    "</svg>",
  ].join("");
}

function renderReviewRoute(root: HTMLElement): void {
  const model = buildReviewModel(snapshot);

  const trajectory = model.emptyHistory
    ? '<p class="hint">还没有可显示的历史。先去「今天」写下一点什么吧。</p>'
    : [
        trajectoryChartHtml(model.trajectory.points),
        `<details class="traj-detail"><summary>逐条查看（${model.trajectory.points.length} 条）</summary>`,
        `<div style="display:flex;flex-direction:column;gap:8px;margin-top:12px">${[...model.trajectory.points]
          .reverse()
          .map(
            (ev) =>
              `<div class="entry"><div class="entry__time">${escapeHtml(
                isoTime(ev.recorded_at),
              )}</div><div class="entry__body"><div class="entry__head">${tag(
                ev.emotion.label,
              )}<span class="count">情绪值 ${ev.emotion.valence.toFixed(2)}</span></div></div></div>`,
          )
          .join("")}</div></details>`,
      ].join("");

  const insights =
    model.insights.length === 0
      ? '<p class="hint">还没有总结。点上面的按钮，让 Mirror 回看你最近的记录。</p>'
      : `<div style="display:flex;flex-direction:column;gap:8px">${model.insights
          .map(
            (ins) =>
              `<button class="entry review__insight" data-insight-id="${escapeHtml(
                ins.insight_id,
              )}" style="text-align:left;cursor:pointer;width:100%"><div class="entry__time">${escapeHtml(
                isoTime(ins.generated_at),
              )}</div><div class="entry__body"><p class="entry__text">${escapeHtml(
                ins.description,
              )}</p></div></button>`,
          )
          .join("")}</div>`;

  root.innerHTML = [
    '<section class="card"><span class="m-eyebrow">Mirror 的总结</span>',
    '<p class="hint">让 Mirror 回看你最近的记录，温和地把反复出现的情绪与主题反映给你。</p>',
    `<div class="row-end"><button class="btn btn--primary" data-action="summarize">${icon("sprout")}让 Mirror 看看这段时间</button></div>`,
    '<div id="summary-result"></div>',
    "</section>",
    '<section class="card"><span class="m-eyebrow">情绪轨迹</span>',
    trajectory,
    "</section>",
    '<section class="card"><span class="m-eyebrow">往期总结</span>',
    insights,
    '<div id="review-support"></div>',
    "</section>",
  ].join("");

  el<HTMLButtonElement>(root, '[data-action="summarize"]')?.addEventListener("click", async () => {
    const btn = el<HTMLButtonElement>(root, '[data-action="summarize"]');
    const out = el<HTMLElement>(root, "#summary-result");
    if (snapshot.entries.length === 0) {
      if (out !== null) out.innerHTML = '<p class="hint">还没有记录可供回看。先去「今天」写点什么吧。</p>';
      return;
    }
    if (btn !== null) {
      btn.disabled = true;
      btn.textContent = "Mirror 正在回看…";
    }
    const summary = await summarizeEntries(
      gateway,
      snapshot.entries.map((e) => ({ text: e.text, created_at: e.created_at })),
    );
    if (summary !== null) {
      const insight: Insight = {
        insight_id: makeId("insight"),
        user_id: USER_ID,
        description: summary,
        supporting_record_ids: snapshot.entries.map((e) => e.entry_id).slice(-20),
        pattern_key: "summary",
        generated_at: Date.now(),
        user_response: "none",
      };
      await store.putInsight(USER_ID, insight);
      snapshot = await store.loadAll(USER_ID);
      renderReviewRoute(root);
    } else {
      if (out !== null) out.innerHTML = '<p class="error-text">总结生成失败，稍后再试。</p>';
      if (btn !== null) {
        btn.disabled = false;
        btn.textContent = "让 Mirror 看看这段时间";
      }
    }
  });

  const supportHost = el<HTMLElement>(root, "#review-support");
  root.querySelectorAll<HTMLButtonElement>(".review__insight").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.getAttribute("data-insight-id");
      if (id === null || supportHost === null) return;
      const records = selectInsight(snapshot, id);
      supportHost.innerHTML =
        records.length === 0
          ? '<p class="hint">没有可显示的佐证记录。</p>'
          : `<h4 class="section-title" style="font-size:var(--text-lg);margin-top:10px">佐证记录</h4><ul class="cites" style="font-family:var(--font-sans)">${records
              .map(
                (r) =>
                  `<li><strong>${escapeHtml(SUPPORT_KIND_LABEL[r.kind])}</strong>：${escapeHtml(
                    supportSummary(r),
                  )}</li>`,
              )
              .join("")}</ul>`;
    });
  });
}

// ---------------------------------------------------------------------------
// 反思
// ---------------------------------------------------------------------------

function runReflection(text: string): ReflectResult {
  const candidateSupportingIds = [
    ...snapshot.entries.map((e) => e.entry_id),
    ...snapshot.emotionalEvents.map((e) => e.event_id),
  ];
  return reflect(
    {
      input: text,
      persona: personaFor(snapshot),
      candidateSupportingIds,
      snapshot,
      cost: createState(),
      now: Date.now(),
    },
    {
      settings: { minimum_grounding_threshold: snapshot.settings.minimum_grounding_threshold },
      newId: () => makeId("refl"),
      phrasing: zhPhrasing,
    },
  );
}

function reflectionResultHtml(result: ReflectResult): string {
  switch (result.kind) {
    case "reflection": {
      const r = result.reflection;
      const cites = r.supporting_record_ids.map((id) => `<li>${escapeHtml(id)}</li>`).join("");
      return `<div class="card reflection"><h3>反映你自己的倾向</h3><p class="hint">${escapeHtml(
        r.leaning,
      )}</p><p class="hint">${escapeHtml(r.observation_text)}</p><h4>来自你自己的记录（${
        r.supporting_record_ids.length
      }）</h4><ul class="cites">${cites}</ul></div>`;
    }
    case "suggestion": {
      const s = result.suggestion;
      const cites = s.supporting_record_ids.map((id) => `<li>${escapeHtml(id)}</li>`).join("");
      return `<div class="card reflection"><h3>反映你自己的倾向</h3><p class="hint">${escapeHtml(
        s.inclination_text,
      )}</p><h4>一种可能</h4><p class="hint">这只是一种可能的结果，并非保证，也不是要你照做。</p><p class="hint">${escapeHtml(
        s.outcome_projection.description,
      )}</p><h4>来自你自己的记录（${s.supporting_record_ids.length}）</h4><ul class="cites">${cites}</ul></div>`;
    }
    case "crisis":
      return crisisHtml(ZH_CRISIS_RESOURCES);
    case "insufficient_history":
      return `<p class="hint">你的记录还不够多，无法反映倾向 —— 目前 ${result.groundingCount} 条，需要 ${result.threshold} 条。随着你记录更多，mirror 会慢慢能反映你的模式。</p>`;
    case "blocked":
      return '<p class="hint">反思额度暂时用完了，稍后再试。</p>';
    case "dismissed_form":
      return '<p class="hint">这和你之前已经放下的内容很接近，就不重复了。</p>';
    case "none":
    default:
      return '<p class="hint">说说你在权衡什么，或者问问你会倾向怎么做，mirror 会把你自己的模式反映给你。</p>';
  }
}

function pastReflectionsHtml(): string {
  const items: Array<{ at: number; text: string }> = [
    ...snapshot.reflections.map((r) => ({ at: r.generated_at, text: r.observation_text || r.leaning })),
    ...snapshot.reflectiveSuggestions.map((s) => ({ at: s.generated_at, text: s.inclination_text })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
  if (items.length === 0) return "";
  const rows = items
    .map(
      (it) =>
        `<div class="entry"><div class="entry__time">${escapeHtml(isoTime(it.at))}</div><div class="entry__body"><p class="entry__text">${escapeHtml(
          it.text,
        )}</p></div></div>`,
    )
    .join("");
  return `<section class="card"><span class="m-eyebrow">往期反思</span><div style="display:flex;flex-direction:column;gap:8px">${rows}</div></section>`;
}

// ---------------------------------------------------------------------------
// 画像 —— Mirror 眼中的你
// ---------------------------------------------------------------------------

/** 读取已保存的 LLM 性格速写（含生成时间）。 */
function loadPersonaSketch(): { text: string; at: number } | null {
  const raw = localStorage.getItem(PERSONA_SKETCH_KEY);
  if (raw === null) return null;
  try {
    const obj = JSON.parse(raw) as { text: string; at: number };
    return typeof obj.text === "string" ? obj : null;
  } catch {
    return null;
  }
}

/** 一个占比条（积极/中性/消极）。 */
function ratioBar(stats: PersonaStats): string {
  const seg = (cls: string, ratio: number, label: string): string => {
    const pct = Math.round(ratio * 100);
    if (pct <= 0) return "";
    return `<span class="ratio__seg ratio__seg--${cls}" style="flex:${pct}" title="${label} ${pct}%"></span>`;
  };
  return [
    '<div class="ratio">',
    seg("pos", stats.positiveRatio, "积极"),
    seg("neu", stats.neutralRatio, "中性"),
    seg("neg", stats.negativeRatio, "消极"),
    "</div>",
    '<div class="ratio__legend">',
    `<span><i class="dot dot--pos"></i>积极 ${Math.round(stats.positiveRatio * 100)}%</span>`,
    `<span><i class="dot dot--neu"></i>中性 ${Math.round(stats.neutralRatio * 100)}%</span>`,
    `<span><i class="dot dot--neg"></i>消极 ${Math.round(stats.negativeRatio * 100)}%</span>`,
    "</div>",
  ].join("");
}

function chipList(items: Array<{ label: string; count: number }>): string {
  if (items.length === 0) return '<p class="hint">还不够多，多记录一些就会浮现。</p>';
  return `<div class="attach-row">${items
    .map((it) => `<span class="chip">${escapeHtml(it.label)}<span class="count">×${it.count}</span></span>`)
    .join("")}</div>`;
}

function personaSketchHtml(): string {
  const sketch = loadPersonaSketch();
  const body =
    sketch === null
      ? '<p class="hint">还没有生成。点下面的按钮，让 Mirror 基于你的记录给一段客观的解读。</p>'
      : `<p class="entry__text" style="white-space:pre-wrap">${escapeHtml(sketch.text)}</p><p class="m-eyebrow" style="margin-top:8px">更新于 ${escapeHtml(isoTime(sketch.at))}</p>`;
  return [
    '<section class="card"><span class="m-eyebrow">Mirror 眼中的你</span>',
    '<p class="hint">这是 Mirror 基于你的记录做的客观解读：指出反复出现的情绪、主题、可能的模式与不同角度，但不评判、不替你下结论、不给建议。</p>',
    `<div id="persona-sketch">${body}</div>`,
    `<div class="row-end"><button class="btn btn--primary" data-action="sketch">${icon("sprout")}让 Mirror 解读你</button></div>`,
    "</section>",
  ].join("");
}

function renderPersonaRoute(root: HTMLElement): void {
  const stats = computePersonaStats(snapshot);
  const span =
    stats.firstAt === null
      ? "还没有记录"
      : `${shortDate(stats.firstAt)} 起 · 跨度 ${Math.max(1, Math.round(((stats.lastAt ?? stats.firstAt) - stats.firstAt) / 86400000) + 1)} 天`;

  if (stats.recordEntries === 0 && stats.convEntries === 0) {
    root.innerHTML =
      '<section class="card"><span class="m-eyebrow">画像</span><p class="hint">还没有足够的记录来描绘你。先去「今天」写点什么，或在「倾诉」聊聊，画像会随着你的记录慢慢浮现。</p></section>';
    return;
  }

  root.innerHTML = [
    personaSketchHtml(),
    '<section class="card"><span class="m-eyebrow">情绪倾向</span>',
    `<div class="persona-stat"><span class="count">情绪事件 ${stats.emotionCount} · 平均情绪值 ${stats.avgValence.toFixed(2)}</span></div>`,
    ratioBar(stats),
    "</section>",
    '<section class="card"><span class="m-eyebrow">常出现的情绪</span>',
    chipList(stats.topEmotions),
    "</section>",
    '<section class="card"><span class="m-eyebrow">常出现的主题</span>',
    chipList(stats.topThemes),
    "</section>",
    '<section class="card"><span class="m-eyebrow">你提到的人</span>',
    stats.people.length === 0
      ? '<p class="hint">还没有从记录里识别到明确的人物或称谓。</p>'
      : `<div class="attach-row">${stats.people.map((p) => `<span class="chip">${icon("user", 14)}${escapeHtml(p)}</span>`).join("")}</div>`,
    "</section>",
    '<section class="card"><span class="m-eyebrow">活跃度</span>',
    `<div class="persona-stat"><span class="count">记录 ${stats.recordEntries} 条 · 倾诉沉淀 ${stats.convEntries} 条</span></div>`,
    `<p class="hint">${escapeHtml(span)}${stats.lastAt !== null ? ` · 最近一次 ${isoTime(stats.lastAt)}` : ""}</p>`,
    "</section>",
  ].join("");

  el<HTMLButtonElement>(root, '[data-action="sketch"]')?.addEventListener("click", async () => {
    const btn = el<HTMLButtonElement>(root, '[data-action="sketch"]');
    const out = el<HTMLElement>(root, "#persona-sketch");
    if (snapshot.entries.length === 0) return;
    if (btn !== null) {
      btn.disabled = true;
      btn.textContent = "Mirror 正在解读…";
    }
    const sketch = await sketchPersona(
      gateway,
      snapshot.entries.map((e) => ({ text: e.text, created_at: e.created_at })),
      personaStatsSummary(stats),
    );
    if (sketch !== null) {
      try {
        localStorage.setItem(PERSONA_SKETCH_KEY, JSON.stringify({ text: sketch, at: Date.now() }));
      } catch {
        /* 容量超限：仅本次展示 */
      }
      if (out !== null) {
        out.innerHTML = `<p class="entry__text" style="white-space:pre-wrap">${escapeHtml(sketch)}</p><p class="m-eyebrow" style="margin-top:8px">更新于 ${escapeHtml(isoTime(Date.now()))}</p>`;
      }
    } else if (out !== null) {
      out.innerHTML = '<p class="error-text">这次没能生成，稍后再试。</p>';
    }
    if (btn !== null) {
      btn.disabled = false;
      btn.textContent = "让 Mirror 解读你";
    }
  });
}

function renderReflectionRoute(root: HTMLElement): void {
  root.innerHTML = [
    '<section class="card">',
    '<span class="m-eyebrow">与自己对话</span>',
    '<p class="hint">描述一个你在纠结的选择，或问问你会倾向怎么做。Mirror 只反映你自己的倾向 —— 从不替你决定。</p>',
    '<form class="composer" id="reflect-form">',
    '<input class="input" id="reflect-input" type="text" autocomplete="off" placeholder="例如：我在纠结今晚是出门还是待在家…" />',
    `<button class="btn btn--primary" type="submit">${icon("sprout")}开始反思</button>`,
    "</form>",
    "</section>",
    '<div id="reflection-result"></div>',
    `<div id="reflection-past">${pastReflectionsHtml()}</div>`,
  ].join("");

  const form = el<HTMLFormElement>(root, "#reflect-form");
  const input = el<HTMLInputElement>(root, "#reflect-input");
  const result = el<HTMLElement>(root, "#reflection-result");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input?.value ?? "";
    if (text.trim().length === 0 || result === null) return;
    const produced = runReflection(text);
    result.innerHTML = reflectionResultHtml(produced);
    if (produced.kind === "reflection") {
      await store.putReflection(USER_ID, produced.reflection);
      snapshot = await store.loadAll(USER_ID);
    } else if (produced.kind === "suggestion") {
      await store.putReflectiveSuggestion(USER_ID, produced.suggestion);
      snapshot = await store.loadAll(USER_ID);
    }
    const past = el<HTMLElement>(root, "#reflection-past");
    if (past !== null) past.innerHTML = pastReflectionsHtml();
  });
}

// ---------------------------------------------------------------------------
// 任务 —— 有界自主执行（Task_Agent）
// ---------------------------------------------------------------------------

const PLAN_STATUS_LABEL: Record<string, string> = {
  planning: "规划中",
  executing: "执行中",
  pending_approval: "等待你批准",
  halted: "已暂停",
  completed: "已完成",
  cancelled: "已取消",
  failed: "执行失败",
};
const STEP_STATE_LABEL: Record<string, string> = {
  planned: "待执行",
  executing: "执行中",
  awaiting_approval: "待批准",
  drafted: "已起草",
  executed: "已执行",
  rejected: "已拒绝",
  failed: "失败",
  skipped: "已跳过",
};
const TIER_LABEL: Record<string, string> = { AUTO: "自动", APPROVAL_REQUIRED: "需批准" };

/**
 * 离线、确定性的「计划器」(PlanGateway 的本地替身)：把目标拆成几步，含可逆/内部的
 * AUTO 步骤与对外发送的 APPROVAL_REQUIRED 步骤，用来演示有界自主的控制流
 * (分类 → 自动执行 → 暂停待批 → 审计 → 撤销)。动作均为模拟，不产生真实副作用；
 * 接入支持结构化输出的真实 LLM 即可替换本替身。
 */
const taskPlanner: PlanGateway = {
  async decompose(goal) {
    const g = goal.statement.trim();
    const short = (g.length > 20 ? `${g.slice(0, 20)}…` : g) || "这个目标";
    return [
      {
        step_id: makeId("step"),
        description: `梳理与「${short}」相关的过往记录`,
        action: { type: "collect_context", outbound: false, external_facing: false, reversible: true, cost_incurring: false, emotional_decision: false },
      },
      {
        step_id: makeId("step"),
        description: `为「${short}」起草一份行动要点`,
        action: { type: "draft_notes", outbound: false, external_facing: false, reversible: true, cost_incurring: false, emotional_decision: false },
      },
      {
        step_id: makeId("step"),
        description: `把关于「${short}」的内容对外发送出去`,
        action: { type: "send_message", outbound: true, external_facing: true, reversible: false, cost_incurring: false, emotional_decision: false, payload: `（草稿）这是一条关于「${short}」的消息，需你确认后才会真正发送。` },
      },
    ];
  },
};

const taskAgent = createTaskAgent({
  gateway: taskPlanner,
  store,
  newPlanId: () => makeId("plan"),
  now: () => Date.now(),
});

/** 模拟执行器：AUTO 步骤总是成功，返回一段说明文本。无真实副作用。 */
function taskExecDeps(): ExecutePlanDeps {
  return {
    execute: async (step) => ({ ok: true, report: `已（模拟）完成：${step.description}` }),
    isCrisis: false,
    cost: taskCost,
    newAuditId: () => makeId("audit"),
    now: () => Date.now(),
  };
}

/** 持久化当前计划与新增审计，并刷新快照。 */
async function persistTask(plan: TaskPlan, newAudits: readonly AuditRecord[] = []): Promise<void> {
  taskPlan = plan;
  await store.putTaskPlan(USER_ID, plan);
  for (const a of newAudits) {
    await store.putAuditRecord(USER_ID, a);
    const idx = taskAudits.findIndex((x) => x.audit_id === a.audit_id);
    if (idx >= 0) taskAudits[idx] = a;
    else taskAudits.push(a);
  }
  snapshot = await store.loadAll(USER_ID);
}

/** 接收一个目标：危机优先筛查 → 分解 → 立即执行 AUTO 前缀（会停在首个待批步骤）。 */
async function startGoal(text: string): Promise<void> {
  taskNote = null;
  if (classifyCrisis(text).crisis) {
    taskNote = "crisis";
    return;
  }
  const goal: Goal = { goal_id: makeId("goal"), user_id: USER_ID, statement: text, source: "user", created_at: Date.now() };
  const decomposed = await taskAgent.decomposeGoal(USER_ID, goal);
  if (!isDecomposed(decomposed)) {
    taskNote = "没能把这个目标拆解成可执行的步骤，换个说法再试试。";
    return;
  }
  taskCost = createState();
  taskAudits = [];
  const run = await executePlan(decomposed, taskExecDeps());
  taskCost = run.cost;
  await persistTask(run.plan, run.audits);
}

async function approveTaskStep(stepId: string): Promise<void> {
  if (taskPlan === null) return;
  const res = await approveStep(taskPlan, stepId, { ...taskExecDeps(), cost: taskCost });
  taskCost = res.cost;
  await persistTask(res.plan, res.audits);
}

async function rejectTaskStep(stepId: string): Promise<void> {
  if (taskPlan === null) return;
  await persistTask(rejectStep(taskPlan, stepId));
}

async function cancelTask(): Promise<void> {
  if (taskPlan === null) return;
  await persistTask(cancelPlan(taskPlan));
}

async function undoTaskAudit(auditId: string): Promise<void> {
  if (taskPlan === null) return;
  const audit = taskAudits.find((a) => a.audit_id === auditId);
  if (audit === undefined) return;
  const res = await undoAction(taskPlan, audit);
  if (res.ok) await persistTask(res.plan, [res.audit]);
  else taskNote = res.reason === "already_undone" ? "这一步已经撤销过了。" : "这一步无法撤销。";
}

function taskStepRow(
  step: { step_id: string; description: string; tier: string; state: string; actionType: string },
  extra = "",
): string {
  return [
    '<div class="entry">',
    `<div class="entry__time">${TIER_LABEL[step.tier] ?? step.tier} · ${STEP_STATE_LABEL[step.state] ?? step.state}</div>`,
    '<div class="entry__body">',
    `<p class="entry__text">${escapeHtml(step.description)}</p>`,
    `<div class="m-eyebrow">动作：${escapeHtml(step.actionType)}</div>`,
    extra,
    "</div></div>",
  ].join("");
}

function taskPlanHtml(): string {
  if (taskPlan === null) return "";
  const model = buildTaskModel(taskPlan, taskAudits);
  const sections: string[] = [];

  sections.push(
    `<section class="card"><div class="section-head"><h2 class="section-title">当前计划</h2><span class="tag">${PLAN_STATUS_LABEL[model.status] ?? model.status}</span></div>` +
      (model.cancellable ? `<div class="row-end"><button class="btn btn--ghost" data-task-cancel>取消整个计划</button></div>` : "") +
      "</section>",
  );

  if (model.pending.length > 0) {
    const rows = model.pending
      .map((s) =>
        taskStepRow(
          s,
          `<div class="row-end"><button class="btn btn--ghost" data-task-reject="${escapeHtml(s.step_id)}">拒绝</button><button class="btn btn--primary" data-task-approve="${escapeHtml(s.step_id)}">批准并执行</button></div>`,
        ),
      )
      .join("");
    sections.push(`<section class="card"><span class="m-eyebrow">等待你批准（对外 / 不可逆动作）</span>${rows}</section>`);
  }

  if (model.planned.length > 0) {
    const rows = model.planned.map((s) => taskStepRow(s)).join("");
    sections.push(`<section class="card"><span class="m-eyebrow">待执行</span>${rows}</section>`);
  }

  if (model.executed.length > 0) {
    const rows = model.executed
      .map((s) => {
        const undo =
          s.undoable && s.audit !== undefined
            ? `<div class="row-end"><button class="btn btn--ghost" data-task-undo="${escapeHtml(s.audit.audit_id)}">撤销</button></div>`
            : "";
        return taskStepRow(s, undo);
      })
      .join("");
    sections.push(`<section class="card"><span class="m-eyebrow">已执行（含审计）</span>${rows}</section>`);
  }

  return sections.join("");
}

function renderTaskRoute(root: HTMLElement): void {
  const noteHtml =
    taskNote === "crisis"
      ? crisisHtml(ZH_CRISIS_RESOURCES)
      : taskNote !== null
        ? `<p class="hint">${escapeHtml(taskNote)}</p>`
        : "";
  const busyAttr = taskBusy ? " disabled" : "";
  root.innerHTML = [
    '<section class="card">',
    '<span class="m-eyebrow">有界自主执行</span>',
    '<p class="hint">说一个目标，Mirror 会把它拆成有序步骤：可逆的内部动作自动执行；对外或不可逆的动作先起草、等你批准。每一步都会写入审计，已执行的自动步骤可撤销。所有动作均为模拟，不会真的对外发送。</p>',
    '<form class="composer" id="task-form">',
    `<input class="input" id="task-input" type="text" autocomplete="off" placeholder="例如：帮我准备一封给老朋友的问候…"${busyAttr} />`,
    `<button class="btn btn--primary" type="submit"${busyAttr}>${icon("target")}制定计划</button>`,
    "</form>",
    "</section>",
    noteHtml,
    taskPlanHtml(),
  ].join("");

  const form = el<HTMLFormElement>(root, "#task-form");
  const input = el<HTMLInputElement>(root, "#task-input");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input?.value ?? "";
    if (text.trim().length === 0 || taskBusy) return;
    taskBusy = true;
    renderTaskRoute(root);
    await startGoal(text.trim());
    taskBusy = false;
    renderTaskRoute(root);
  });

  root.querySelectorAll<HTMLButtonElement>("[data-task-approve]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (taskBusy) return;
      taskBusy = true;
      renderTaskRoute(root);
      await approveTaskStep(b.getAttribute("data-task-approve") ?? "");
      taskBusy = false;
      renderTaskRoute(root);
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-task-reject]").forEach((b) =>
    b.addEventListener("click", async () => {
      await rejectTaskStep(b.getAttribute("data-task-reject") ?? "");
      renderTaskRoute(root);
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-task-undo]").forEach((b) =>
    b.addEventListener("click", async () => {
      await undoTaskAudit(b.getAttribute("data-task-undo") ?? "");
      renderTaskRoute(root);
    }),
  );
  el<HTMLButtonElement>(root, "[data-task-cancel]")?.addEventListener("click", async () => {
    await cancelTask();
    renderTaskRoute(root);
  });
}

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------

function numberField(field: string, label: string, help: string, value: number, min: number, max: number | undefined): string {
  const maxAttr = max === undefined ? "" : ` max="${max}"`;
  return [
    `<div class="set-field"><label class="field-label" style="font:var(--type-label);color:var(--text-muted)">${escapeHtml(label)}</label>`,
    `<input class="input" type="number" step="1" min="${min}"${maxAttr} value="${value}" data-input="${field}" />`,
    `<span class="hint" style="font:var(--type-caption)">${escapeHtml(help)}</span></div>`,
  ].join("");
}

function renderSettingsRoute(root: HTMLElement): void {
  const s = settingsController.getSettings();
  const checked = s.proactive_care_enabled ? " checked" : "";
  root.innerHTML = [
    '<section class="card"><span class="m-eyebrow">主动关怀</span>',
    `<label class="toggle-row"><input type="checkbox" data-input="proactive_care_enabled"${checked} /> 允许 Mirror 在你沉默或出现某种模式时主动问候</label>`,
    numberField("inactivity_threshold_hours", "不活跃提醒阈值（小时）", "你沉默多久之后，mirror 才可以主动问候。", s.inactivity_threshold_hours, SETTINGS_BOUNDS.inactivity_threshold_hours.min, SETTINGS_BOUNDS.inactivity_threshold_hours.max),
    numberField("care_frequency_limit", "24 小时内关怀次数上限", "任意滚动 24 小时窗口内 mirror 最多主动问候几次。", s.care_frequency_limit, SETTINGS_BOUNDS.care_frequency_limit.min, SETTINGS_BOUNDS.care_frequency_limit.max),
    "</section>",
    '<section class="card"><span class="m-eyebrow">反思</span>',
    numberField("minimum_grounding_threshold", "最少佐证记录数", "向你反映倾向前至少需要多少条相关记录。", s.minimum_grounding_threshold, SETTINGS_BOUNDS.minimum_grounding_threshold.min, SETTINGS_BOUNDS.minimum_grounding_threshold.max),
    numberField("retrieval_limit", "检索上限", "反思时 Mirror 最多参考多少条过往记忆。", s.retrieval_limit, SETTINGS_BOUNDS.retrieval_limit.min, SETTINGS_BOUNDS.retrieval_limit.max),
    "</section>",
    '<section class="card"><span class="m-eyebrow">你的数据与隐私</span>',
    '<div class="set-field"><button class="btn btn--ghost" type="button" data-action="export-all" style="align-self:flex-start">导出我的全部数据</button></div>',
    '<div class="set-field"><label class="field-label" style="font:var(--type-label);color:var(--text-muted)">删除单条记录</label><input class="input" type="text" data-input="delete-entry-id" placeholder="记录 ID" /><button class="btn btn--ghost" type="button" data-action="delete-entry" style="align-self:flex-start">删除这条记录</button></div>',
    '<div class="set-field"><button class="btn btn--danger" type="button" data-action="delete-all" style="align-self:flex-start">删除我的全部数据</button><span class="hint" style="font:var(--type-caption)">这会永久抹除 Mirror 记住的关于你的一切，无法撤销。</span></div>',
    "</section>",
  ].join("");

  el<HTMLInputElement>(root, '[data-input="proactive_care_enabled"]')?.addEventListener("change", (e) => {
    settingsController.updateSettings({ proactive_care_enabled: (e.target as HTMLInputElement).checked });
    renderSettingsRoute(root);
  });

  for (const field of [
    "inactivity_threshold_hours",
    "care_frequency_limit",
    "minimum_grounding_threshold",
    "retrieval_limit",
  ] as const) {
    el<HTMLInputElement>(root, `[data-input="${field}"]`)?.addEventListener("change", (e) => {
      settingsController.updateSettings({ [field]: Number((e.target as HTMLInputElement).value) });
      renderSettingsRoute(root);
    });
  }

  el<HTMLButtonElement>(root, '[data-action="export-all"]')?.addEventListener("click", async () => {
    const result = await settingsController.exportData();
    if (result.status === "ok" && result.data !== undefined) downloadText("mirror-export.json", result.data);
  });

  el<HTMLButtonElement>(root, '[data-action="delete-entry"]')?.addEventListener("click", async () => {
    const idInput = el<HTMLInputElement>(root, '[data-input="delete-entry-id"]');
    const entryId = idInput?.value.trim() ?? "";
    if (entryId.length === 0) return;
    await settingsController.deleteEntry(entryId);
    renderSettingsRoute(root);
  });

  el<HTMLButtonElement>(root, '[data-action="delete-all"]')?.addEventListener("click", async () => {
    if (!window.confirm("这会永久抹除 Mirror 记住的关于你的一切，无法撤销。确定继续吗？")) return;
    await settingsController.deleteAllData();
    recordState = initialRecordState();
    conversationState = createConversationState(USER_ID);
    localStorage.removeItem(CONVERSATION_KEY);
    localStorage.removeItem(PERSONA_SKETCH_KEY);
    // 清除所有图片附件(mirror:att:*)。
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(ATTACHMENT_PREFIX)) localStorage.removeItem(key);
    }
    pendingImages = [];
    pendingConvText = null;
    pendingConvImage = null;
    taskPlan = null;
    taskAudits = [];
    taskCost = createState();
    taskNote = null;
    renderSettingsRoute(root);
  });
}

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

function loadDisclosureState(): DisclosureState | undefined {
  const raw = localStorage.getItem(DISCLOSURE_KEY);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as DisclosureState;
  } catch {
    return undefined;
  }
}

async function boot(): Promise<void> {
  document.documentElement.lang = "zh-CN";
  disclosureState = loadDisclosureState();
  snapshot = await store.loadAll(USER_ID);
  conversationState = loadConversation();
  settingsController = createSettingsController(snapshot.settings, settingsControls);
  const latestPlan = snapshot.taskPlans[snapshot.taskPlans.length - 1] ?? null;
  taskPlan = latestPlan;
  taskAudits = latestPlan === null ? [] : snapshot.auditRecords.filter((a) => a.plan_id === latestPlan.plan_id);

  if (!window.location.hash) window.location.hash = "#/today";
  window.addEventListener("hashchange", render);
  render();
}

void boot().catch((error: unknown) => {
  const app = document.getElementById("app");
  if (app !== null) {
    app.innerHTML = `<pre style="padding:1rem;color:#BC4536;">Mirror 启动失败：\n${escapeHtml(String(error))}</pre>`;
  }
  console.error(error);
});
