/**
 * Import_Adapter — pure, deterministic format detection and normalization for
 * Chat_Import (R14.1, R14.2, R14.13).
 *
 * This module recognizes a supported chat-record input format (TXT, CSV, JSON,
 * or HTML) and normalizes its records into `UnifiedMessage` records, preserving
 * each message's sender, ORIGINAL timestamp, message type, and content. It is
 * intentionally free of I/O and LLM side effects so it can be property-tested
 * in isolation; both `detectFormat` and `normalize` are total and pure.
 *
 * Scope note: this file implements only the format-adaptation primitives
 * (`detectFormat` + `normalize`). The full Chat_Import orchestration (cap
 * enforcement, per-message crisis screening, cost governance, derivation, and
 * partial-commit reporting, R14.2–R14.14) lives in the import orchestrator.
 *
 * Canonical reversible representations (used so that detection and
 * normalization round-trip across every supported format, R14.1):
 *
 * - **JSON** — an array of message objects (or an object carrying such an array
 *   under `messages`/`data`/`records`/`items`/`chats`). Recognized keys, all
 *   case-insensitive: sender (`sender`/`from`/`name`/`author`/`user`/
 *   `participant`), timestamp (`timestamp`/`time`/`date`/`ts`/`datetime`/
 *   `original_timestamp`), type (`type`/`message_type`/`msg_type`/`kind`),
 *   content (`content`/`text`/`message`/`msg`/`body`).
 * - **CSV** — a header row naming columns (same case-insensitive aliases),
 *   RFC-4180-style quoting; one message per subsequent row.
 * - **TXT** — line-based `[<timestamp>] <sender>: <content>`; the bracketed
 *   timestamp is optional (`<sender>: <content>` yields a null timestamp).
 * - **HTML** — message elements carrying `data-sender`, optional
 *   `data-timestamp`, and optional `data-type` attributes, with the message
 *   content as the element's inner text.
 */

import type { ImportFormat, UnifiedMessage } from "../types/index";

/**
 * The raw input handed to the Import_Adapter (R14.1, R14.6).
 *
 * `rawBytes` is the total input size in bytes (used by cap enforcement in the
 * orchestrator, R14.6) and is not consulted by `detectFormat`/`normalize`.
 */
export interface ImportInput {
  filename: string; // original filename; its extension is a detection hint
  rawBytes: number; // total input size in bytes (R14.6)
  content: string; // file content to recognize and normalize
}

// ---------------------------------------------------------------------------
// Field-name aliases (case-insensitive) shared by the JSON and CSV mappers
// ---------------------------------------------------------------------------

const SENDER_KEYS = ["sender", "from", "name", "author", "user", "participant"];
const TIMESTAMP_KEYS = ["timestamp", "time", "date", "ts", "datetime", "original_timestamp"];
const TYPE_KEYS = ["type", "message_type", "msg_type", "kind"];
const CONTENT_KEYS = ["content", "text", "message", "msg", "body"];

/** All header/field tokens that mark a structured chat record (CSV/JSON sniffing). */
const ALL_FIELD_KEYS = new Set([
  ...SENDER_KEYS,
  ...TIMESTAMP_KEYS,
  ...TYPE_KEYS,
  ...CONTENT_KEYS,
]);

/** Default message type when a record omits one (R14.1). */
const DEFAULT_MESSAGE_TYPE = "text";

// ---------------------------------------------------------------------------
// Timestamp parsing (R14.12)
// ---------------------------------------------------------------------------

/**
 * Parses an original message timestamp, returning a numeric time or `null` when
 * the value is missing or unparseable (R14.12).
 *
 * - `null`/`undefined`/blank -> `null`
 * - a finite number -> that number unchanged (JSON epoch values round-trip)
 * - an integer or decimal numeric string -> its numeric value
 * - any other string -> `Date.parse` (e.g. ISO-8601), else `null`
 */
