/**
 * Conversation_Engine — multi-turn, empathetic, memory-grounded, NON-directive
 * dialogue over the User's own retrieved memory (R3).
 *
 * This is the conversational reasoning seam of the Agent Core. For each User
 * message it:
 *
 *  - Builds a prompt that frames an **empathetic** reply acknowledging the
 *    message's emotional content (R3.1) and that is presented as companionship
 *    and reflection rather than as a directive — never instructing the User on
 *    relationship decisions such as whether to end or continue a relationship
 *    (R3.4). This framing lives in the injectable system prompt.
 *  - Incorporates the **Retrieval_Set** (the relevant prior-memory records the
 *    Memory_Retriever selected, R17) into that prompt so the current message is
 *    interpreted in context (R3.2).
 *  - Maintains the **multi-turn history** of the current conversation: prior
 *    turns are fed into the prompt, and the returned response carries the
 *    history extended with this turn's User message and the engine's reply, so
 *    callers thread it back in for the next turn (R3.3).
 *  - Generates the reply through the injected {@link LlmGateway}, so every token
 *    has already passed the Non-Diagnostic Guard before it reaches this engine
 *    (R10.3).
 *  - Applies the {@link ground GroundingGuard} to **every** Past_Fact_Claim the
 *    reply asserts: an ungrounded claim (one whose supporting record is in
 *    neither the current Retrieval_Set nor the cited supporting ids) is stripped
 *    from the reply so it is never asserted, extending the Insight_Generator's
 *    non-fabrication guarantee to free-form conversation (R18.1, R18.2, R18.4).
 *    When the reply tried to assert past facts but none could be grounded — an
 *    absent-content query — the engine states it has no record of that rather
 *    than fabricating a claim (R18.3).
 *  - Still produces an empathetic reply when the Retrieval_Set is **empty**: with
 *    no relevant memory, generation proceeds from the current conversation
 *    context alone (R3.5).
 *
 * Following the design's "deterministic shell around a non-deterministic core",
 * the two non-deterministic, model-backed concerns are injected and mockable:
 * the {@link LlmGateway} (prose generation) and the {@link PastFactClaimDetector}
 * (deciding which spans of the generated text are Past_Fact_Claims). The
 * admit/suppress decision, prompt assembly, history threading, and claim removal
 * are pure and deterministic, so with mocked dependencies {@link ConversationEngine.respond}
 * is a deterministic function of its inputs and can be exercised without any
 * network or model.
 */

import type { LlmGateway, LlmGenerationRequest } from "@/llm/llm-gateway";
import { ground } from "@/grounding/grounding-guard";
import type { MemoryRecord } from "@/retrieval/memory-retriever";
import type { PastFactClaim, SupportingRecordId } from "@/types/index";

/** Who authored a turn in the conversation: the User or the engine's reply. */
export type ConversationRole = "user" | "assistant";

/** A single turn of the current conversation, threaded across turns (R3.3). */
export interface ConversationTurn {
  /** Author of this turn. */
  role: ConversationRole;
  /** The turn's text content. */
  text: string;
}

/**
 * A request to generate one conversational reply (R3.1–R3.5).
 *
 * `history` is the conversation so far (empty/omitted on the first turn);
 * `retrieved` is the current Retrieval_Set from the Memory_Retriever and MAY be
 * empty (R3.5). `citedSupportingIds` lets a caller treat additional record ids
 * as grounded support beyond the Retrieval_Set (R18.4); it defaults to none.
 */
export interface ConversationRequest {
  /** Account the conversation belongs to. */
  userId: string;
  /** The User's latest message. */
  message: string;
  /** Prior turns of this conversation, maintained across turns (R3.3). */
  history?: readonly ConversationTurn[];
  /** The current Retrieval_Set (relevant prior-memory records); may be empty (R3.2, R3.5). */
  retrieved?: readonly MemoryRecord[];
  /** Record ids explicitly cited as supporting, grounded in addition to the Retrieval_Set (R18.4). */
  citedSupportingIds?: readonly SupportingRecordId[];
}

/**
 * The result of one conversational turn.
 *
 * `text` is the reply to present — guarded (R10.3) and with every ungrounded
 * Past_Fact_Claim removed (R18.2). `history` is the conversation extended with
 * this turn's User message and the reply, ready to thread into the next request
 * (R3.3). The grounding breakdown is exposed for inspection/logging.
 */
export interface ConversationResponse {
  /** The reply to present to the User: empathetic, non-directive, grounded. */
  text: string;
  /** True iff at least one retrieved memory record was incorporated into the prompt (R3.2). */
  usedMemory: boolean;
  /** Conversation history extended with this turn's User message and the reply (R3.3). */
  history: ConversationTurn[];
  /** Past_Fact_Claims that were grounded and kept in the reply (R18.1, R18.4). */
  admittedClaims: PastFactClaim[];
  /** Ungrounded Past_Fact_Claims removed from the reply so none is asserted (R18.2). */
  suppressedClaims: PastFactClaim[];
  /** True when the reply attempted past-fact claims but none could be grounded (R18.3). */
  noRecordResponse: boolean;
  /**
   * True when the underlying LLM generation failed (provider error or a
   * malformed response). The engine does NOT throw in that case — it returns a
   * safe fallback reply so the caller can record this turn and continue with the
   * next subtask rather than aborting the whole run.
   */
  generationFailed: boolean;
}

