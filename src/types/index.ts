/**
 * Mirror — core data model types.
 *
 * These shapes back the account-bound, encrypted-at-rest Memory_Store and are
 * retrievable across sessions and devices (R2.1, R2.2, R8.1, R12.3). All user
 * data is bound to an account via `user_id` and persists until explicitly
 * deleted by the User.
 *
 * This module is pure type declarations only — no I/O, no runtime values — so
 * the deterministic core can depend on it without pulling in side effects.
 */

// ---------------------------------------------------------------------------
// Enumerations / string-literal unions
// ---------------------------------------------------------------------------

/** Risk tier assigned to every executable action by the Action_Registry (R15.2-R15.4, R15.7). */
export type RiskTier = "AUTO" | "APPROVAL_REQUIRED";

/** Lifecycle status of a Task_Plan as it moves through the execution loop (R15.12). */
export type PlanStatus =
  | "planning"
  | "executing"
  | "pending_approval"
  | "halted" // a rejected APPROVAL_REQUIRED step halted the plan; awaits a new instruction (R15.18)
  | "completed"
  | "cancelled"
  | "failed";

/** Lifecycle state of an individual Task_Step within a Task_Plan (R15.8). */
export type StepState =
  | "planned"
  | "executing"
  | "awaiting_approval"
  | "drafted"
  | "executed"
  | "rejected"
  | "failed"
  | "skipped";

/** Accepted Image_Attachment formats (R13.1). */
export type ImageFormat = "jpeg" | "png" | "gif" | "webp";

/** Supported Chat_Import source formats (R14.1, R14.2). */
export type ImportFormat = "txt" | "csv" | "json" | "html";

/** Classification of a reflective input by the Deliberation_Support (R16.3, R16.4, R16.6). */
export type ReflectiveRequestType = "deliberation" | "guidance" | "neither";

/**
 * A Supporting_Record_Id references a specific memory record offered as support
 * by a generated output (Insight, Reflection, Reflective_Suggestion, or a cited
 * Past_Fact_Claim) (R19.1).
 */
export type SupportingRecordId = string;

// ---------------------------------------------------------------------------
// Input / Record
// ---------------------------------------------------------------------------

/** A single user-submitted record of an event or feeling (R1.1, R1.2, R13.1). */
export interface Entry {
  entry_id: string; // PK (UUID)
  user_id: string; // account binding (R12.3)
  text: string; // 1..5000 Unicode code points (R1.2)
  char_count: number; // code point count at submission (R1.2)
  created_at: number; // submission timestamp (R1.1)
  image_attachment_ids: string[]; // 0..9 attached images (R13.1); empty for text-only Entries
}

/** An image attached to an Entry, processed for emotional and scene content (R13.1, R13.3). */
export interface ImageAttachment {
  attachment_id: string; // PK
  entry_id: string; // FK -> Entry (origin; used for cascade delete, R13.12)
  user_id: string;
  format: ImageFormat; // jpeg | png | gif | webp (R13.1)
  bytes: number; // <=10MB (R13.1)
  storage_ref: string; // encrypted blob reference (R8.1)
  processed: boolean; // false when analysis failed/timed out/corrupt (R13.9)
  unprocessed_reason?: "timeout" | "corrupt" | "analysis_failed"; // (R13.9)
  created_at: number; // equals the Entry's recorded time (R13.4)
}

// ---------------------------------------------------------------------------
// Derived memory records
// ---------------------------------------------------------------------------

/** A structured memory record derived from an Entry (R2.3, R13.3, R14.3). */
export interface EmotionalEvent {
  event_id: string; // PK
  entry_id: string; // FK -> Entry (origin; used for cascade delete, R8.5)
  user_id: string;
  emotion: {
    // emotional content extracted from the Entry (R2.3)
    label: string; // e.g. "anxious", "relieved"
    valence: number; // [-1, 1] for trajectory plotting (R7.1)
    themes: string[]; // theme tags feeding profile/insight aggregation (R2.5, R4.1)
  };
  scene?: string; // scene/context, present for image-derived events (R13.3)
  provenance: "text" | "image" | "import"; // source of this event (R13.3, R14.3)
  source_attachment_id?: string; // set when provenance = "image" (R13.3)
  source_message_id?: string; // set when provenance = "import" (R14.3)
  recorded_at: number; // text/image: the Entry's recorded time (R2.3, R2.6, R13.4)
  // import: the contributing message's ORIGINAL timestamp (R14.3)
}

