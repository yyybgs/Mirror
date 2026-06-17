import { describe, expect, it } from "vitest";

import {
  DEFAULT_NAV_ITEMS,
  renderAppShell,
  type ShellContainer,
} from "../src/client/app-shell";
import {
  acknowledge,
  DISCLOSURE_REACHABLE_FROM_ALL_VIEWS,
  DISCLOSURE_ROUTE,
  isReachable,
  mustShowDisclosure,
  NON_DIAGNOSTIC_DISCLOSURE,
  renderDisclosure,
  STORED_DATA_CATEGORIES,
  type DisclosureElement,
} from "../src/client/disclosure/disclosure-gate";
import type { DisclosureState } from "../src/types/index";

/**
 * Pre-first-Entry disclosure + reachability smoke test
 * (Task 21.2; R8.4, R10.1, R10.2, R13.10, R14.10, R15.15, R16.15).
 *
 * Two obligations are exercised with deterministic example assertions:
 *
 *  1. Before the User's first Entry, Mirror presents its disclosure and the
 *     gate blocks until the disclosure is acknowledged. The rendered disclosure
 *     must carry the non-diagnostic / non-clinical statement (R10.1) and the
 *     full enumeration of stored-data categories disclosed before the first
 *     Entry (R8.4), including Image_Attachments (R13.10), imported chat-record
 *     data (R14.10), Task_Plans / Audit_Records (R15.15), and
 *     Persona_Model / Reflections / Reflective_Suggestions (R16.15).
 *
 *  2. Every primary capability is reachable from the app shell navigation, and
 *     the disclosure stays reachable from all views at any time (R10.2). Once
 *     the disclosure is acknowledged the gated first-Entry content becomes
 *     reachable in the shell's main region.
 *
 * No DOM globals are used: the disclosure renders into a structural
 * `{ textContent }` stub and the app shell renders into a structural
 * `{ innerHTML }` stub; assertions run against the resulting strings.
 */

/** Minimal structural disclosure container (no DOM lib reliance). */
function makeDisclosureStub(): DisclosureElement & {
  attributes: Record<string, string>;
} {
  const attributes: Record<string, string> = {};
  return {
    textContent: null,
    attributes,
    setAttribute(name: string, value: string) {
      attributes[name] = value;
    },
  };
}

/** Minimal structural app-shell container (no DOM lib reliance). */
function makeShellStub(): ShellContainer {
  return { innerHTML: "" };
}

describe("pre-first-Entry disclosure gate (R8.4, R10.1)", () => {
  it("requires the disclosure on genuine first launch (no state yet)", () => {
    expect(mustShowDisclosure(undefined)).toBe(true);
  });

  it("requires the disclosure while acknowledgement is outstanding", () => {
    const unacknowledged: DisclosureState = {
      user_id: "user-1",
      categories_disclosed_before_first_entry: false,
    };
    expect(mustShowDisclosure(unacknowledged)).toBe(true);
  });

  it("blocks the first Entry until the gate is acknowledged, then clears it", () => {
    const before: DisclosureState = {
      user_id: "user-1",
      categories_disclosed_before_first_entry: false,
    };

    // Gate is closed before acknowledgement: the first Entry must not proceed.
    expect(mustShowDisclosure(before)).toBe(true);

    const after = acknowledge(before, 1_700_000_000_000);

    // Acknowledgement records both obligations and opens the gate.
    expect(after.non_diagnostic_disclosure_acknowledged_at).toBe(1_700_000_000_000);
    expect(after.categories_disclosed_before_first_entry).toBe(true);
    expect(mustShowDisclosure(after)).toBe(false);

    // Input state is not mutated.
    expect(before.categories_disclosed_before_first_entry).toBe(false);
    expect(before.non_diagnostic_disclosure_acknowledged_at).toBeUndefined();
  });

  it("renders a non-diagnostic / non-clinical statement with limitations (R10.1)", () => {
    const stub = makeDisclosureStub();
    const rendered = renderDisclosure(stub);

    const text = stub.textContent ?? "";
    // Non-clinical positioning + explicit limitations.
    expect(text).toContain("companionship and self-awareness tool");
    expect(text).toContain("not a substitute for professional");
    expect(text).toContain("does not provide diagnosis or clinical judgment");
    expect(rendered.statement).toBe(NON_DIAGNOSTIC_DISCLOSURE);

    // Presented with dialog semantics so it reads as a gate the User must pass.
    expect(stub.attributes.role).toBe("dialog");
    expect(stub.attributes["aria-modal"]).toBe("true");
  });

  it("discloses every stored-data category before the first Entry (R8.4)", () => {
    const stub = makeDisclosureStub();
    const rendered = renderDisclosure(stub);
    const text = stub.textContent ?? "";

    // Every enumerated category is rendered verbatim into the gate content.
    expect(rendered.categories).toEqual(STORED_DATA_CATEGORIES);
    for (const category of STORED_DATA_CATEGORIES) {
      expect(text).toContain(category);
    }

    // Per-subsystem disclosure obligations are each represented.
    const haystack = STORED_DATA_CATEGORIES.join("\n");
    expect(haystack).toContain("Image_Attachments"); // R13.10
    expect(haystack).toMatch(/imported chat-record/i); // R14.10
    expect(haystack).toContain("Task_Plans and Audit_Records"); // R15.15
    expect(haystack).toContain("Persona_Model, Reflections, and Reflective_Suggestions"); // R16.15
  });
});

