import { describe, it, expect } from "vitest";
import { parse } from "./timestamp-parser";

describe("TimestampParser.parse (R14.12)", () => {
  it("returns null for missing input", () => {
    expect(parse(null)).toBeNull();
    expect(parse(undefined)).toBeNull();
    expect(parse("")).toBeNull();
    expect(parse("   \t\n ")).toBeNull();
  });

  it("returns null for unparseable strings", () => {
    expect(parse("not a date")).toBeNull();
    expect(parse("yesterday-ish")).toBeNull();
    expect(parse("2021-13-45T99:99:99Z")).toBeNull();
  });

  it("parses ISO 8601 date-time strings", () => {
    expect(parse("1970-01-01T00:00:00.000Z")).toBe(0);
    expect(parse("2021-01-01T00:00:00.000Z")).toBe(Date.UTC(2021, 0, 1));
  });

  it("treats a numeric number below the threshold as epoch seconds", () => {
    // 1_700_000_000s -> milliseconds
    expect(parse(1_700_000_000)).toBe(1_700_000_000 * 1000);
    expect(parse(0)).toBe(0);
  });

  it("treats a large numeric number as epoch milliseconds", () => {
    expect(parse(1_700_000_000_000)).toBe(1_700_000_000_000);
  });

  it("parses bare numeric strings as epoch values, not calendar years", () => {
    expect(parse("1700000000")).toBe(1_700_000_000 * 1000);
    expect(parse("1700000000000")).toBe(1_700_000_000_000);
  });

  it("truncates fractional epoch values to whole milliseconds", () => {
    expect(parse("1700000000.5")).toBe(Math.trunc(1_700_000_000.5 * 1000));
    expect(parse(1_700_000_000_000.9)).toBe(1_700_000_000_000);
  });

  it("returns null for non-finite numbers", () => {
    expect(parse(Number.NaN)).toBeNull();
    expect(parse(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parse(Number.NEGATIVE_INFINITY)).toBeNull();
  });

  it("is deterministic for identical input", () => {
    const a = parse("2022-06-15T12:00:00Z");
    const b = parse("2022-06-15T12:00:00Z");
    expect(a).toBe(b);
  });
});