/** A structured memory record about a person/relationship referenced by the User (R2.4). */
export interface RelationalMemory {
  relation_id: string; // PK
  user_id: string;
  person_key: string; // normalized person name (match key, R2.4)
  display_name: string;
  themes: string[]; // recurring themes involving this person (R2.4)
  supporting_entry_ids: string[];
  first_seen_at: number;
  last_updated_at: number; // time of latest contributing Entry (R2.6)
}

/** A pattern observation generated across multiple memory records (R4.1-R4.5, R5.1, R5.3). */
export interface Insight {
  insight_id: string; // PK
  user_id: string;
  description: string; // observation phrasing, non-prescriptive, non-clinical (R4.3, R4.4, R5.1)
  supporting_record_ids: SupportingRecordId[]; // >=3 records that justify it (R4.2, R4.5)
  pattern_key: string; // theme / emotional state / person the pattern is about
  generated_at: number; // time of generation (R4.5)
  user_response: "none" | "acknowledged" | "dismissed"; // (R5.3)
  dismissal_fingerprint?: string; // suppression key so the same insight is not repeated in the same form (R5.3, R6.7)
}

/** A structured, evolving summary of the User derived from Entries and Insights (R2.5). */
export interface UserProfile {
  user_id: string;
  recurring_themes: string[]; // themes appearing in >=3 records (R2.5)
  emotional_tendencies: string[];
  named_people: string[]; // derived from Relational_Memory (R2.4)
  updated_at: number;
}

// ---------------------------------------------------------------------------
// Settings, logs, disclosure
// ---------------------------------------------------------------------------

/** User-configurable settings, range-validated and persisted (R6.4, R16.13, R17.3). */
export interface Settings {
  user_id: string;
  proactive_care_enabled: boolean; // default true; toggle (R6.3, R6.4)
  inactivity_threshold_hours: number; // 4..72, default 24 (R6.1)
  care_frequency_limit: number; // 0..10, default 3 (R6.2, R6.4)
  emotion_trigger_conditions: string[]; // states that trigger insight outreach (R6.6)
  minimum_grounding_threshold: number; // min relevant records before reflecting a leaning (R16.13)
  retrieval_limit: number; // K; max Retrieval_Set size, default 20 (R17.3)
}

/** A record of a single delivered Proactive_Care outreach (R6.2, R6.7). */
export interface OutreachRecord {
  outreach_id: string;
  user_id: string;
  delivered_at: number; // counts toward rolling 24h window (R6.2, R6.7)
  kind: "greeting" | "insight";
  pattern_fingerprint?: string; // prevents re-initiating the same outreach in window (R6.7)
  status: "delivered" | "dismissed" | "ignored"; // all count toward limit (R6.7)
}

/** A single LLM call recorded against the Cost_Governor budget (R11.3). */
export interface CallRecord {
  caller:
    | "conversation"
    | "insight"
    | "proactive_care"
    | "vision"
    | "import"
    | "task_agent"
    | "deliberation";
  at: number; // counted against budget window (R11.3, R13.5, R14.8, R15.11, R16.12)
}

