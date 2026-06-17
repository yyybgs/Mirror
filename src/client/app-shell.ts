/**
 * App shell — the single-codebase, responsive client shell for Mirror
 * (R12.1, R12.2).
 *
 * Mirror "SHALL present a responsive interface from a single codebase that
 * renders usably on desktop and mobile browser viewport widths" (R12.1) and
 * "SHALL provide a web application manifest that allows the User to add Mirror
 * to the device home screen" (R12.2). This module is the framework-light
 * (vanilla TypeScript) realization of both: it owns the responsive layout CSS,
 * an in-code mirror of the web app manifest, and a pure DOM-building function
 * that lays out the navigation and main content region of the shell.
 *
 * Three things are exported:
 *
 *  - {@link MANIFEST} — an in-code object mirroring the fields of
 *    `public/manifest.webmanifest`. Keeping the installability fields available
 *    as a value (rather than only as a static asset) lets the manifest smoke
 *    test validate them without file I/O (R12.2).
 *
 *  - {@link APP_SHELL_CSS} — the responsive stylesheet as a string. It uses a
 *    flexible (fl/min/max) layout plus media queries so the shell renders
 *    usably across desktop and mobile viewport widths from one codebase
 *    (R12.1): a side navigation on wide viewports collapses to a top/bottom bar
 *    on narrow ones, and content is width-constrained for readability.
 *
 *  - {@link renderAppShell} — builds the navigation and a main content region
 *    into a minimal structural container. DOM usage is intentionally minimal
 *    and typed structurally (see {@link ShellContainer}) so the module
 *    type-checks without depending on the DOM lib being present.
 *
 * The module performs no I/O and no LLM calls. {@link renderAppShell} only
 * assigns markup to the container it is given, so it is straightforward to
 * exercise in tests with a tiny stub container.
 */

/**
 * A single icon entry of the web app manifest.
 */
export interface ManifestIcon {
  /** Path to the icon asset, e.g. `"/icons/icon-192.png"`. */
  readonly src: string;
  /** Whitespace-separated `WxH` sizes string, e.g. `"192x192"`. */
  readonly sizes: string;
  /** MIME type of the icon, e.g. `"image/png"`. */
  readonly type: string;
  /** Icon purpose, e.g. `"any"` or `"maskable"`. */
  readonly purpose: string;
}

/**
 * The subset of web app manifest fields Mirror declares for installability
 * (R12.2). Mirrors `public/manifest.webmanifest`.
 */
export interface WebAppManifest {
  readonly name: string;
  readonly short_name: string;
  readonly description: string;
  readonly start_url: string;
  readonly scope: string;
  readonly display: string;
  readonly orientation: string;
  readonly background_color: string;
  readonly theme_color: string;
  readonly icons: readonly ManifestIcon[];
}

/**
 * In-code mirror of `public/manifest.webmanifest`.
 *
 * These are the installability fields that let the User add Mirror to the
 * device home screen (R12.2). Exposing them as a value lets the manifest smoke
 * test assert on them directly, without reading the static asset from disk.
 * Keep this in sync with `public/manifest.webmanifest`.
 */
