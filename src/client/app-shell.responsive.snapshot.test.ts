/**
 * Responsive-layout snapshot tests for the app shell (R12.1).
 *
 * Mirror "SHALL present a responsive interface from a single codebase that
 * renders usably on desktop and mobile browser viewport widths" (R12.1). The
 * single-codebase responsive mechanism lives in two exported surfaces of
 * `app-shell.ts`:
 *
 *  - {@link renderAppShell} builds the responsive shell structure (the
 *    `mirror-shell` / `mirror-nav` / `mirror-main` regions plus nav links).
 *  - {@link APP_SHELL_CSS} carries the breakpoints (mobile-first bottom bar at
 *    base, `@media (min-width: 600px)` and `@media (min-width: 900px)` for
 *    tablet padding and the desktop side rail) that make that one structure
 *    render usably across viewport widths.
 *
 * These snapshots lock both surfaces so a regression that removes or reshapes
 * the responsive mechanism is caught. The focused assertions alongside the
 * snapshots document the snapshot's intent and fail with a meaningful message
 * if the breakpoints or the shell regions are removed.
 *
 * The module touches no DOM globals — {@link renderAppShell} only assigns to a
 * structural container's `innerHTML` — so the shell is rendered here into a
 * minimal `{ innerHTML: string }` stub, keeping the run deterministic and
 * environment-independent.
 *
 * Validates: Requirements 12.1
 */

import { describe, it, expect } from "vitest";
import {
  renderAppShell,
  APP_SHELL_CSS,
  DEFAULT_NAV_ITEMS,
  type ShellContainer,
} from "@/client/app-shell";

/**
 * A minimal structural container satisfying {@link ShellContainer}: just a
 * writable `innerHTML` sink, with no DOM dependency. Deterministic by
 * construction (no globals, no I/O).
 */
function stubContainer(): ShellContainer {
  return { innerHTML: "" };
}

describe("app shell responsive layout (R12.1)", () => {
  it("renders a stable responsive shell structure (nav + main regions)", () => {
    const container = renderAppShell(stubContainer(), { activeId: "today" });

    // Document the snapshot's intent: the responsive regions APP_SHELL_CSS lays
    // out must be present. If the shell stops emitting these, the failure here
    // (not just the snapshot diff) explains what responsive contract broke.
    expect(container.innerHTML).toContain('class="mirror-shell"');
    expect(container.innerHTML).toContain('class="mirror-nav"');
    expect(container.innerHTML).toContain('class="mirror-main"');
    // Every default destination is rendered as a nav link, and the active one
    // is marked for assistive tech.
    for (const item of DEFAULT_NAV_ITEMS) {
      expect(container.innerHTML).toContain(`data-nav-id="${item.id}"`);
    }
    expect(container.innerHTML).toContain('aria-current="page"');

    // Lock the full responsive shell markup (nav + main regions, nav classes).
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("ships the responsive breakpoints in the single-codebase stylesheet", () => {
    // The mechanism delivering R12.1 from a single codebase: a mobile-first
    // base layout plus min-width media queries that promote the bottom nav bar
    // to a desktop side rail. Assert the breakpoints exist so removing the
    // responsive mechanism produces a clear failure.
    expect(APP_SHELL_CSS).toContain("@media (min-width: 600px)");
    expect(APP_SHELL_CSS).toContain("@media (min-width: 900px)");
    // The base (mobile-first) layout and the regions the breakpoints reshape.
    expect(APP_SHELL_CSS).toContain(".mirror-shell");
    expect(APP_SHELL_CSS).toContain(".mirror-nav");
    expect(APP_SHELL_CSS).toContain(".mirror-main");

    // Lock the full stylesheet so any change to the responsive breakpoints or
    // layout rules is surfaced as a reviewable diff.
    expect(APP_SHELL_CSS).toMatchSnapshot();
  });
});
