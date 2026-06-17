/**
 * Chat_Import orchestration — detect → cap-enforce → per-message screen/budget/
 * derive → partial commit, with whole-import rejection (store unchanged) for the
 * four unrecoverable cases (R14.2, R14.6, R14.7, R14.8, R14.9, R14.13, R14.14).
 *
 * A Chat_Import file is recognized and normalized into Unified_Messages, each of
 * which is then fed through the same per-message ingest discipline a typed Entry
 * would take — crisis screening (R14.7), Cost_Governor budgeting (R14.8), and
 * Emotional_Event/Relational_Memory derivation stamped with the message's
 * ORIGINAL timestamp (R14.3, via {@link deriveImportEvents}). The import is
 * rejected wholesale, leaving the Memory_Store unchanged, when:
 *   - the format is unsupported/unrecognized (R14.2),
 *   - it yields zero recognizable messages (R14.13),
 *   - it exceeds the per-import caps of 10000 messages or 25MB (R14.6), or
 *   - every recognized message fails/skips so nothing would be imported (R14.14).
 * Otherwise it commits the successes and reports imported vs skipped counts
 * (R14.9) — a partial commit.
 *
 * Determinism & isolation: all side effects are injected. Persistence is behind
 * the narrow {@link ImportStore} seam (committed ONLY on success, so a rejection
 * never touches the store); the emotion extractor, crisis lexicon, id generator,
 * and clock are injected; the Cost_Governor state is threaded in and out. With
 * mocked deps the orchestration is deterministic and never throws for a
 * recoverable input problem.
 */

import { detectFormat, normalize, type ImportInput } from "./import-adapter";
import { validate as validateVolume } from "./import-volume-validator";
import {
  deriveImportEvents,
  type ImportEmotionExtractor,
} from "./import-derivation";
import { classify as classifyCrisis } from "@/crisis/crisis-detector";
import {
  canCall,
  record as recordCall,
  type CostGovernorState,
} from "@/cost/cost-governor";
import type {
  EmotionalEvent,
  ImportBatch,
  ImportResult,
  RelationalMemory,
  UnifiedMessage,
} from "@/types/index";

/**
 * The narrow persistence seam the orchestrator commits successes through. It is
 * invoked ONLY after the import is determined to succeed, so a rejected import
 * leaves the Memory_Store unchanged (R14.2, R14.6, R14.13, R14.14). Structurally
 * satisfied by the Memory_Store's `putEmotionalEvent`/`putRelationalMemory`/
 * `putImportBatch`.
 */
export interface ImportStore {
  putEmotionalEvent(userId: string, event: EmotionalEvent): Promise<void> | void;
  putRelationalMemory(userId: string, relation: RelationalMemory): Promise<void> | void;
  putImportBatch(userId: string, batch: ImportBatch): Promise<void> | void;
}

/** Injected collaborators for one {@link orchestrateImport} run. */
export interface ImportOrchestratorDeps {
  /** Account the imported records are bound to. */
  userId: string;
  /** Persistence committed only on success (R14.9). */
  store: ImportStore;
  /** Cost_Governor budget state; each derivation call is recorded/blockable (R14.8). */
  cost: CostGovernorState;
  /** The emotional-content extractor (stubbed LLM) used by derivation. */
  extractor: ImportEmotionExtractor;
  /** New Import_Batch id generator. Injected for determinism. */
  newBatchId: () => string;
  /** Monotonic clock (ms) stamping the batch. Injected for determinism. */
  now: () => number;
  /** Crisis lexicon override for per-message screening; defaults to built-in (R14.7). */
  crisisLexicon?: readonly string[];
  /** Relational_Memory records already persisted for the user (for create/update). */
  existingRelations?: RelationalMemory[];
}

/**
 * The outcome of an import: the {@link ImportResult} (success or typed
 * rejection) plus the Cost_Governor state after recording any derivation calls.
 * On a rejection the cost state is returned unchanged and the store is untouched.
 */
export interface ImportOrchestrationOutcome {
  result: ImportResult;
  cost: CostGovernorState;
}

/** Supported formats, named in the unsupported-format rejection message (R14.2). */
const SUPPORTED_FORMATS = "TXT, CSV, JSON, HTML";

/** A finite number is a usable original timestamp; anything else is skipped (R14.12). */
function isTimed(message: UnifiedMessage): boolean {
  return message.original_timestamp !== null && Number.isFinite(message.original_timestamp);
}

/** Byte size of the import: the provided `rawBytes`, else the UTF-8 length of `content`. */
function inputByteSize(input: ImportInput): number {
  if (typeof input.rawBytes === "number" && Number.isFinite(input.rawBytes)) {
    return input.rawBytes;
  }
  return new TextEncoder().encode(input.content).length;
}

