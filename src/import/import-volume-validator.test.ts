import { describe, expect, it } from "vitest";
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_MESSAGES,
  validate,
} from "./import-volume-validator.js";

describe("ImportVolumeValidator.validate (R14.6)", () => {
  it("exposes the documented caps", () => {
    expect(MAX_IMPORT_MESSAGES).toBe(10000);
    expect(MAX_IMPORT_BYTES).toBe(25 * 1024 * 1024);
  });

  it("accepts an import within both caps", () => {
    expect(validate(0, 0)).toEqual({ ok: true });
    expect(validate(5000, 1024)).toEqual({ ok: true });
  });

  it("accepts inputs exactly at both caps (inclusive bounds)", () => {
    expect(validate(MAX_IMPORT_MESSAGES, MAX_IMPORT_BYTES)).toEqual({
      ok: true,
    });
  });

  it("rejects one over the message cap with only too_many_messages", () => {
    const result = validate(MAX_IMPORT_MESSAGES + 1, 0);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons).toEqual(["too_many_messages"]);
    expect(result.message).toContain("10000 messages");
    expect(result.message).toContain("25MB");
  });

  it("rejects one over the size cap with only too_large", () => {
    const result = validate(0, MAX_IMPORT_BYTES + 1);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons).toEqual(["too_large"]);
    expect(result.message).toContain("10000 messages");
    expect(result.message).toContain("25MB");
  });

  it("enumerates both violations when both caps are exceeded", () => {
    const result = validate(MAX_IMPORT_MESSAGES + 1, MAX_IMPORT_BYTES + 1);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons).toEqual(["too_many_messages", "too_large"]);
    expect(result.message).toContain("10000 messages");
    expect(result.message).toContain("25MB");
  });

  it("is deterministic for the same inputs", () => {
    const a = validate(MAX_IMPORT_MESSAGES + 1, MAX_IMPORT_BYTES + 1);
    const b = validate(MAX_IMPORT_MESSAGES + 1, MAX_IMPORT_BYTES + 1);
    expect(a).toEqual(b);
  });
});
