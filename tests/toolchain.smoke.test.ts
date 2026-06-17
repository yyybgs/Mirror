import fc from "fast-check";
import { describe, expect, it } from "vitest";

/**
 * Toolchain smoke test for the Mirror project skeleton (Task 1.1).
 *
 * This does not test any product behavior. It only confirms that the test
 * runner (Vitest) and the property-testing library (fast-check) are installed
 * and wired together correctly — including the global `numRuns: 100` default
 * configured in `vitest.setup.ts` — so later property tests can be authored
 * against a working harness.
 */
describe("toolchain smoke", () => {
  it("runs a trivial Vitest assertion", () => {
    expect(1 + 1).toBe(2);
  });

  it("runs a fast-check property with the global numRuns default", () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => a + b === b + a),
    );
  });
});
