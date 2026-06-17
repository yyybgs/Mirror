/**
 * Browser persistence backend for the Memory_Store.
 *
 * Implements the Memory_Store's narrow {@link RawStore} seam on top of the
 * browser's `localStorage`, so the encrypted, account-bound Memory_Store
 * persists across reloads with no server. Keys are namespaced so Mirror's data
 * never collides with anything else on the origin.
 *
 * This is the only runtime-only (browser-dependent) storage adapter; all store
 * logic above it remains pure and is exercised by the in-memory raw store in
 * tests.
 */

import type { RawStore } from "@/storage/memory-store";

/**
 * Create a {@link RawStore} backed by `window.localStorage`, namespacing every
 * key under `"<namespace>:"`. Synchronous (localStorage is synchronous), which
 * satisfies the `RawStore` contract (its methods may be sync or async).
 */
export function createLocalStorageRawStore(namespace = "mirror"): RawStore {
  const prefix = `${namespace}:`;
  return {
    get(key: string): string | undefined {
      const value = localStorage.getItem(prefix + key);
      return value === null ? undefined : value;
    },
    set(key: string, value: string): void {
      localStorage.setItem(prefix + key, value);
    },
    delete(key: string): void {
      localStorage.removeItem(prefix + key);
    },
    keys(): string[] {
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k !== null && k.startsWith(prefix)) {
          out.push(k.slice(prefix.length));
        }
      }
      return out;
    },
  };
}