function parseTimestamp(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "boolean") return null;

  const s = String(raw).trim();
  if (s === "") return null;

  if (/^-?\d+$/.test(s) || /^-?\d+\.\d+$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? null : parsed;
}

// ---------------------------------------------------------------------------
// Deterministic message id
// ---------------------------------------------------------------------------

/** FNV-1a 32-bit hash, rendered as 8 hex chars; pure and deterministic. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    // 32-bit FNV prime multiply via shifts, kept in the unsigned 32-bit range.
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Builds a `UnifiedMessage` with a deterministic `message_id` (R14.1).
 *
 * The id combines the record's position with a content hash so identical input
 * always yields identical ids (purity) while distinct records stay distinct.
 */
function buildMessage(
  index: number,
  sender: string,
  rawTimestamp: unknown,
  type: string,
  content: string,
): UnifiedMessage {
  const original_timestamp = parseTimestamp(rawTimestamp);
  const message_type = type.trim() === "" ? DEFAULT_MESSAGE_TYPE : type;
  const fingerprint = `${index}\u0000${sender}\u0000${original_timestamp}\u0000${message_type}\u0000${content}`;
  return {
    message_id: `msg-${index}-${fnv1a(fingerprint)}`,
    sender,
    original_timestamp,
    message_type,
    content,
  };
}

/** Coerces an arbitrary field value to a string; objects/arrays/nullish -> "". */
function toContentString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

// ---------------------------------------------------------------------------
// Filename / content sniffing helpers
// ---------------------------------------------------------------------------

/** Lowercased file extension without the dot, or "" when none. */
function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0 || dot === filename.length - 1) return "";
  return filename.slice(dot + 1).toLowerCase();
}

function looksLikeJson(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed === "" || (trimmed[0] !== "[" && trimmed[0] !== "{")) return false;
  return extractJsonRecords(trimmed) !== null;
}

function looksLikeHtml(content: string): boolean {
  return /<!doctype\s+html|<(?:html|body|head|div|table|tr|td|span|p|ul|li|section|article)\b/i.test(
    content,
  );
}

function looksLikeCsv(content: string): boolean {
  const firstLine = firstNonEmptyLine(content);
  if (firstLine === null || !firstLine.includes(",")) return false;
  const cells = firstLine.split(",").map((c) => c.trim().replace(/^"|"$/g, "").toLowerCase());
  return cells.some((c) => ALL_FIELD_KEYS.has(c));
}

/** A TXT line is a message when it has a `sender: content` shape (R14.1). */
const TXT_LINE = /^\s*(?:\[([^\]]*)\]\s*)?([^:]+?):\s?([\s\S]*)$/;

function looksLikeTxt(content: string): boolean {
  return content.split(/\r?\n/).some((line) => line.trim() !== "" && TXT_LINE.test(line));
}

function firstNonEmptyLine(content: string): string | null {
  for (const line of content.split(/\r?\n/)) {
    if (line.trim() !== "") return line;
  }
  return null;
}

// ---------------------------------------------------------------------------
// detectFormat
// ---------------------------------------------------------------------------

/**
 * Detects a supported Chat_Import format from the input's content and filename,
 * returning `null` when the content cannot be recognized (R14.1, R14.2).
 *
 * The filename extension is honored first when it names a supported format AND
 * the content is plausibly that format; otherwise the content itself is sniffed
 * in structural-precedence order (JSON, HTML, CSV, TXT). Returning `null` lets
 * the orchestrator reject the import and report the supported formats (R14.2).
 */