/**
 * Detects which spans of a generated reply are Past_Fact_Claims (R18). This is
 * the inherently fuzzy, model-backed half of grounding and is therefore injected
 * and mockable; tests supply a deterministic stand-in. Each returned claim's
 * `text` is the exact substring of `responseText` to remove if the claim is
 * suppressed, and `supporting_record_id` is the record offered as its support
 * (absent => ungrounded => suppressed).
 */
export type PastFactClaimDetector = (
  responseText: string,
  retrieved: readonly MemoryRecord[],
) => readonly PastFactClaim[];

/** Dependencies for building a {@link ConversationEngine}. */
export interface ConversationEngineDeps {
  /** Mockable generation seam; all prose is generated and guarded here (R10.3). */
  gateway: Pick<LlmGateway, "generate">;
  /**
   * Mockable Past_Fact_Claim detector. Defaults to a detector that finds no
   * claims, so by default nothing is suppressed; production/tests inject a real
   * or stubbed detector to exercise grounding (R18).
   */
  detectClaims?: PastFactClaimDetector;
  /**
   * System framing that makes the reply empathetic, reflective, and
   * non-directive (R3.1, R3.4). Defaults to {@link DEFAULT_SYSTEM_PROMPT}.
   */
  systemPrompt?: string;
  /**
   * Statement used when the reply attempted past-fact claims but none could be
   * grounded (R18.3). Defaults to {@link DEFAULT_NO_RECORD_STATEMENT}.
   */
  noRecordStatement?: string;
  /**
   * Reply used when the LLM generation itself fails (provider error or malformed
   * response). Lets the engine degrade gracefully instead of throwing. Defaults
   * to {@link DEFAULT_GENERATION_FAILED_STATEMENT}.
   */
  generationFailedStatement?: string;
}

/**
 * Default system framing: empathetic acknowledgement (R3.1), companionship and
 * reflection rather than directives — explicitly refusing relationship-decision
 * instructions (R3.4) — and a strict instruction to reference only memory that
 * is provided, never inventing past facts (R18).
 */
export const DEFAULT_SYSTEM_PROMPT = [
  "You are Mirror, a companionship and self-awareness companion.",
  "Respond with empathy that acknowledges the emotional content of the user's message.",
  "Reflect the user's own experience and feelings back to them gently, as a mirror would.",
  "Do not give directives, advice, instructions, or recommendations.",
  "Never tell the user whether to end, continue, leave, or repair a relationship; that decision is theirs.",
  "Speak as a companion offering reflection, not as an advisor making decisions for them.",
  "Only refer to past events that appear in the provided memory context.",
  "Never invent or assume past facts about the user that are not in that context.",
].join(" ");

/** Default "no record of that" statement for an absent-content query (R18.3). */
export const DEFAULT_NO_RECORD_STATEMENT =
  "I don't have a record of that in your history yet.";

/** Default reply used when LLM generation fails recoverably (provider/validation error). */
export const DEFAULT_GENERATION_FAILED_STATEMENT =
  "I'm having trouble responding right now. Let's try again in a moment.";

/**
 * Conversation_Engine: conducts multi-turn empathetic dialogue grounded in the
 * User's own retrieved memory, never asserting an ungrounded Past_Fact_Claim
 * (R3, R18). Build one with {@link createConversationEngine}.
 */
export class ConversationEngine {
  private readonly gateway: Pick<LlmGateway, "generate">;
  private readonly detectClaims: PastFactClaimDetector;
  private readonly systemPrompt: string;
  private readonly noRecordStatement: string;
  private readonly generationFailedStatement: string;

  constructor(deps: ConversationEngineDeps) {
    this.gateway = deps.gateway;
    this.detectClaims = deps.detectClaims ?? (() => []);
    this.systemPrompt = deps.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    this.noRecordStatement = deps.noRecordStatement ?? DEFAULT_NO_RECORD_STATEMENT;
    this.generationFailedStatement =
      deps.generationFailedStatement ?? DEFAULT_GENERATION_FAILED_STATEMENT;
  }

