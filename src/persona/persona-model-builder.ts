/**
 * PersonaModelBuilder — pure, deterministic assembly of the digital-twin
 * Persona_Model from a {@link MemorySnapshot} of the User's OWN persisted
 * records (R16.1, R16.2).
 *
 * The Persona_Model **extends the User_Profile**: it carries forward the
 * profile's `recurring_themes`, `emotional_tendencies`, and `named_people` and
 * *enriches* them from the user's accumulated memory (Entries, Emotional_Events,
 * Relational_Memories, Insights, imported chat data). It models the USER and not
 * any external authority, so it is derived **only** from records that belong to
 * the target user — any record whose `user_id` does not match the target user is
 * ignored, and no foreign id ever leaks into `source_record_ids` (R16.2).
 *
 * This module is the deterministic, side-effect-free core of persona building:
 *  - It performs the own-records selection/aggregation (the part that must be
 *    checkable as "derived only from own records", R16.2).
 *  - It does **not** call an LLM. LLM summarization (the prose enrichment of
 *    values/priorities and communication style) stays behind the gateway; those
 *    LLM-derived signals are accepted here as an injectable {@link PersonaEnrichment}
 *    input rather than produced by this module. This keeps `build` pure and
 *    property-testable in isolation (R16.1, R16.2, R16.10).
 *
 * Everything here is pure: no I/O, no LLM, no mutation of inputs, and fully
 * deterministic for the same arguments.
 */

import type {
  EmotionalEvent,
  ImportBatch,
  Insight,
  MemorySnapshot,
  PersonaModel,
  RelationalMemory,
  SupportingRecordId,
  UserProfile,
} from "@/types/index";
import { recomputeRecurringThemes } from "@/memory/profile-aggregator";

/**
 * LLM-derived enrichment for the Persona_Model, supplied by the gateway and
 * injected into {@link build} rather than produced here (R16.1).
 *
 * These are the free-form, summarized facets of the digital twin that require
 * language understanding — the User's inferred values/priorities and
 * characteristic communication style. They are expected to have been derived
 * from the User's OWN records behind the gateway; `build` treats them as opaque,
 * deduplicates them, and otherwise preserves the order in which they were
 * provided (so any emphasis the gateway encodes survives). Absent fields default
 * to empty.
 */
export interface PersonaEnrichment {
  /** Values and priorities inferred from the User's own records (R16.1). */
  values_priorities?: readonly string[];
  /** Characteristic communication style inferred from the User's own records (R16.1). */
  communication_style?: readonly string[];
}

/**
 * Build the digital-twin {@link PersonaModel} for the snapshot's user (R16.1, R16.2).
 *
 * The target user is the account the snapshot was loaded for — taken from the
 * always-present `snapshot.settings.user_id`. Every record collection is filtered
 * to that user before it contributes anything; records belonging to a different
 * user (and a `profile` for a different user) are ignored entirely, so no foreign
 * signal or id enters the model (R16.2).
 *
 * Field derivation (all deterministic):
 *  - `recurring_themes`: carried forward from the User_Profile and enriched with
 *    themes that recur (appear in >= {@link RECURRING_THEME_THRESHOLD} distinct
 *    own records) across the user's own Emotional_Events and Relational_Memories.
 *  - `emotional_tendencies`: carried forward from the User_Profile and enriched
 *    with emotion labels that recur across the user's own Emotional_Events.
 *  - `values_priorities` / `communication_style`: taken from the injected
 *    {@link PersonaEnrichment} (LLM-derived behind the gateway), deduplicated.
 *  - `important_people`: carried forward from the profile's `named_people` and
 *    enriched with the display names of the user's own Relational_Memories.
 *  - `source_record_ids`: every contributing OWN record id — Entries,
 *    Emotional_Events, Relational_Memories, Insights, and imported chat-record
 *    batches — deduplicated and sorted. Contains only the user's own ids (R16.2).
 *  - `updated_at`: the most recent contributing timestamp, so the model is
 *    "refreshed as new memory accumulates" (R16.1) while staying a pure function
 *    of its inputs (no wall-clock reads).
 *
 * Pure and deterministic: inputs are never mutated.
 */