export function detectFormat(input: ImportInput): ImportFormat | null {
  const { content } = input;
  if (content.trim() === "") return null;

  const recognizers: Array<[ImportFormat, (c: string) => boolean]> = [
    ["json", looksLikeJson],
    ["html", looksLikeHtml],
    ["csv", looksLikeCsv],
    ["txt", looksLikeTxt],
  ];

  // Prefer the filename extension when it both names a supported format and is
  // corroborated by the content.
  const ext = extensionOf(input.filename);
  const extFormat: ImportFormat | null =
    ext === "json" || ext === "csv" || ext === "html" || ext === "txt" ? ext : ext === "htm" ? "html" : null;
  if (extFormat !== null) {
    const recognizer = recognizers.find(([fmt]) => fmt === extFormat);
    if (recognizer && recognizer[1](content)) return extFormat;
  }

  // Otherwise sniff the content in structural-precedence order.
  for (const [fmt, recognizer] of recognizers) {
    if (recognizer(content)) return fmt;
  }

  return null;
}

// ---------------------------------------------------------------------------
// normalize
// ---------------------------------------------------------------------------

/**
 * Normalizes recognized records into `UnifiedMessage[]`, preserving each
 * message's sender, original timestamp, type, and content (R14.1).
 *
 * When `format` is omitted it is detected via {@link detectFormat}. Returns an
 * empty array when nothing recognizable is present — an unrecognized format, or
 * a recognized container holding zero usable records (R14.13).
 */
export function normalize(input: ImportInput, format?: ImportFormat): UnifiedMessage[] {
  const resolvedFormat = format ?? detectFormat(input);
  if (resolvedFormat === null) return [];

  switch (resolvedFormat) {
    case "json":
      return normalizeJson(input.content);
    case "csv":
      return normalizeCsv(input.content);
    case "txt":
      return normalizeTxt(input.content);
    case "html":
      return normalizeHtml(input.content);
  }
}

// ---------------------------------------------------------------------------
// JSON normalization
// ---------------------------------------------------------------------------

/**
 * Parses JSON content and locates the array of message records, returning
 * `null` when the content is not JSON or carries no record array. Tolerates a
 * top-level array, a single message object, or an object wrapping the array.
 */
function extractJsonRecords(content: string): Array<Record<string, unknown>> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }

  const arrayFrom = (value: unknown): Array<Record<string, unknown>> | null => {
    if (!Array.isArray(value)) return null;
    return value.filter(
      (el): el is Record<string, unknown> => typeof el === "object" && el !== null && !Array.isArray(el),
    );
  };

  const direct = arrayFrom(parsed);
  if (direct !== null) return direct;

  if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    for (const key of ["messages", "data", "records", "items", "chats"]) {
      const nested = arrayFrom(obj[key]);
      if (nested !== null) return nested;
    }
    // A lone message object that itself carries recognized fields.
    if (recordHasChatFields(obj)) return [obj];
  }

  return null;
}

/** Case-insensitive lookup of the first present alias key in a record. */
function pick(record: Record<string, unknown>, keys: string[]): unknown {
  for (const actualKey of Object.keys(record)) {
    if (keys.includes(actualKey.toLowerCase())) return record[actualKey];
  }
  return undefined;
}

/** True iff the object carries at least one recognized sender/content field. */
function recordHasChatFields(record: Record<string, unknown>): boolean {
  return Object.keys(record).some(
    (k) => SENDER_KEYS.includes(k.toLowerCase()) || CONTENT_KEYS.includes(k.toLowerCase()),
  );
}

function normalizeJson(content: string): UnifiedMessage[] {
  const records = extractJsonRecords(content);
  if (records === null) return [];

  const messages: UnifiedMessage[] = [];
  for (const record of records) {
    if (!recordHasChatFields(record)) continue; // not a recognizable message (R14.13)
    const sender = toContentString(pick(record, SENDER_KEYS));
    const rawTimestamp = pick(record, TIMESTAMP_KEYS);
    const type = toContentString(pick(record, TYPE_KEYS));
    const messageContent = toContentString(pick(record, CONTENT_KEYS));
    messages.push(buildMessage(messages.length, sender, rawTimestamp, type, messageContent));
  }
  return messages;
}

