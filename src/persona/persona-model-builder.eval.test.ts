/**
 * Eval / integration tests for the PersonaModelBuilder's inferred CONTENT and
 * its own-records-only derivation (R16.1, R16.2).
 *
 * These are DETERMINISTIC, curated example/integration tests (regular Vitest,
 * NOT property tests). A single curated MULTI-USER record set is assembled —
 * the target User's records interleaved with a foreign user's records that
 * carry deliberately distinctive themes, emotion labels, and people. The eval
 * builds the Persona_Model for each user in turn (via `describe.each`) and
 * asserts:
 *
 *   - the model is derived ONLY from the target user's own records — no foreign
 *     theme, emotion tendency, person, or record id ever leaks in (R16.2);
 *   - the inferred content reflects the curated patterns: themes recurring across
 *     the user's own records surface, recurring own emotion labels surface as
 *     tendencies, the user's own people surface, and carried-forward profile
 *     signals are preserved (R16.1);
 *   - LLM-derived enrichment (values/communication style), injected behind the
 *     gateway, is preserved and de-duplicated (R16.1).
 *
 * Validates: Requirements 16.1, 16.2.
 */

import { describe, expect, it } from "vitest";
import { build, type PersonaEnrichment } from "./persona-model-builder";
import type {
  EmotionalEvent,
  ImportBatch,
  Insight,
  MemorySnapshot,
  RelationalMemory,
  Settings,
  UserProfile,
} from "@/types/index";

// ---------------------------------------------------------------------------
// Curated multi-user fixtures
// ---------------------------------------------------------------------------

const SELF = "u-self";
const FOREIGN = "u-foreign";

function makeSettings(user_id: string): Settings {
  return {
    user_id,
    proactive_care_enabled: true,
    inactivity_threshold_hours: 24,
    care_frequency_limit: 3,
    emotion_trigger_conditions: [],
    minimum_grounding_threshold: 1,
    retrieval_limit: 20,
  };
}

function event(
  id: string,
  user_id: string,
  label: string,
  themes: string[],
  recorded_at: number,
): EmotionalEvent {
  return {
    event_id: id,
    entry_id: `entry-${id}`,
    user_id,
    emotion: { label, valence: 0, themes },
    provenance: "text",
    recorded_at,
  };
}

function relation(
  id: string,
  user_id: string,
  display_name: string,
  themes: string[],
): RelationalMemory {
  return {
    relation_id: id,
    user_id,
    person_key: display_name.toLowerCase(),
    display_name,
    themes,
    supporting_entry_ids: [],
    first_seen_at: 0,
    last_updated_at: 100,
  };
}

function insight(id: string, user_id: string): Insight {
  return {
    insight_id: id,
    user_id,
    description: "a gentle observation",
    supporting_record_ids: [],
    pattern_key: "work",
    generated_at: 50,
    user_response: "none",
  };
}

function batch(id: string, user_id: string): ImportBatch {
  return {
    batch_id: id,
    user_id,
    format: "txt",
    imported_count: 1,
    skipped_count: 0,
    derived_event_ids: [],
    derived_relation_ids: [],
    created_at: 25,
  };
}

const SELF_PROFILE: UserProfile = {
  user_id: SELF,
  recurring_themes: ["resilience"],
  emotional_tendencies: ["hopeful"],
  named_people: ["Dad"],
  updated_at: 10,
};

/**
 * One curated snapshot holding BOTH users' records. The target user is selected
 * per-case via `settings.user_id`. Foreign records carry distinctive signals so
 * any leak would be unmistakable.
 */
function curatedSnapshot(targetUserId: string): MemorySnapshot {
  return {
    profile: SELF_PROFILE, // belongs to SELF; ignored when target is FOREIGN
    entries: [],
    imageAttachments: [],
    emotionalEvents: [
      // SELF: "work" recurs across 3 events; label "anxious" recurs across 3.
      event("ev-self-1", SELF, "anxious", ["work", "boundaries"], 100),
      event("ev-self-2", SELF, "anxious", ["work", "growth"], 200),
      event("ev-self-3", SELF, "anxious", ["work"], 300),
      // FOREIGN: "skydiving" recurs across 3 events; label "ecstatic" recurs.
      event("ev-for-1", FOREIGN, "ecstatic", ["skydiving"], 400),
      event("ev-for-2", FOREIGN, "ecstatic", ["skydiving"], 500),
      event("ev-for-3", FOREIGN, "ecstatic", ["skydiving"], 600),
    ],
    relationalMemories: [
      relation("rel-self-1", SELF, "Sam", ["work", "support"]),
      relation("rel-self-2", SELF, "Mom", ["family"]),
      relation("rel-for-1", FOREIGN, "Stranger", ["skydiving"]),
    ],
    insights: [insight("in-self-1", SELF), insight("in-for-1", FOREIGN)],
    importBatches: [batch("ib-self-1", SELF), batch("ib-for-1", FOREIGN)],
    taskPlans: [],
    auditRecords: [],
    personaModel: null,
    reflections: [],
    reflectiveSuggestions: [],
    settings: makeSettings(targetUserId),
  };
}

