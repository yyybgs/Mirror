// Feature: life-emotion-companion, Property 35: Import format detection and normalization round-trip to Unified_Message
//
// Property 35: For any list of chat records {sender, timestamp, type, content},
// when those records are serialized into a supported export string (JSON or
// CSV) using the adapter's canonical reversible representation, `detectFormat`
// recognizes the serialized format and `normalize` reconstructs one
// `UnifiedMessage` per record — in order — preserving each record's sender,
// content, message_type, and the parsed ORIGINAL timestamp. The serialization
// and parsing therefore round-trip through the Unified_Message model.
//
// Validates: Requirements 14.1

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { detectFormat, normalize, type ImportInput } from "./import-adapter";

/**
 * A single chat record prior to serialization. `timestamp` is constrained to an
 * integer so it survives both JSON (numeric, returned unchanged) and CSV
 * (integer string, re-parsed via `Number`) round-trips exactly. `type` is kept
 * non-blank so the adapter preserves it rather than substituting the default
 * "text" message type.
 */
interface ChatRecord {
  sender: string;
  timestamp: number;
  type: string;
  content: string;
}

/** Text with carriage returns removed (the CSV parser swallows lone `\r`). */
const crSafeText: fc.Arbitrary<string> = fc.string().map((s) => s.replace(/\r/g, ""));

/** Non-blank text (its trimmed form is non-empty) used for the `type` column. */
function nonBlank(text: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return text.filter((s) => s.trim() !== "");
}

/** Integer timestamps round-trip exactly through JSON and CSV serialization. */
const timestamp: fc.Arbitrary<number> = fc.integer();

/**
 * Records suitable for JSON: sender/content may be any string (JSON escaping is
 * lossless), `type` is non-blank so it is preserved verbatim.
 */
const jsonRecord: fc.Arbitrary<ChatRecord> = fc.record({
  sender: fc.string(),
  timestamp,
  type: nonBlank(fc.string()),
  content: fc.string(),
});

/**
 * Records suitable for CSV: every field avoids `\r`, the sender is non-blank so
 * no data row is ever entirely blank (such rows are skipped as trailing
 * newline artifacts), and `type` is non-blank so it is preserved verbatim.
 */
const csvRecord: fc.Arbitrary<ChatRecord> = fc.record({
  sender: nonBlank(crSafeText),
  timestamp,
  type: nonBlank(crSafeText),
  content: crSafeText,
});

/** Serialize records as the adapter's canonical JSON array representation. */
function toJson(records: ChatRecord[]): string {
  return JSON.stringify(
    records.map((r) => ({
      sender: r.sender,
      timestamp: r.timestamp,
      type: r.type,
      content: r.content,
    })),
  );
}

/** RFC-4180 quote a single CSV cell (always quoted; embedded quotes doubled). */
function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** Serialize records as the adapter's canonical CSV (header + one row each). */
function toCsv(records: ChatRecord[]): string {
  const header = ["sender", "timestamp", "type", "content"].map(csvCell).join(",");
  const rows = records.map((r) =>
    [csvCell(r.sender), csvCell(String(r.timestamp)), csvCell(r.type), csvCell(r.content)].join(","),
  );
  return [header, ...rows].join("\n");
}

/** Assert the normalized messages preserve every field of the source records. */
function expectRoundTrip(records: ChatRecord[], content: string, filename: string): void {
  const input: ImportInput = { filename, rawBytes: content.length, content };

  const detected = detectFormat(input);
  // detectFormat resolves to a supported format (asserted per-format by caller).
  expect(detected).not.toBeNull();

  const messages = normalize(input);
  expect(messages).toHaveLength(records.length);

  messages.forEach((msg, i) => {
    const source = records[i];
    expect(msg.sender).toBe(source.sender);
    expect(msg.content).toBe(source.content);
    expect(msg.message_type).toBe(source.type);
    expect(msg.original_timestamp).toBe(source.timestamp);
  });
}

describe("Property 35: Import format detection and normalization round-trip to Unified_Message", () => {
  it("JSON: detectFormat recognizes the export and normalize preserves every field", () => {
    fc.assert(
      fc.property(fc.array(jsonRecord, { minLength: 1, maxLength: 25 }), (records) => {
        const content = toJson(records);
        const input: ImportInput = { filename: "chat.json", rawBytes: content.length, content };
        expect(detectFormat(input)).toBe("json");
        expectRoundTrip(records, content, "chat.json");
      }),
      { numRuns: 100 },
    );
  });

  it("CSV: detectFormat recognizes the export and normalize preserves every field", () => {
    fc.assert(
      fc.property(fc.array(csvRecord, { minLength: 1, maxLength: 25 }), (records) => {
        const content = toCsv(records);
        const input: ImportInput = { filename: "chat.csv", rawBytes: content.length, content };
        expect(detectFormat(input)).toBe("csv");
        expectRoundTrip(records, content, "chat.csv");
      }),
      { numRuns: 100 },
    );
  });

  it("JSON example: a small conversation round-trips with parsed timestamps", () => {
    const records: ChatRecord[] = [
      { sender: "Alice", timestamp: 1_700_000_000_000, type: "text", content: "hi there" },
      { sender: "Bob", timestamp: 1_700_000_060_000, type: "image", content: "see this" },
    ];
    expectRoundTrip(records, toJson(records), "chat.json");
  });

  it("CSV example: quoted fields with commas and newlines round-trip", () => {
    const records: ChatRecord[] = [
      { sender: "Alice", timestamp: 1000, type: "text", content: "hello, world" },
      { sender: "Bob", timestamp: 2000, type: "system", content: "line1\nline2" },
    ];
    expectRoundTrip(records, toCsv(records), "chat.csv");
  });
});
