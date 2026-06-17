/**
 * Mirror — encryption-at-rest primitive (R8.1).
 *
 * The Memory_Store stores all user data in encrypted form (R8.1). This module
 * provides the narrow, *mockable* primitive that the store uses to encrypt a
 * value before it is persisted and decrypt it after it is loaded.
 *
 * Design intent:
 *   - The primitive is expressed as an {@link EncryptionPrimitive} interface so
 *     tests (and the Memory_Store) can inject a stub/mock instead of the real
 *     transform. This keeps the surrounding deterministic store logic testable
 *     in isolation from the concrete cipher.
 *   - A default deterministic, reversible, keyed transform
 *     ({@link defaultEncryptionPrimitive}) is provided to model encryption at
 *     rest. It guarantees two properties the store relies on:
 *       1. Round-trip: `decrypt(encrypt(x, k), k) === x` for every string `x`.
 *       2. Concealment: the ciphertext never equals the plaintext — the
 *          ciphertext is strictly longer than the plaintext for *every* input
 *          (including the empty string), so the stored form never reveals the
 *          plaintext verbatim.
 *
 * This is a *modeling* cipher, not a cryptographic guarantee of secrecy; the
 * production deployment swaps in a real authenticated-encryption implementation
 * behind the same interface. The module is pure and side-effect free.
 */

/**
 * The narrow encrypt/decrypt contract the Memory_Store depends on. Implementations
 * MUST satisfy the round-trip law `decrypt(encrypt(p, k), k) === p` for any string
 * `p` and key `k`, and SHOULD conceal the plaintext in the ciphertext.
 *
 * Tests inject a mock implementing this interface; production injects a real
 * authenticated-encryption implementation; {@link defaultEncryptionPrimitive}
 * is the in-repo default.
 */
export interface EncryptionPrimitive {
  /** Transform `plaintext` into an at-rest ciphertext string under `key`. */
  encrypt(plaintext: string, key: string): string;
  /** Recover the original plaintext from `ciphertext` under `key`. */
  decrypt(ciphertext: string, key: string): string;
}

/**
 * Scheme tag prefixed to every ciphertext produced by the default primitive.
 *
 * Beyond identifying the encoding, the constant prefix guarantees concealment:
 * a ciphertext is `PREFIX + hex(...)` whose length is `PREFIX.length + 2 * B`,
 * where `B` is the UTF-8 byte length of the plaintext. Because `2 * B` is always
 * at least the plaintext's UTF-16 length, the ciphertext is strictly longer than
 * the plaintext for every input, so ciphertext never equals plaintext.
 */
const SCHEME_PREFIX = "mir1:";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Derive a 32-bit seed from the key using an FNV-1a hash. Pure and deterministic.
 */
function deriveSeed(key: string): number {
  let hash = 0x811c9dc5; // FNV-1a offset basis
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193); // FNV-1a prime
  }
  return hash >>> 0;
}

/**
 * Build a deterministic keystream-byte generator (xorshift32) seeded from `key`.
 * Returns a closure yielding the next keystream byte (0..255) on each call.
 */
function makeKeystream(key: string): () => number {
  let state = deriveSeed(key) || 0x9e3779b9; // avoid the all-zero fixed point
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state & 0xff;
  };
}

/**
 * Encrypt `plaintext` under `key` using a keyed XOR over the UTF-8 bytes, encoded
 * as lowercase hex behind the {@link SCHEME_PREFIX}. Deterministic and reversible.
 */
function defaultEncrypt(plaintext: string, key: string): string {
  const bytes = encoder.encode(plaintext);
  const nextKeyByte = makeKeystream(key);
  let hex = "";
  for (let index = 0; index < bytes.length; index++) {
    const cipherByte = (bytes[index] ^ nextKeyByte()) & 0xff;
    hex += cipherByte.toString(16).padStart(2, "0");
  }
  return SCHEME_PREFIX + hex;
}

/**
 * Decrypt a ciphertext produced by {@link defaultEncrypt} under the same `key`.
 * Throws if the ciphertext is not in the expected scheme/format.
 */
function defaultDecrypt(ciphertext: string, key: string): string {
  if (!ciphertext.startsWith(SCHEME_PREFIX)) {
    throw new Error("encryption: ciphertext is not in the expected format");
  }
  const hex = ciphertext.slice(SCHEME_PREFIX.length);
  if (hex.length % 2 !== 0) {
    throw new Error("encryption: malformed ciphertext payload");
  }
  const byteCount = hex.length / 2;
  const bytes = new Uint8Array(byteCount);
  const nextKeyByte = makeKeystream(key);
  for (let index = 0; index < byteCount; index++) {
    const cipherByte = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    if (Number.isNaN(cipherByte)) {
      throw new Error("encryption: malformed ciphertext payload");
    }
    bytes[index] = (cipherByte ^ nextKeyByte()) & 0xff;
  }
  return decoder.decode(bytes);
}

/**
 * The default deterministic, reversible, keyed encryption primitive used to model
 * encryption at rest (R8.1). Round-trips for every string and conceals the
 * plaintext (ciphertext is always strictly longer than, and never equal to, the
 * plaintext). Swap this out via {@link EncryptionPrimitive} in production/tests.
 */
export const defaultEncryptionPrimitive: EncryptionPrimitive = {
  encrypt: defaultEncrypt,
  decrypt: defaultDecrypt,
};

/**
 * Construct an independent instance of the default keyed-XOR primitive. Useful
 * when a caller wants a distinct (but behaviourally identical) primitive value
 * rather than the shared {@link defaultEncryptionPrimitive} singleton.
 */
export function createDefaultEncryptionPrimitive(): EncryptionPrimitive {
  return {
    encrypt: defaultEncrypt,
    decrypt: defaultDecrypt,
  };
}
