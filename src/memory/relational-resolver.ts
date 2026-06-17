/**
 * RelationalResolver — pure create-or-update decision for Relational_Memory
 * records, matched by a normalized person name (R2.4, R14.5).
 *
 * When an Entry (or imported chat message) references a named person, Mirror
 * must create a NEW Relational_Memory record if no existing record matches that
 * person's name, and otherwise UPDATE the existing matching record (R2.4). The
 * match is performed on a normalized `person_key` so that cosmetic differences
 * in how a name is written (surrounding whitespace, internal whitespace runs,
 * letter case) all resolve to the same person.
 *
 * This module is deterministic and free of I/O / LLM side effects so it can be
 * property-tested in isolation. The key invariant it guarantees is that
 * applying a resolution to a set of records never produces two records sharing
 * the same `person_key`.
 */

import type { RelationalMemory } from "@/types/index";

/**
 * The decision returned by {@link resolve}: either update an existing record
 * (identified by its `relation_id`) or create a brand-new one (R2.4).
 */
export type ResolveResult =
  | { action: "update"; relation_id: string }
  | { action: "create" };

/**
 * Normalize a person's name into a stable match key (`person_key`).
 *
 * Normalization is: trim leading/trailing whitespace, collapse every internal
 * run of Unicode whitespace to a single ASCII space, and lowercase using a
 * locale-independent case fold. Two names that differ only by surrounding
 * whitespace, internal whitespace runs, or letter case therefore map to the
 * same key.
 */
export function normalizePersonKey(name: string): string {
  return name
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/**
 * Decide whether a referenced person maps to an existing Relational_Memory
 * record or requires a new one (R2.4, R14.5).
 *
 * Returns `{ action: "update", relation_id }` when some existing record's
 * normalized `person_key` equals the normalized input `name`; otherwise returns
 * `{ action: "create" }`. The first matching record (in iteration order) is
 * chosen, which is well-defined whenever the existing set already satisfies the
 * no-duplicate-`person_key` invariant maintained by {@link apply}.
 */
export function resolve(name: string, existing: RelationalMemory[]): ResolveResult {
  const key = normalizePersonKey(name);
  for (const record of existing) {
    if (normalizePersonKey(record.person_key) === key) {
      return { action: "update", relation_id: record.relation_id };
    }
  }
  return { action: "create" };
}

/**
 * Fields used to build or update a Relational_Memory record when applying a
 * resolution. `relation_id` is only consumed on the "create" path (to mint the
 * new record); on the "update" path the matched record's own id is preserved.
 */
export interface ApplyInput {
  name: string;
  /** Id to assign when a new record is created. Ignored when updating. */
  relation_id: string;
  /** Time of the contributing Entry/message, used for create/update stamps (R2.6). */
  at: number;
  /** Optional Entry id contributing this reference, appended to supporting_entry_ids. */
  entry_id?: string;
  /** Optional themes to merge into the (existing or new) record (R2.4). */
  themes?: string[];
  /** Optional display name; defaults to the trimmed input name. */
  display_name?: string;
}

/**
 * Apply a create-or-update for the referenced person and return the resulting
 * record set. The returned set is guaranteed to contain NO duplicate
 * `person_key` values, provided the input `existing` set already satisfies that
 * invariant: a matching person updates the existing record in place, while a
 * non-matching person appends exactly one new record whose normalized key is,
 * by construction, distinct from every existing normalized key.
 */
export function apply(input: ApplyInput, existing: RelationalMemory[], userId: string): RelationalMemory[] {
  const decision = resolve(input.name, existing);
  const key = normalizePersonKey(input.name);
  const display = input.display_name ?? input.name.replace(/\s+/gu, " ").trim();

  if (decision.action === "update") {
    return existing.map((record) => {
      if (record.relation_id !== decision.relation_id) {
        return record;
      }
      return {
        ...record,
        person_key: key,
        themes: mergeUnique(record.themes, input.themes),
        supporting_entry_ids: input.entry_id
          ? mergeUnique(record.supporting_entry_ids, [input.entry_id])
          : record.supporting_entry_ids,
        last_updated_at: input.at,
      };
    });
  }

  const created: RelationalMemory = {
    relation_id: input.relation_id,
    user_id: userId,
    person_key: key,
    display_name: display,
    themes: mergeUnique([], input.themes),
    supporting_entry_ids: input.entry_id ? [input.entry_id] : [],
    first_seen_at: input.at,
    last_updated_at: input.at,
  };
  return [...existing, created];
}

/** Merge two string lists preserving first-seen order and dropping duplicates. */
function mergeUnique(base: string[], extra?: string[]): string[] {
  if (!extra || extra.length === 0) {
    return [...base];
  }
  const seen = new Set(base);
  const result = [...base];
  for (const item of extra) {
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}
