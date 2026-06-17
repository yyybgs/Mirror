# syntax=docker/dockerfile:1

# ---- Build stage: install deps and produce the static client bundle ----
FROM node:20-alpine AS build
WORKDIR /app

# Enable DeepSeek in the client at BUILD time (Vite inlines VITE_* at build).
# The actual API key is NOT baked in — it is read at runtime by the server.
ARG VITE_USE_DEEPSEEK=1
ENV VITE_USE_DEEPSEEK=$VITE_USE_DEEPSEEK

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
RUN npm run build

# ---- Runtime stage: serve dist/ + proxy DeepSeek, no build tooling ----
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

# Only the built client and the tiny zero-dependency server are needed.
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server

EXPOSE 8080

# DEEPSEEK_API_KEY is supplied at `docker run` time, never stored in the image.
CMD ["node", "server/index.mjs"]
