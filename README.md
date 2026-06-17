# Mirror (life-emotion-companion)

Mirror is a personal life and emotional self-awareness companion: you record
everyday events and feelings in your own words, and Mirror distills them into
structured memory, accumulates an emotional/relational history, and gently
reflects your **own** recurring patterns back to you. It is explicitly a
companionship and self-awareness tool — **not** an advisor that makes decisions
for you, and **not** a diagnostic or clinical instrument.

> **What this repository actually is.** Two layers, stated honestly:
>
> 1. **An agent-core library** — a deterministic, property-tested core covering
>    the full requirement set (R1–R19): crisis-first ingest, memory retrieval,
>    conversation grounding, insight eligibility, cost governance, a bounded-
>    autonomy task agent, persona/deliberation, chat-import, and vision. **381
>    tests across 83 files** (the majority `fast-check` property-based) pass.
> 2. **A reference PWA** (`src/main.ts`) that wires the **core loop** of that
>    library into a runnable Simplified-Chinese app.
>
> Several library modules are **implemented and tested but not yet wired into
> the reference UI** (task agent, vision/image analysis, chat-import, proactive
> care). The status table below is the source of truth for what runs today.

- **UI language:** Simplified Chinese (中文), "Warm Editorial" design system.
- **Tech stack:** TypeScript · Vite · Vitest + fast-check · DeepSeek (optional) · Node.

## Status — what runs today vs. what is library-only

| Capability (requirement) | Module built + tested | Wired into the running app |
| --- | :---: | :---: |
| Record / confide an entry (R1) | ✅ | ✅ |
| Encrypted persistence + export/delete (R2, R8) | ✅ | ✅ (browser `localStorage`) |
| Crisis-first screening + resources (R9) | ✅ | ✅ |
| Empathetic, non-directive conversation (R3) | ✅ | ✅ |
| Anti-fabrication grounding of past-fact claims (R18) | ✅ | ✅ |
| Memory retrieval (similarity × recency, top-K) (R17) | ✅ | ✅ |
| Cost governance (R11) | ✅ | ✅ (in the reflection path) |
| Emotion trajectory + review (R7) | ✅ | ✅ |
| Persona sketch + reflection/guidance (R16) | ✅ | ✅ (simplified persona) |
| Grounded Insight generation across ≥3 records (R4, R5) | ✅ | ⚠️ partial — see note |
| Bounded-autonomy task agent (R15) | ✅ | ✅ (任务 tab; simulated actions — see note) |
| Image emotion/scene analysis (R13) | ✅ | ❌ images stored as thumbnails only |
| Chat-record import (R14) | ✅ | ❌ view-model exists, not routed |
| Proactive care outreach (R6) | ✅ | ❌ only a settings toggle persists |
| Account-bound server store + cross-device (R12.3) | — | ❌ not built — local single-user MVP |

> **Insight note (R4/R5).** The reference app's "回顾 (Review)" page produces an
> LLM **summary** of your recent entries and stores it as an insight record. It
> does **not** run the tested `Insight_Generator` (which only fires when a theme
> recurs across ≥3 records and cites those records). The grounded generator
> exists and is property-tested; it is simply not the path the reference UI uses.

> **Task agent note (R15).** The 任务 (Task) tab wires the tested `Task_Agent`:
> a goal is decomposed into an ordered plan, each step is risk-classified (AUTO
> vs. APPROVAL_REQUIRED), AUTO steps auto-execute, outbound/irreversible steps
> pause for your approval, every execution is audited, and reversible AUTO
> actions can be undone. **Actions are simulated** (an internal executor, no
> real outbound side effects) and the planner is an offline deterministic
> stand-in for the `PlanGateway` seam — both are documented injection points you
> can replace with a real LLM/executor.

## Architecture in one breath

**Deterministic shell around a non-deterministic core.** Every fuzzy, model-backed
concern (text/vision generation, emotion extraction, similarity scoring,
past-fact-claim detection) is an injected, mockable seam; orchestration,
validation, grounding decisions, retrieval ranking, deletion cascades, and
ordering are pure deterministic functions. That is what makes the core
property-testable without a network or a model.

Key safety/quality properties, all enforced in code (not just prompts):

- **Crisis first.** Crisis screening runs ahead of cost governance and routine
  flow; a crisis response bypasses the budget and is never charged (R9, R11.4).
- **Grounded claims.** Every past-fact claim in a reply must resolve to a
  retrieved record or a cited id, or it is stripped; absent-content queries get
  an honest "no record of that" instead of a fabrication (R18).
- **Single retrieval gateway.** One `Memory_Retriever` (relevance = semantic
  similarity × recency, bounded by K, default 20) is the only path to prior
  memory for every consumer (R17).

## Run it

Requires Node 18+ (tested on Node 20).

```bash
npm install        # first time
npm run dev        # start the local app at http://localhost:5173
```

Open http://localhost:5173, accept the disclosure, and use the side nav:

- **今天 (Today)** — record an event/feeling; it is screened for crisis signals,
  derived into an emotional event, and persisted (encrypted) in your browser.
- **倾诉 (Talk)** — multi-turn, empathetic, non-directive conversation grounded
  in your own retrieved memory.
- **回顾 (Review)** — your emotion trajectory plus a Mirror summary of recent
  entries (see the Insight note above).
- **画像 (Persona)** — an objective, non-judgmental reading of your patterns,
  with local statistics.
- **反思 (Reflect)** — describe a dilemma; Mirror reflects your own tendencies
  back, never deciding for you.
- **设置 (Settings)** — proactive-care preferences plus export-all / delete data.

### Notes on the local build

- Data persists in the browser's `localStorage`, encrypted via the Memory_Store,
  under a single local user — **no accounts, no server, no cross-device sync.**
  Use 设置 → "删除我的全部数据" to reset.
- The LLM, vision, and similarity seams default to **offline, key-free stand-ins**
  (`src/app/runtime.ts`). Set `VITE_USE_DEEPSEEK` to route generation through
  DeepSeek instead; the rest of the app is unchanged.
- The local similarity scorer is a term-frequency vector (CJK bigrams), not a
  neural embedding; the seam is replaceable.

## Scripts

```bash
npm run dev        # Vite dev server
npm run build      # type-check + production bundle
npm run preview    # preview the production bundle
npm run start      # run the production server (serves dist/ + DeepSeek proxy)
npm run typecheck  # tsc --noEmit
npm test           # full test suite (vitest --run): 381 tests across 83 files
```

## Deploy with Docker

The image is self-contained: a multi-stage build compiles the client, and a tiny
zero-dependency Node server (`server/index.mjs`) serves `dist/` and proxies
DeepSeek so the API key stays server-side (never in the client bundle).

```bash
# Build the image (DeepSeek enabled in the client by default).
docker build -t mirror .

# Run it; the key is supplied at runtime, not baked into the image.
docker run -p 8080:8080 -e DEEPSEEK_API_KEY=sk-your-key mirror
# open http://localhost:8080
```

Or with Docker Compose (reads DEEPSEEK_API_KEY from a local `.env`):

```bash
echo "DEEPSEEK_API_KEY=sk-your-key" > .env   # git-ignored
docker compose up --build -d                 # runs detached, restarts on reboot
```

Notes:
- To ship the offline stub instead of DeepSeek, build with
  `--build-arg VITE_USE_DEEPSEEK=` (empty). Then no key/proxy is needed.
- Without Docker you can run the same production server locally: `npm run build`
  then `DEEPSEEK_API_KEY=sk-... npm run start`.
- **Never commit a real `.env`.** It is git-ignored; keep it that way and rotate
  any key that has been exposed.
