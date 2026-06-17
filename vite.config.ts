import { defineConfig, loadEnv } from "vite";
import { fileURLToPath, URL } from "node:url";

/**
 * Vite dev/build config for the Mirror PWA.
 *
 * - `@` resolves to `src/`, matching tsconfig `paths`.
 * - `publicDir` ("public") serves the web app manifest and icons.
 * - A dev proxy forwards `/api/deepseek/*` to the DeepSeek API and injects the
 *   `Authorization` header from the server-side `DEEPSEEK_API_KEY` (loaded via
 *   `loadEnv`), so the key never reaches the client bundle and there are no CORS
 *   issues. Set `DEEPSEEK_API_KEY` in a local `.env` (git-ignored) to enable it.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiKey = env.DEEPSEEK_API_KEY ?? "";
  const target = env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";

  return {
    root: ".",
    publicDir: "public",
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: {
      port: 5173,
      open: false,
      proxy: {
        "/api/deepseek": {
          target,
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/api\/deepseek/, ""),
          configure: (proxy) => {
            proxy.on("proxyReq", (proxyReq) => {
              if (apiKey.length > 0) {
                proxyReq.setHeader("Authorization", `Bearer ${apiKey}`);
              }
            });
          },
        },
      },
    },
  };
});
