/// <reference types="vite/client" />

/**
 * Typed client-exposed environment variables (Vite inlines `VITE_*`).
 * `DEEPSEEK_API_KEY` is intentionally NOT here — it is read server-side in
 * `vite.config.ts` and injected by the dev proxy, so it never reaches the client.
 */
interface ImportMetaEnv {
  /** Set to a truthy value to route generation through DeepSeek instead of the stub. */
  readonly VITE_USE_DEEPSEEK?: string;
  /** Optional override of the chat-completions endpoint the browser calls (defaults to the dev proxy). */
  readonly VITE_DEEPSEEK_ENDPOINT?: string;
  /** Optional model id (defaults to "deepseek-chat"). */
  readonly VITE_DEEPSEEK_MODEL?: string;
  /**
   * Optional API key for DIRECT browser→DeepSeek calls (NOT recommended: exposes
   * the key to the client and is subject to CORS). Leave unset to use the secure
   * dev proxy, which injects the key server-side from `DEEPSEEK_API_KEY`.
   */
  readonly VITE_DEEPSEEK_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Vite `?url` asset import for the bundled pdf.js worker. */
declare module "pdfjs-dist/build/pdf.worker.min.mjs?url" {
  const url: string;
  export default url;
}
