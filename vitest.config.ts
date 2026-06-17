import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

/**
 * Vitest configuration for Mirror (life-emotion-companion).
 *
 * The deterministic pure modules under `src/` are property-tested with
 * fast-check on the Vitest runner. `vitest.setup.ts` configures fast-check's
 * global default of `numRuns: 100` so every property runs at least 100 random
 * iterations without per-test boilerplate.
 *
 * Tests live next to sources as `*.test.ts` and under `tests/`.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
    },
  },
});
