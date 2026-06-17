import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { MANIFEST, type WebAppManifest } from "../src/client/app-shell";

/**
 * Web app manifest installability smoke test (Task 21.1, R12.2).
 *
 * Mirror "SHALL provide a web application manifest that allows the User to add
 * Mirror to the device home screen" (R12.2). These deterministic example tests
 * assert the installability fields a browser needs for "add to home screen"
 * are present and well-formed on both the static asset
 * (`public/manifest.webmanifest`) and its in-code mirror ({@link MANIFEST}),
 * and that the two stay in sync.
 *
 * Reading the JSON asset from disk is acceptable in a smoke test; the path is
 * resolved relative to this file so it works regardless of the Vitest cwd.
 */

// Resolve the static asset relative to this test file (robust to cwd).
const MANIFEST_PATH = fileURLToPath(
  new URL("../public/manifest.webmanifest", import.meta.url),
);

const ASSET: WebAppManifest = JSON.parse(
  readFileSync(MANIFEST_PATH, "utf8"),
) as WebAppManifest;

/** Display modes a browser treats as installable / standalone-capable. */
const INSTALLABLE_DISPLAY_MODES = new Set([
  "standalone",
  "fullscreen",
  "minimal-ui",
]);

/** Parse a `"WxH"` manifest sizes token into a [width, height] pair. */
function parseSize(sizes: string): [number, number] | null {
  const match = /^(\d+)x(\d+)$/.exec(sizes.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

/** True when the icon list contains a `square` icon of the given edge length. */
function hasSquareIcon(
  icons: WebAppManifest["icons"],
  edge: number,
  type: string,
): boolean {
  return icons.some((icon) => {
    const size = parseSize(icon.sizes);
    return (
      size !== null &&
      size[0] === edge &&
      size[1] === edge &&
      icon.type === type
    );
  });
}

// Run the same installability assertions against both the on-disk asset and
// the in-code mirror, so neither can drift out of installable shape.
describe.each([
  ["static asset (public/manifest.webmanifest)", ASSET],
  ["in-code MANIFEST", MANIFEST],
] as const)("manifest installability — %s", (_label, manifest) => {
  it("declares a non-empty name and short_name", () => {
    expect(typeof manifest.name).toBe("string");
    expect(manifest.name.length).toBeGreaterThan(0);
    expect(typeof manifest.short_name).toBe("string");
    expect(manifest.short_name.length).toBeGreaterThan(0);
  });

  it("declares a start_url and scope", () => {
    expect(typeof manifest.start_url).toBe("string");
    expect(manifest.start_url.length).toBeGreaterThan(0);
    expect(typeof manifest.scope).toBe("string");
    expect(manifest.scope.length).toBeGreaterThan(0);
  });

  it("uses an installable display mode", () => {
    expect(INSTALLABLE_DISPLAY_MODES.has(manifest.display)).toBe(true);
  });

  it("provides a 192x192 png icon", () => {
    expect(hasSquareIcon(manifest.icons, 192, "image/png")).toBe(true);
  });

  it("provides a 512x512 png icon", () => {
    expect(hasSquareIcon(manifest.icons, 512, "image/png")).toBe(true);
  });

  it("has well-formed icon entries (src, parseable sizes, type)", () => {
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      expect(typeof icon.src).toBe("string");
      expect(icon.src.length).toBeGreaterThan(0);
      expect(parseSize(icon.sizes)).not.toBeNull();
      expect(typeof icon.type).toBe("string");
      expect(icon.type.length).toBeGreaterThan(0);
    }
  });
});

describe("manifest in-code mirror stays in sync with the JSON asset", () => {
  it("deep-equals the parsed static asset on every installability field", () => {
    expect(MANIFEST).toEqual(ASSET);
  });
});
