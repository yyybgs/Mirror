// Feature: life-emotion-companion, Property 6: Relational memory create-or-update is exclusive by normalized name
//
// Property 6: For any set of existing Relational_Memory records and any
// referenced person name (whether sourced from a typed Entry or an imported
// chat participant), `RelationalResolver.resolve` returns `"update"`
// referencing an existing record IF AND ONLY IF some existing record's
// normalized `person_key` equals the normalized name, and otherwise returns
// `"create"`; applying the result never produces two records with the same
// `person_key`.
//
// Validates: Requirements 2.4, 14.5

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { RelationalMemory } from "@/types/index";
import {
  apply,
  normalizePersonKey,
  resolve,
  type ApplyInput,
} from "./relational-resolver";

const NUM_RUNS = 100;

/**
 * Build a Relational_Memory record whose stored `person_key` is the already
 * normalized canonical key. Existing sets are assembled from records with
 * pairwise-distinct keys so they satisfy the no-duplicate invariant that
 * `resolve`/`apply` assume on their input.
 */
function makeRecord(key: string, id: string): RelationalMemory {
  return {
    relation_id: id,
    user_id: "user-1",
    person_key: key,
    display_name: key,
    themes: [],
    supporting_entry_ids: [],
    first_seen_at: 0,
    last_updated_at: 0,
  };
}

// A single lowercase ASCII letter; words are built from these so the
// canonical (normalized) key is just the lowercase words joined by spaces.
const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");

const wordArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...LOWER), { minLength: 1, maxLength: 6 })
  .map((chars) => chars.join(""));

// 1..3 words form a name; joined by a single space this is the normalized key.
const wordsArb: fc.Arbitrary<string[]> = fc.array(wordArb, {
  minLength: 1,
  maxLength: 3,
});

// Whitespace runs that all collapse to a single space (or vanish) under
// normalization: surrounding whitespace may be empty, internal separators must
// be non-empty so word boundaries survive.
const WS = [" ", "\t", "\n", "\r", "\f", "\u000b"] as const;
const optionalWsArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...WS), { minLength: 0, maxLength: 3 })
  .map((ws) => ws.join(""));
const separatorWsArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...WS), { minLength: 1, maxLength: 3 })
  .map((ws) => ws.join(""));

/** Randomize the letter case of a word (normalization lowercases it back). */
function caseVariantArb(word: string): fc.Arbitrary<string> {
  return fc
    .tuple(...[...word].map(() => fc.boolean()))
    .map((ups) =>
      [...word]
        .map((ch, i) => (ups[i] ? ch.toUpperCase() : ch.toLowerCase()))
        .join(""),
    );
}

/**
 * Render a cosmetic variant of the name given by `words`: random surrounding
 * whitespace, random internal whitespace runs, and random per-letter case. By
 * construction `normalizePersonKey(rendered) === words.join(" ")`.
 */
function renderArb(words: string[]): fc.Arbitrary<string> {
  return fc
    .record({
      cased: fc.tuple(...words.map((w) => caseVariantArb(w))),
      lead: optionalWsArb,
      trail: optionalWsArb,
      seps: fc.array(separatorWsArb, {
        minLength: words.length - 1,
        maxLength: words.length - 1,
      }),
    })
    .map(({ cased, lead, trail, seps }) => {
      let rendered = lead + cased[0];
      for (let i = 1; i < cased.length; i++) {
        rendered += seps[i - 1] + cased[i];
      }
      return rendered + trail;
    });
}

interface Person {
  key: string; // normalized canonical key
  rendered: string; // a cosmetic variant normalizing to `key`
}

const personArb: fc.Arbitrary<Person> = wordsArb.chain((words) =>
  renderArb(words).map((rendered) => ({ key: words.join(" "), rendered })),
);

// An existing record set with pairwise-distinct normalized keys (no
// pre-existing duplicate person_key), with stable relation ids.
const existingSetArb: fc.Arbitrary<RelationalMemory[]> = fc
  .uniqueArray(personArb, {
    minLength: 0,
    maxLength: 6,
    selector: (p) => p.key,
  })
  .map((persons) => persons.map((p, i) => makeRecord(p.key, `rel-${i}`)));

interface Scenario {
  existing: RelationalMemory[];
  query: string; // the (possibly variant) name being resolved
}

/**
 * A resolution scenario: an existing set plus a query name that is EITHER a
 * cosmetic variant of one existing record's key (forcing the "update" branch)
 * OR a freshly generated name (usually, but not necessarily, novel). The test
 * body recomputes the expected outcome from normalized keys, so both branches
 * are validated regardless of which kind was drawn.
 */
const scenarioArb: fc.Arbitrary<Scenario> = existingSetArb.chain((existing) => {
  const novel = personArb.map((p) => p.rendered);
  if (existing.length === 0) {
    return novel.map((query) => ({ existing, query }));
  }
  const existingVariant = fc
    .constantFrom(...existing)
    .chain((record) => renderArb(record.person_key.split(" ")));
  return fc
    .oneof(existingVariant, novel)
    .map((query) => ({ existing, query }));
});

describe("Property 6: Relational memory create-or-update is exclusive by normalized name", () => {
  it("resolve returns update iff a normalized match exists, citing that record", () => {
    fc.assert(
      fc.property(scenarioArb, ({ existing, query }) => {
        const queryKey = normalizePersonKey(query);
        const match = existing.find(
          (r) => normalizePersonKey(r.person_key) === queryKey,
        );

        const result = resolve(query, existing);

        if (match) {
          // (a) A normalized match exists -> update the matching record.
          expect(result.action).toBe("update");
          expect(
            result.action === "update" ? result.relation_id : undefined,
          ).toBe(match.relation_id);
        } else {
          // (a) No normalized match -> create.
          expect(result.action).toBe("create");
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("apply never yields duplicate normalized person_keys", () => {
    fc.assert(
      fc.property(scenarioArb, ({ existing, query }) => {
        const input: ApplyInput = {
          name: query,
          relation_id: "rel-new",
          at: 1000,
        };

        const next = apply(input, existing, "user-1");

        // (b) The resulting set's normalized person_keys are all distinct.
        const keys = next.map((r) => normalizePersonKey(r.person_key));
        expect(new Set(keys).size).toBe(keys.length);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("apply leaves the count unchanged for a known name and grows it by one for a novel name", () => {
    fc.assert(
      fc.property(scenarioArb, ({ existing, query }) => {
        const queryKey = normalizePersonKey(query);
        const isKnown = existing.some(
          (r) => normalizePersonKey(r.person_key) === queryKey,
        );

        const input: ApplyInput = {
          name: query,
          relation_id: "rel-new",
          at: 2000,
        };
        const next = apply(input, existing, "user-1");

        if (isKnown) {
          // (c) Updating a matching person does not change the record count.
          expect(next.length).toBe(existing.length);
        } else {
          // (c) A novel person creates exactly one new record.
          expect(next.length).toBe(existing.length + 1);
        }

        // The queried person is always present afterward.
        expect(
          next.some((r) => normalizePersonKey(r.person_key) === queryKey),
        ).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