/** Tracks pre-first-Entry data disclosure and the non-diagnostic acknowledgement (R8.4, R10.1). */
export interface DisclosureState {
  user_id: string;
  categories_disclosed_before_first_entry: boolean; // (R8.4) includes images + imported chat data (R13.10, R14.10)
  non_diagnostic_disclosure_acknowledged_at?: number; // first-launch acknowledgement (R10.1)
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** Normalized internal representation of a single imported chat message (R14.1, R14.12). */
export interface UnifiedMessage {
  message_id: string; // PK (assigned during normalization)
  sender: string; // Import_Participant identifier (R14.1, R14.4)
  original_timestamp: number | null; // ORIGINAL message time; null when missing/unparseable (R14.1, R14.12)
  message_type: string; // e.g. "text", "image", "system" (R14.1)
  content: string; // message content (R14.1)
}

/** Provenance record for one Chat_Import operation (R14.9, R14.11). */
export interface ImportBatch {
  batch_id: string; // PK
  user_id: string;
  format: ImportFormat; // detected source format (R14.1)
  imported_count: number; // successfully processed messages (R14.9)
  skipped_count: number; // skipped (missing timestamp / failed) messages (R14.9, R14.12)
  derived_event_ids: string[]; // events derived from this batch (R14.11 cascade)
  derived_relation_ids: string[]; // relational memories touched by this batch (R14.5, R14.11)
  created_at: number; // import time (NOT used as event recorded time, R14.3)
}

/** Outcome of a Chat_Import: partial/full success or a typed rejection (R14.2-R14.14). */
export type ImportResult =
  | { ok: true; batch: ImportBatch; imported: number; skipped: number } // partial/full success (R14.9)
  | {
      ok: false;
      reason:
        | "unsupported_format" // (R14.2)
        | "over_cap" // (R14.6)
        | "no_recognizable" // zero recognizable messages (R14.13)
        | "none_imported"; // recognized but all failed/skipped (R14.14)
      message: string; // states supported formats / caps as applicable
    };

// ---------------------------------------------------------------------------
// Task_Agent
// ---------------------------------------------------------------------------

/** A desired outcome the Task_Agent decomposes into a Task_Plan (R15.1). */
export interface Goal {
  goal_id: string; // PK
  user_id: string;
  statement: string; // the desired outcome
  source: "user" | "system"; // User-stated or system-derived (R15.1)
  created_at: number;
}

/** The classification inputs that decide an action's risk tier (R15.3, R15.4, R15.7). */
export interface ActionDescriptor {
  type: string; // action kind (e.g. "schedule_reminder", "send_message")
  outbound: boolean; // (R15.4)
  external_facing: boolean; // (R15.4)
  reversible: boolean; // (R15.3, R15.14)
  cost_incurring: boolean; // (R15.4)
  emotional_decision: boolean; // forces APPROVAL_REQUIRED (R15.7)
  payload?: string; // drafted content while approval is pending (R15.6)
}

/** A single discrete unit of work within a Task_Plan (R15.1, R15.2). */
export interface TaskStep {
  step_id: string; // PK
  order: number; // position within the ordered Task_Plan (R15.1)
  description: string; // human-readable step description
  action: ActionDescriptor; // exactly one executable action per step
  tier: RiskTier; // AUTO | APPROVAL_REQUIRED, assigned by Action_Registry (R15.2)
  state: StepState; // planned/executing/awaiting_approval/drafted/executed/rejected/failed/skipped
}

/** An ordered sequence of Task_Steps produced to accomplish a Goal (R15.1, R15.12). */
export interface TaskPlan {
  plan_id: string; // PK
  user_id: string;
  goal_id: string; // FK -> Goal
  steps: TaskStep[]; // ordered, length 1..50 (R15.1)
  status: PlanStatus; // planning | executing | pending_approval | halted | completed | cancelled | failed
  cursor: number; // index of the next step to consider in the execution loop (R15.8)
  created_at: number;
  updated_at: number;
}

/** A persisted record of a single executed action (R15.12, R15.14, R15.17). */
export interface AuditRecord {
  audit_id: string; // PK
  user_id: string;
  plan_id: string; // FK -> TaskPlan
  step_id: string; // FK -> TaskStep
  action: ActionDescriptor; // what was done (R15.12)
  executed_at: number; // when it was done (R15.12)
  authorization: "auto" | "approved"; // AUTO action vs after explicit User approval (R15.12)
  outcome: "success" | "failure"; // result; failure rows capture AUTO-step failures (R15.17)
  failure_reason?: string; // present when outcome = "failure" (R15.17)
  reversible: boolean; // whether this executed AUTO action can be undone (R15.14)
  undone: boolean; // set true once the user undoes a reversible AUTO action (R15.14)
}

// ---------------------------------------------------------------------------
// Persona_Model & reflective guidance
// ---------------------------------------------------------------------------

/** A digital-twin model of the User derived solely from the User's own records (R16.1, R16.2). */
export interface PersonaModel {
  user_id: string;
  // Extends User_Profile: carries recurring_themes/emotional_tendencies/named_people
  // and enriches them (R16.1). Derived ONLY from the user's own records (R16.2).
  recurring_themes: string[];
  emotional_tendencies: string[];
  values_priorities: string[]; // values & priorities inferred from own records (R16.1)
  communication_style: string[]; // characteristic communication style (R16.1)
  important_people: string[]; // derived from Relational_Memory (R16.1)
  // Provenance of every signal feeding the model — all must be the user's OWN record ids
  // (entries / emotional_events / relational_memories / insights / imported chat data) (R16.2).
  source_record_ids: SupportingRecordId[];
  updated_at: number; // refreshed as new memory accumulates (R16.1)
}

/** One possible outcome of following a reflected inclination, marked as a single possibility (R16.5). */
export interface OutcomeProjection {
  description: string; // one possible outcome of following the reflected inclination (R16.5)
  marked_as_possibility: true; // explicitly one possibility, not guaranteed, not pressure (R16.5)
}

/** A non-binding projection for a Deliberation_Request (R16.3, R16.7, R16.8). */
export interface Reflection {
  reflection_id: string; // PK
  user_id: string;
  request_type: "deliberation"; // produced for a Deliberation_Request (R16.3)
  options: string[]; // the 2+ options the user was weighing
  leaning: string; // which option(s) the user's own patterns lean toward (R16.3)
  // Framed as an observation of the user's OWN modeled tendencies, not a directive (R16.7);
  // non-diagnostic (R16.10).
  observation_text: string;
  supporting_record_ids: SupportingRecordId[]; // cited grounding records; traceable like Insights (R16.8)
  generated_at: number;
  user_response: "none" | "acknowledged" | "dismissed"; // dismissal handling (R16.14)
  dismissal_fingerprint?: string; // refine subsequent outputs (R16.14)
}

/** A reflective response for a Guidance_Request, carrying exactly one Outcome_Projection (R16.4, R16.5). */
export interface ReflectiveSuggestion {
  suggestion_id: string; // PK
  user_id: string;
  request_type: "guidance"; // produced ONLY for a Guidance_Request (R16.4)
  inclination_text: string; // user's own likely inclination (R16.4, R16.7)
  outcome_projection: OutcomeProjection; // EXACTLY ONE (R16.5)
  supporting_record_ids: SupportingRecordId[]; // cited grounding records; traceable like Insights (R16.8)
  generated_at: number;
  user_response: "none" | "acknowledged" | "dismissed"; // dismissal handling (R16.14)
  dismissal_fingerprint?: string; // refine subsequent outputs (R16.14)
}

// ---------------------------------------------------------------------------
// Retrieval & grounding
// ---------------------------------------------------------------------------

/** Configuration bounding the Retrieval_Set size to the model's input budget (R17.3). */
export interface RetrievalConfig {
  retrieval_limit: number; // K; max Retrieval_Set size, default 20 (R17.3)
}

/**
 * A Past_Fact_Claim is any statement in a generated output asserting the user
 * previously said/did/felt/experienced something specific. It is grounded by a
 * Supporting_Record_Id that must resolve in the current Retrieval_Set or in a
 * cited supporting record (R18).
 */
export interface PastFactClaim {
  text: string; // the asserted statement about the user's own past
  supporting_record_id?: SupportingRecordId; // absent => ungrounded => suppressed (R18.2, R19.3)
}

// ---------------------------------------------------------------------------
// Aggregate snapshot
// ---------------------------------------------------------------------------

/**
 * The complete set of records loaded for a user from the encrypted, account-bound
 * Memory_Store (R2.2, R12.3). `loadAll` returns this; deletion/export operate over it.
 */
export interface MemorySnapshot {
  profile: UserProfile | null;
  entries: Entry[];
  imageAttachments: ImageAttachment[]; // (R13.10, R13.11)
  emotionalEvents: EmotionalEvent[];
  relationalMemories: RelationalMemory[];
  insights: Insight[];
  importBatches: ImportBatch[]; // imported chat-record provenance (R14.10, R14.11)
  taskPlans: TaskPlan[]; // autonomous-task plans (R15.12, R15.15)
  auditRecords: AuditRecord[]; // per-action execution audit (R15.12, R15.15)
  personaModel: PersonaModel | null; // digital-twin model, own records only (R16.1, R16.2, R16.15)
  reflections: Reflection[]; // deliberation reflections (R16.3, R16.15)
  reflectiveSuggestions: ReflectiveSuggestion[]; // guidance suggestions (R16.4, R16.15)
  settings: Settings;
}
