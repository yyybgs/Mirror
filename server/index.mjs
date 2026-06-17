/**
 * Mirror production server — a tiny, zero-dependency Node server that:
 *
 *  1. serves the built static client from `dist/` (with SPA fallback), and
 *  2. proxies `POST /api/deepseek/*` to the DeepSeek API, injecting the
 *     `Authorization` header from the server-side `DEEPSEEK_API_KEY` so the key
 *     never reaches the browser — the same contract as the Vite dev proxy.
 *
 * Uses only Node built-ins (`node:http`, `node:fs`, global `fetch`), so the
 * Docker image needs no extra runtime packages.
 *
 * Env:
 *  - PORT              listen port (default 8080)
 *  - DEEPSEEK_API_KEY  injected as `Authorization: Bearer <key>` on proxied calls
 *  - DEEPSEEK_BASE_URL upstream base (default https://api.deepseek.com)
 */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT ?? 8080);
const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const API_KEY = process.env.DEEPSEEK_API_KEY ?? "";
const UPSTREAM = (process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com").replace(/\/$/, "");
const PROXY_PREFIX = "/api/deepseek";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Read the full request body as a Buffer. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** Forward an `/api/deepseek/*` request to the DeepSeek API with the server key. */
async function proxyDeepSeek(req, res) {
  const rest = req.url.slice(PROXY_PREFIX.length) || "/";
  const target = `${UPSTREAM}${rest}`;
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);

  const headers = { "content-type": req.headers["content-type"] ?? "application/json" };
  if (API_KEY.length > 0) {
    headers.Authorization = `Bearer ${API_KEY}`;
  }

  try {
    const upstream = await fetch(target, { method: req.method, headers, body });
    const text = await upstream.text();
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
    });
    res.end(text);
  } catch (error) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "upstream_unreachable", detail: String(error) }));
  }
}

/** Resolve a URL path to a safe file path inside DIST, or null if it escapes. */
function resolveStatic(urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const candidate = normalize(join(DIST, clean));
  if (!candidate.startsWith(DIST)) {
    return null; // path traversal attempt
  }
  return candidate;
}

async function serveStatic(req, res) {
  const path = req.url === "/" ? "/index.html" : req.url;
  const filePath = resolveStatic(path);
  if (filePath === null) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[extname(filePath)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    // SPA fallback: serve index.html for unknown non-asset routes.
    try {
      const index = await readFile(join(DIST, "index.html"));
      res.writeHead(200, { "content-type": MIME[".html"] });
      res.end(index);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  }
}

const server = createServer((req, res) => {
  if (req.url?.startsWith(PROXY_PREFIX)) {
    void proxyDeepSeek(req, res);
    return;
  }
  void serveStatic(req, res);
});

server.listen(PORT, () => {
  const keyState = API_KEY.length > 0 ? "with DeepSeek key" : "WITHOUT DeepSeek key (set DEEPSEEK_API_KEY)";
  console.log(`Mirror server listening on http://0.0.0.0:${PORT} — ${keyState}`);
});