// ---------------------------------------------------------------------------
// CSV normalization
// ---------------------------------------------------------------------------

/** RFC-4180-style CSV parser: handles quoted fields with embedded commas, quotes, and newlines. */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let sawAny = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }

    if (c === '"') {
      inQuotes = true;
      sawAny = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
      sawAny = true;
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      sawAny = false;
    } else if (c === "\r") {
      // Swallow CR; the following LF (if any) terminates the row.
    } else {
      field += c;
      sawAny = true;
    }
  }

  if (sawAny || field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function columnIndex(header: string[], keys: string[]): number {
  for (let i = 0; i < header.length; i++) {
    if (keys.includes(header[i].trim().toLowerCase())) return i;
  }
  return -1;
}

function normalizeCsv(content: string): UnifiedMessage[] {
  const rows = parseCsvRows(content);
  if (rows.length < 2) return [];

  const header = rows[0];
  const senderCol = columnIndex(header, SENDER_KEYS);
  const timestampCol = columnIndex(header, TIMESTAMP_KEYS);
  const typeCol = columnIndex(header, TYPE_KEYS);
  const contentCol = columnIndex(header, CONTENT_KEYS);

  // No recognized columns -> nothing recognizable (R14.13).
  if (senderCol < 0 && timestampCol < 0 && typeCol < 0 && contentCol < 0) return [];

  const cell = (row: string[], idx: number): string => (idx >= 0 && idx < row.length ? row[idx] : "");

  const messages: UnifiedMessage[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    // Skip blank trailing rows produced by a final newline.
    if (row.every((c) => c.trim() === "")) continue;
    const sender = cell(row, senderCol);
    const rawTimestamp = timestampCol >= 0 ? cell(row, timestampCol) : null;
    const type = cell(row, typeCol);
    const messageContent = cell(row, contentCol);
    messages.push(buildMessage(messages.length, sender, rawTimestamp, type, messageContent));
  }
  return messages;
}

// ---------------------------------------------------------------------------
// TXT normalization
// ---------------------------------------------------------------------------

function normalizeTxt(content: string): UnifiedMessage[] {
  const messages: UnifiedMessage[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const match = TXT_LINE.exec(line);
    if (match === null) continue; // line is not a recognizable message
    const rawTimestamp = match[1] !== undefined ? match[1] : null;
    const sender = match[2].trim();
    const messageContent = match[3];
    messages.push(buildMessage(messages.length, sender, rawTimestamp, DEFAULT_MESSAGE_TYPE, messageContent));
  }
  return messages;
}

// ---------------------------------------------------------------------------
// HTML normalization
// ---------------------------------------------------------------------------

const HTML_MESSAGE_ELEMENT = /<([a-zA-Z][\w-]*)\b([^>]*\bdata-sender\b[^>]*)>([\s\S]*?)<\/\1>/g;

function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
  if (match === null) return undefined;
  const raw = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : "";
  return decodeHtmlEntities(raw);
}

/** Strips nested tags and decodes basic entities to recover an element's text content. */
function htmlInnerText(inner: string): string {
  return decodeHtmlEntities(inner.replace(/<[^>]*>/g, ""));
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function normalizeHtml(content: string): UnifiedMessage[] {
  const messages: UnifiedMessage[] = [];
  let match: RegExpExecArray | null;
  HTML_MESSAGE_ELEMENT.lastIndex = 0;
  while ((match = HTML_MESSAGE_ELEMENT.exec(content)) !== null) {
    const attrs = match[2];
    const inner = match[3];
    const sender = attribute(attrs, "data-sender") ?? "";
    const rawTimestamp = attribute(attrs, "data-timestamp") ?? null;
    const type = attribute(attrs, "data-type") ?? "";
    const messageContent = htmlInnerText(inner);
    messages.push(buildMessage(messages.length, sender, rawTimestamp, type, messageContent));
  }
  return messages;
}
