// Feature: life-emotion-companion, Property 19: Storage encryption round-trips and conceals plaintext
//
// Property 19: For any memory record (modeled here as an arbitrary plaintext
// string) and any key, decrypting the encrypted stored form reproduces the
// original plaintext exactly (round-trip), and the stored ciphertext is never
// equal to the plaintext serialization (concealment) — for both non-empty and
// empty content.
//
// Validates: Requirements 8.1

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createDefaultEncryptionPrimitive,
  defaultEncryptionPrimitive,
} from "./encryption";

const NUM_RUNS = 100;

// Arbitrary plaintext over the full Unicode range (well-formed code points,
// including astral-plane characters via surrogate pairs, control characters,
// and the empty string) to exercise UTF-8 round-tripping.
const plaintextArb: fc.Arbitrary<string> = fc.fullUnicodeString();

// Keys are likewise arbitrary full-Unicode strings (the key derivation is
// defined for any string). The empty key is included.
const keyArb: fc.Arbitrary<string> = fc.fullUnicodeString();

describe("Property 19: Storage encryption round-trips and conceals plaintext", () => {
  it("decrypt(encrypt(p, k), k) === p for arbitrary plaintext and key (round-trip)", () => {
    fc.assert(
      fc.property(plaintextArb, keyArb, (plaintext, key) => {
        const ciphertext = defaultEncryptionPrimitive.encrypt(plaintext, key);
        const recovered = defaultEncryptionPrimitive.decrypt(ciphertext, key);
        expect(recovered).toBe(plaintext);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("ciphertext never equals the plaintext (conceals plaintext), including empty input", () => {
    fc.assert(
      fc.property(plaintextArb, keyArb, (plaintext, key) => {
        const ciphertext = defaultEncryptionPrimitive.encrypt(plaintext, key);
        expect(ciphertext).not.toBe(plaintext);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("conceals the empty string: ciphertext('') !== '' and round-trips", () => {
    const key = "any-key";
    const ciphertext = defaultEncryptionPrimitive.encrypt("", key);
    expect(ciphertext).not.toBe("");
    expect(defaultEncryptionPrimitive.decrypt(ciphertext, key)).toBe("");
  });

  it("an independently constructed primitive satisfies the same round-trip and concealment laws", () => {
    const primitive = createDefaultEncryptionPrimitive();
    fc.assert(
      fc.property(plaintextArb, keyArb, (plaintext, key) => {
        const ciphertext = primitive.encrypt(plaintext, key);
        expect(ciphertext).not.toBe(plaintext);
        expect(primitive.decrypt(ciphertext, key)).toBe(plaintext);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