export const MANIFEST: WebAppManifest = {
  name: "Mirror",
  short_name: "Mirror",
  description:
    "A personal life and emotional self-awareness companion. Record everyday events and feelings; Mirror remembers and gently reflects your own recurring patterns back to you.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "any",
  background_color: "#0f1115",
  theme_color: "#5b7cfa",
  icons: [
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    {
      src: "/icons/icon-512-maskable.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
};

/**
 * The responsive stylesheet for the app shell (R12.1).
 *
 * The layout is driven by a flexible column/row arrangement plus media queries
 * keyed off viewport width, so a single codebase renders usably on both desktop
 * and mobile:
 *
 *  - On wide (desktop) viewports the navigation is a fixed-width vertical rail
 *    beside a flexible, width-capped content column for comfortable reading.
 *  - On narrow (mobile) viewports the navigation collapses to a horizontal bar
 *    pinned to the bottom of the screen (thumb-reachable), and the content
 *    column spans the full width with mobile-appropriate padding.
 *
 * Lengths use relative/intrinsic units (rem, %, min/max, fr-like flex) rather
 * than fixed pixels for the content area so text reflows rather than clipping.
 */
export const APP_SHELL_CSS = `
:root {
  --mirror-bg: #0f1115;
  --mirror-surface: #171a21;
  --mirror-accent: #5b7cfa;
  --mirror-text: #e8eaed;
  --mirror-muted: #9aa0aa;
  --mirror-nav-size: 14rem;
  color-scheme: dark;
}

* { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background: var(--mirror-bg);
  color: var(--mirror-text);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
}

.mirror-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  width: 100%;
}

.mirror-nav {
  display: flex;
  gap: 0.25rem;
  background: var(--mirror-surface);
  padding: 0.5rem;
}

.mirror-nav__brand {
  font-weight: 700;
  letter-spacing: 0.02em;
  padding: 0.5rem 0.75rem;
  color: var(--mirror-accent);
}

.mirror-nav__link {
  display: block;
  padding: 0.6rem 0.75rem;
  border-radius: 0.5rem;
  color: var(--mirror-muted);
  text-decoration: none;
  text-align: center;
  flex: 1 1 auto;
}

.mirror-nav__link:hover,
.mirror-nav__link[aria-current="page"] {
  background: rgba(91, 124, 250, 0.16);
  color: var(--mirror-text);
}

.mirror-main {
  flex: 1 1 auto;
  width: 100%;
  max-width: 48rem;
  margin: 0 auto;
  padding: 1rem 1rem 5rem;
}

/* Mobile-first base: navigation pinned to the bottom as a horizontal bar. */
.mirror-nav {
  position: fixed;
  inset: auto 0 0 0;
  flex-direction: row;
  justify-content: space-around;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}
.mirror-nav__brand { display: none; }

/* Tablet and up: a little breathing room. */
@media (min-width: 600px) {
  .mirror-main { padding: 1.5rem 1.5rem 6rem; }
}

/* Desktop: navigation becomes a side rail beside the content column. */
@media (min-width: 900px) {
  .mirror-shell { flex-direction: row; }
  .mirror-nav {
    position: sticky;
    top: 0;
    inset: auto;
    height: 100vh;
    flex-direction: column;
    justify-content: flex-start;
    width: var(--mirror-nav-size);
    flex: 0 0 var(--mirror-nav-size);
    border-top: none;
    border-right: 1px solid rgba(255, 255, 255, 0.06);
  }
  .mirror-nav__brand { display: block; }
  .mirror-nav__link { text-align: left; flex: 0 0 auto; }
  .mirror-main { padding: 2rem 2.5rem; }
}
`.trim();

/**
 * The minimal structural surface {@link renderAppShell} needs from its target
 * container. Declared locally (rather than relying on `HTMLElement`) so the
 * module type-checks regardless of whether the DOM lib is configured. Any
 * object exposing a writable `innerHTML` string — including a real DOM element
 * — satisfies this contract.
 */
export interface ShellContainer {
  /** Markup sink: assigning replaces the container's rendered content. */
  innerHTML: string;
}

/**
 * A single navigation destination rendered into the shell's nav region.
 */
export interface NavItem {
  /** Stable identifier / route id, e.g. `"timeline"`. */
  readonly id: string;
  /** Human-readable label shown in the nav, e.g. `"Timeline"`. */
  readonly label: string;
  /** Href the link points to, e.g. `"#/timeline"`. */
  readonly href: string;
}

/**
 * Options for {@link renderAppShell}.
 */
export interface RenderAppShellOptions {
  /** Brand text shown in the side rail. Defaults to the manifest name. */
  readonly brand?: string;
  /** Navigation destinations. Defaults to {@link DEFAULT_NAV_ITEMS}. */
  readonly navItems?: readonly NavItem[];
  /** The id of the currently active nav item, marked `aria-current`. */
  readonly activeId?: string;
  /** Initial markup for the main content region. */
  readonly mainContent?: string;
}

/**
 * The default navigation destinations for the MVP shell.
 */
export const DEFAULT_NAV_ITEMS: readonly NavItem[] = [
  { id: "today", label: "Today", href: "#/today" },
  { id: "timeline", label: "Timeline", href: "#/timeline" },
  { id: "insights", label: "Insights", href: "#/insights" },
  { id: "settings", label: "Settings", href: "#/settings" },
];

/**
 * Render the responsive app shell — a navigation region plus a main content
 * region — into a minimal structural container (R12.1).
 *
 * The function builds the markup as a string and assigns it to the container's
 * `innerHTML`. It does not touch any DOM globals, so it runs anywhere a
 * {@link ShellContainer} is supplied (a real element, or a test stub). The
 * produced structure carries the `mirror-shell`, `mirror-nav`, and
 * `mirror-main` classes that {@link APP_SHELL_CSS} lays out responsively, and
 * the active nav item (if any) is marked with `aria-current="page"`.
 *
 * Returns the same container for convenient chaining. The input options object
 * is never mutated.
 */
export function renderAppShell(
  container: ShellContainer,
  options: RenderAppShellOptions = {},
): ShellContainer {
  const brand = options.brand ?? MANIFEST.name;
  const navItems = options.navItems ?? DEFAULT_NAV_ITEMS;
  const mainContent = options.mainContent ?? "";

  const links = navItems
    .map((item) => {
      const current = item.id === options.activeId ? ' aria-current="page"' : "";
      return `<a class="mirror-nav__link" href="${escapeHtml(item.href)}" data-nav-id="${escapeHtml(
        item.id,
      )}"${current}>${escapeHtml(item.label)}</a>`;
    })
    .join("");

  container.innerHTML = [
    '<div class="mirror-shell">',
    '<nav class="mirror-nav" aria-label="Primary">',
    `<span class="mirror-nav__brand">${escapeHtml(brand)}</span>`,
    links,
    "</nav>",
    '<main class="mirror-main" id="mirror-main">',
    mainContent,
    "</main>",
    "</div>",
  ].join("");

  return container;
}

/**
 * Escape a string for safe interpolation into HTML attribute and text contexts.
 * Pure and deterministic.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