export function build(
  snapshot: MemorySnapshot,
  enrichment: PersonaEnrichment = {},
): PersonaModel {
  const userId = snapshot.settings.user_id;

  // --- Own-records selection (R16.2): ignore anything not bound to this user. ---
  const ownEntries = snapshot.entries.filter((e) => e.user_id === userId);
  const ownEvents = snapshot.emotionalEvents.filter((e) => e.user_id === userId);
  const ownRelations = snapshot.relationalMemories.filter((r) => r.user_id === userId);
  const ownInsights = snapshot.insights.filter((i) => i.user_id === userId);
  const ownImportBatches = snapshot.importBatches.filter((b) => b.user_id === userId);
  // Carry the profile forward only when it belongs to the target user.
  const ownProfile: UserProfile | null =
    snapshot.profile && snapshot.profile.user_id === userId ? snapshot.profile : null;

  // --- recurring_themes: carry forward + enrich from own themed records (R16.1). ---
  const themedRecords = [
    ...ownEvents.map((e) => ({ themes: e.emotion.themes })),
    ...ownRelations.map((r) => ({ themes: r.themes })),
  ];
  const recurring_themes = sortedUnique([
    ...(ownProfile?.recurring_themes ?? []),
    ...recomputeRecurringThemes(themedRecords),
  ]);

  // --- emotional_tendencies: carry forward + enrich with recurring own emotion labels (R16.1). ---
  const recurringLabels = recomputeRecurringThemes(
    ownEvents.map((e) => ({ themes: [e.emotion.label] })),
  );
  const emotional_tendencies = sortedUnique([
    ...(ownProfile?.emotional_tendencies ?? []),
    ...recurringLabels,
  ]);

  // --- important_people: carry forward named_people + enrich from own relations (R16.1). ---
  const important_people = sortedUnique([
    ...(ownProfile?.named_people ?? []),
    ...ownRelations.map((r) => r.display_name),
  ]);

  // --- values & communication style: LLM-derived, injected behind the gateway (R16.1). ---
  const values_priorities = orderedUnique(enrichment.values_priorities ?? []);
  const communication_style = orderedUnique(enrichment.communication_style ?? []);

  // --- source_record_ids: every contributing OWN id, deduped & sorted (R16.2). ---
  const source_record_ids: SupportingRecordId[] = sortedUnique([
    ...ownEntries.map((e) => e.entry_id),
    ...ownEvents.map((e) => e.event_id),
    ...ownRelations.map((r) => r.relation_id),
    ...ownInsights.map((i) => i.insight_id),
    ...ownImportBatches.map((b) => b.batch_id),
  ]);

  // --- updated_at: newest contributing timestamp; pure (no wall-clock). (R16.1) ---
  const updated_at = latestTimestamp(
    ownProfile,
    ownEntries,
    ownEvents,
    ownRelations,
    ownInsights,
    ownImportBatches,
  );

  return {
    user_id: userId,
    recurring_themes,
    emotional_tendencies,
    values_priorities,
    communication_style,
    important_people,
    source_record_ids,
    updated_at,
  };
}

/**
 * Deduplicate `values` and return them in ascending Unicode code-point order.
 * Deterministic for the same multiset of inputs regardless of input ordering.
 */
function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Deduplicate `values` while preserving first-seen order. Used for LLM-supplied
 * enrichment whose ordering may carry intended emphasis.
 */
function orderedUnique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * The most recent timestamp across every contributing own record, or 0 when the
 * user has no records and no carried-forward profile. Pure function of inputs.
 */
function latestTimestamp(
  profile: UserProfile | null,
  entries: readonly { created_at: number }[],
  events: readonly EmotionalEvent[],
  relations: readonly RelationalMemory[],
  insights: readonly Insight[],
  importBatches: readonly ImportBatch[],
): number {
  let latest = profile?.updated_at ?? 0;
  for (const e of entries) latest = Math.max(latest, e.created_at);
  for (const e of events) latest = Math.max(latest, e.recorded_at);
  for (const r of relations) latest = Math.max(latest, r.last_updated_at);
  for (const i of insights) latest = Math.max(latest, i.generated_at);
  for (const b of importBatches) latest = Math.max(latest, b.created_at);
  return latest;
}