// The own-id namespace per user (for the leak check on source_record_ids).
const SELF_IDS = [
  "ev-self-1",
  "ev-self-2",
  "ev-self-3",
  "rel-self-1",
  "rel-self-2",
  "in-self-1",
  "ib-self-1",
].sort();
const FOREIGN_IDS = [
  "ev-for-1",
  "ev-for-2",
  "ev-for-3",
  "rel-for-1",
  "in-for-1",
  "ib-for-1",
].sort();

interface PersonaEvalCase {
  name: string;
  target: string;
  enrichment: PersonaEnrichment;
  expectOwnIds: string[];
  expectForeignIds: string[];
  expectTheme: string; // the target's recurring theme
  notTheme: string; // the OTHER user's recurring theme (must not leak)
  expectTendency: string; // the target's recurring emotion label
  notTendency: string;
  expectPerson: string;
  notPerson: string;
}

const PERSONA_CASES: readonly PersonaEvalCase[] = [
  {
    name: "target = self: persona reflects only self's records",
    target: SELF,
    enrichment: {
      values_priorities: ["honesty", "honesty", "family"],
      communication_style: ["direct", "warm"],
    },
    expectOwnIds: SELF_IDS,
    expectForeignIds: FOREIGN_IDS,
    expectTheme: "work",
    notTheme: "skydiving",
    expectTendency: "anxious",
    notTendency: "ecstatic",
    expectPerson: "Sam",
    notPerson: "Stranger",
  },
  {
    name: "target = foreign: persona reflects only foreign's records",
    target: FOREIGN,
    enrichment: { values_priorities: ["adventure"], communication_style: ["bold"] },
    expectOwnIds: FOREIGN_IDS,
    expectForeignIds: SELF_IDS,
    expectTheme: "skydiving",
    notTheme: "work",
    expectTendency: "ecstatic",
    notTendency: "anxious",
    expectPerson: "Stranger",
    notPerson: "Sam",
  },
];

// ---------------------------------------------------------------------------
// R16.1 / R16.2 — persona content & own-records-only derivation
// ---------------------------------------------------------------------------

describe("PersonaModelBuilder content eval (R16.1, R16.2)", () => {
  describe.each(PERSONA_CASES)("$name", (evalCase) => {
    const persona = build(curatedSnapshot(evalCase.target), evalCase.enrichment);

    it("derives source_record_ids ONLY from the target user's own records (no leak) (R16.2)", () => {
      expect(persona.user_id).toBe(evalCase.target);
      expect(persona.source_record_ids).toEqual(evalCase.expectOwnIds);
      for (const foreignId of evalCase.expectForeignIds) {
        expect(persona.source_record_ids).not.toContain(foreignId);
      }
    });

    it("infers recurring themes from own records and lets no foreign theme leak (R16.1, R16.2)", () => {
      expect(persona.recurring_themes).toContain(evalCase.expectTheme);
      expect(persona.recurring_themes).not.toContain(evalCase.notTheme);
    });

    it("infers emotional tendencies from own records and lets no foreign tendency leak (R16.1, R16.2)", () => {
      expect(persona.emotional_tendencies).toContain(evalCase.expectTendency);
      expect(persona.emotional_tendencies).not.toContain(evalCase.notTendency);
    });

    it("infers important people from own relations and lets no foreign person leak (R16.1, R16.2)", () => {
      expect(persona.important_people).toContain(evalCase.expectPerson);
      expect(persona.important_people).not.toContain(evalCase.notPerson);
    });

    it("preserves injected (LLM-derived) enrichment, de-duplicated (R16.1)", () => {
      const expectedValues = [...new Set(evalCase.enrichment.values_priorities ?? [])];
      const expectedStyle = [...new Set(evalCase.enrichment.communication_style ?? [])];
      expect(persona.values_priorities).toEqual(expectedValues);
      expect(persona.communication_style).toEqual(expectedStyle);
    });
  });

  it("carries forward the target user's own profile signals; ignores a foreign-owned profile (R16.1, R16.2)", () => {
    // SELF_PROFILE belongs to SELF. When target = SELF, its signals carry forward.
    const selfPersona = build(curatedSnapshot(SELF));
    expect(selfPersona.recurring_themes).toContain("resilience");
    expect(selfPersona.emotional_tendencies).toContain("hopeful");
    expect(selfPersona.important_people).toContain("Dad");

    // When target = FOREIGN, the SELF-owned profile must NOT contribute (R16.2).
    const foreignPersona = build(curatedSnapshot(FOREIGN));
    expect(foreignPersona.recurring_themes).not.toContain("resilience");
    expect(foreignPersona.emotional_tendencies).not.toContain("hopeful");
    expect(foreignPersona.important_people).not.toContain("Dad");
  });
});
