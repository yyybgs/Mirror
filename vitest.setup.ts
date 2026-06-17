import fc from "fast-check";

/**
 * Global test setup for Mirror property-based tests.
 *
 * Establishes the project-wide default of 100 random iterations per property
 * (`numRuns: 100`) so individual property tests need not repeat it. Individual
 * tests may still override `numRuns` locally when a property warrants more
 * exhaustive sampling.
 */
fc.configureGlobal({ numRuns: 100 });