describe("reachability from the app shell (R10.2)", () => {
  const EXPECTED_DESTINATIONS = ["today", "timeline", "insights", "settings"] as const;

  it("exposes every primary destination in the default navigation", () => {
    const navIds = DEFAULT_NAV_ITEMS.map((item) => item.id);
    for (const id of EXPECTED_DESTINATIONS) {
      expect(navIds).toContain(id);
    }
  });

  it("renders each navigation destination as a reachable link in the shell", () => {
    const shell = makeShellStub();
    renderAppShell(shell);

    for (const item of DEFAULT_NAV_ITEMS) {
      expect(shell.innerHTML).toContain(`href="${item.href}"`);
      expect(shell.innerHTML).toContain(`data-nav-id="${item.id}"`);
      expect(shell.innerHTML).toContain(item.label);
    }
  });

  it("keeps the disclosure reachable from all views at any time", () => {
    expect(DISCLOSURE_REACHABLE_FROM_ALL_VIEWS).toBe(true);
    expect(isReachable()).toBe(true);
    expect(DISCLOSURE_ROUTE).toBe("#/disclosure");

    // A persistent disclosure link can be wired into the shell navigation.
    const shell = makeShellStub();
    renderAppShell(shell, {
      navItems: [
        ...DEFAULT_NAV_ITEMS,
        { id: "disclosure", label: "About Mirror", href: DISCLOSURE_ROUTE },
      ],
    });
    expect(shell.innerHTML).toContain(`href="${DISCLOSURE_ROUTE}"`);
  });

  it("gates the first-Entry content until the disclosure is acknowledged", () => {
    const shell = makeShellStub();

    // Pre-acknowledgement: the shell's main region presents the disclosure gate.
    const gateStub = makeDisclosureStub();
    renderDisclosure(gateStub);
    renderAppShell(shell, { mainContent: gateStub.textContent ?? "" });
    expect(shell.innerHTML).toContain("not a substitute for professional");

    // Post-acknowledgement: the gated record-an-Entry content becomes reachable.
    const acked = acknowledge(
      { user_id: "user-1", categories_disclosed_before_first_entry: false },
      1_700_000_000_000,
    );
    expect(mustShowDisclosure(acked)).toBe(false);

    const recordContent = '<section id="record-entry">Record your first Entry</section>';
    renderAppShell(shell, { mainContent: recordContent });
    expect(shell.innerHTML).toContain("record-entry");
    expect(shell.innerHTML).toContain('id="mirror-main"');
  });
});