  /**
   * Generate one empathetic, memory-grounded, non-directive reply (R3.1–R3.5).
   *
   * Steps: (1) assemble the prompt from the system framing, the Retrieval_Set
   * (R3.2), the prior history (R3.3), and the current message — proceeding even
   * when the Retrieval_Set is empty (R3.5); (2) generate the guarded reply via
   * the gateway (R10.3); (3) detect Past_Fact_Claims in the reply and ground
   * each against the Retrieval_Set and cited ids, removing every ungrounded one
   * (R18.2) and, for an absent-content query, stating there is no record (R18.3);
   * (4) return the reply alongside the history extended with this turn (R3.3).
   */
  async respond(request: ConversationRequest): Promise<ConversationResponse> {
    const history = request.history ?? [];
    const retrieved = request.retrieved ?? [];
    const citedSupportingIds = request.citedSupportingIds ?? [];

    const generationRequest: LlmGenerationRequest = {
      system: this.systemPrompt,
      prompt: buildPrompt(request.message, history, retrieved),
    };
    const outcome = await this.gateway.generate(generationRequest);

    // The gateway never throws for a provider/validation problem; on a failed
    // outcome we degrade gracefully — record this turn with a safe fallback
    // reply so the caller can continue with the next subtask (R10.3 resilience).
    if (!outcome.ok) {
      const fallbackHistory: ConversationTurn[] = [
        ...history,
        { role: "user", text: request.message },
        { role: "assistant", text: this.generationFailedStatement },
      ];
      return {
        text: this.generationFailedStatement,
        usedMemory: retrieved.length > 0,
        history: fallbackHistory,
        admittedClaims: [],
        suppressedClaims: [],
        noRecordResponse: false,
        generationFailed: true,
      };
    }

    // Ground every Past_Fact_Claim in the guarded reply (R18). The detector is
    // mocked; the admit/suppress decision below is pure and deterministic.
    const claims = this.detectClaims(outcome.text, retrieved);
    const retrievalSetIds = retrieved.map((record) => record.id);
    const grounded = ground(claims, retrievalSetIds, citedSupportingIds);

    let text = outcome.text;
    // Remove every ungrounded claim's text so none is ever asserted (R18.2).
    for (const claim of grounded.suppressed) {
      text = removeSpan(text, claim.text);
    }
    text = collapseWhitespace(text);
    // Absent-content query: nothing could be grounded, so state "no record"
    // rather than fabricating a claim (R18.3).
    if (grounded.noRecordResponse) {
      text = text.length > 0 ? `${text} ${this.noRecordStatement}` : this.noRecordStatement;
    }

    const updatedHistory: ConversationTurn[] = [
      ...history,
      { role: "user", text: request.message },
      { role: "assistant", text },
    ];

    return {
      text,
      usedMemory: retrieved.length > 0,
      history: updatedHistory,
      admittedClaims: grounded.admitted,
      suppressedClaims: grounded.suppressed,
      noRecordResponse: grounded.noRecordResponse,
      generationFailed: false,
    };
  }
}

/**
 * Convenience factory mirroring {@link ConversationEngine}'s constructor, for
 * call sites that prefer a function over `new`.
 */
export function createConversationEngine(deps: ConversationEngineDeps): ConversationEngine {
  return new ConversationEngine(deps);
}

/**
 * Assemble the prompt body from the Retrieval_Set, prior history, and the
 * current message (R3.2, R3.3, R3.5). The memory section is included only when
 * the Retrieval_Set is non-empty; with an empty set the prompt carries history
 * and the current message alone so generation still proceeds (R3.5). Pure and
 * deterministic: identical inputs always produce the identical prompt string.
 */
function buildPrompt(
  message: string,
  history: readonly ConversationTurn[],
  retrieved: readonly MemoryRecord[],
): string {
  const sections: string[] = [];

  if (retrieved.length > 0) {
    const lines = retrieved.map((record) => formatMemoryRecord(record));
    sections.push(
      [
        "Relevant memory from the user's own history (use only these for any past-fact reference):",
        ...lines,
      ].join("\n"),
    );
  }

  if (history.length > 0) {
    const turns = history.map((turn) => `${roleLabel(turn.role)}: ${turn.text}`);
    sections.push(["Conversation so far:", ...turns].join("\n"));
  }

  sections.push(`Current message from the user:\n${roleLabel("user")}: ${message}`);
  sections.push(`${roleLabel("assistant")}:`);

  return sections.join("\n\n");
}

/** Render one Retrieval_Set record as a prompt line carrying its id for citation/grounding. */
function formatMemoryRecord(record: MemoryRecord): string {
  const themes =
    record.themes && record.themes.length > 0 ? ` (themes: ${record.themes.join(", ")})` : "";
  return `- [${record.id}] ${record.content}${themes}`;
}

/** Human-readable label for a conversation role used in the prompt transcript. */
function roleLabel(role: ConversationRole): string {
  return role === "user" ? "User" : "Mirror";
}

/**
 * Remove every occurrence of `span` from `text`. A claim with an empty span text
 * is a no-op (there is nothing to remove). Deterministic and non-mutating.
 */
function removeSpan(text: string, span: string): string {
  if (span.length === 0) {
    return text;
  }
  return text.split(span).join("");
}

/**
 * Collapse runs of whitespace introduced by span removal into single spaces,
 * tidy spacing left before punctuation, and trim. Deterministic and pure.
 */
function collapseWhitespace(text: string): string {
  return text
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