/**
 * Orchestrate a Chat_Import end to end (R14.2, R14.6–R14.9, R14.13, R14.14).
 *
 * Pipeline: detect format → normalize → enforce caps → per-message crisis screen
 * + budget + derive → commit-or-reject. The store is committed only when at
 * least one message imports successfully; every rejection path leaves it
 * unchanged. Returns the {@link ImportResult} and the updated Cost_Governor
 * state. Pure given the injected deps; does not throw for recoverable issues.
 */
export async function orchestrateImport(
  input: ImportInput,
  deps: ImportOrchestratorDeps,
): Promise<ImportOrchestrationOutcome> {
  const { userId, store, extractor, crisisLexicon } = deps;

  // 1. Detect format; unrecognized ⇒ reject, store unchanged (R14.2).
  const format = detectFormat(input);
  if (format === null) {
    return {
      result: {
        ok: false,
        reason: "unsupported_format",
        message: `Unsupported or unrecognized chat-record format. Supported formats: ${SUPPORTED_FORMATS}.`,
      },
      cost: deps.cost,
    };
  }

  // 2. Normalize; zero recognizable messages ⇒ reject, store unchanged (R14.13).
  const messages = normalize(input, format);
  if (messages.length === 0) {
    return {
      result: {
        ok: false,
        reason: "no_recognizable",
        message: "No recognizable messages were found in the import file.",
      },
      cost: deps.cost,
    };
  }

  // 3. Enforce per-import caps ⇒ over cap ⇒ reject, store unchanged (R14.6).
  const volume = validateVolume(messages.length, inputByteSize(input));
  if (!volume.ok) {
    return {
      result: { ok: false, reason: "over_cap", message: volume.message },
      cost: deps.cost,
    };
  }

  // 4. Per-message crisis screen (R14.7) + Cost_Governor budgeting (R14.8). A
  //    message is selected for derivation only when its derivation call is
  //    permitted; crisis messages bypass the budget (and are not counted), while
  //    a non-crisis call that would exceed the budget is blocked and the message
  //    is skipped. Untimed messages are left for derivation to skip-and-count.
  let cost = deps.cost;
  const toDerive: UnifiedMessage[] = [];
  let budgetSkipped = 0;

  for (const message of messages) {
    if (!isTimed(message)) {
      // Untimed messages are handled (skipped + counted) by deriveImportEvents.
      toDerive.push(message);
      continue;
    }
    const isCrisis = classifyCrisis(message.content, crisisLexicon).crisis; // R14.7
    const at = message.original_timestamp as number;
    const decision = canCall(cost, at, isCrisis);
    if (!decision.allowed) {
      // Over budget (non-crisis): skip this message's derivation (R14.8).
      budgetSkipped += 1;
      continue;
    }
    if (!isCrisis) {
      // Record the allowed non-crisis derivation call against the budget (R14.8).
      cost = recordCall(cost, { caller: "import", at });
    }
    toDerive.push(message);
  }

  // 5. Derive in memory (NOT yet persisted). Derivation stamps original
  //    timestamps and skips untimed messages, returning their count (R14.3, R14.12).
  const derived = deriveImportEvents(
    { userId, messages: toDerive, existingRelations: deps.existingRelations },
    extractor,
  );

  const importedMessageIds = new Set(derived.events.map((e) => e.source_message_id));
  const imported = importedMessageIds.size;
  const skipped = messages.length - imported;

  // 6. Nothing imported (all skipped/failed) ⇒ reject, store unchanged (R14.14).
  if (imported === 0) {
    return {
      result: {
        ok: false,
        reason: "none_imported",
        message: "No messages could be imported from the file.",
      },
      cost: deps.cost, // unchanged: nothing was committed
    };
  }

  // 7. Partial commit: persist the derived successes, then report counts (R14.9).
  const batch: ImportBatch = {
    batch_id: deps.newBatchId(),
    user_id: userId,
    format,
    imported_count: imported,
    skipped_count: skipped,
    derived_event_ids: derived.events.map((e) => e.event_id),
    derived_relation_ids: derived.relationalMemories.map((r) => r.relation_id),
    created_at: deps.now(),
  };

  for (const event of derived.events) {
    await store.putEmotionalEvent(userId, event);
  }
  for (const relation of derived.relationalMemories) {
    await store.putRelationalMemory(userId, relation);
  }
  await store.putImportBatch(userId, batch);

  // `budgetSkipped` is already included in `skipped` (those messages produced no
  // event); surfaced via the batch's skipped_count for reconciliation (R14.9).
  void budgetSkipped;

  return {
    result: { ok: true, batch, imported, skipped },
    cost,
  };
}
