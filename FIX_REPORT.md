# Session expiry & slow objective extraction — fix report

Branch `fix/session-and-objectives`, off `main`. Two parts, each committed separately.

## Part 1 — session expiry

Full detail in the commit itself (`Session expiry fix: silent refresh tokens, never log out mid-exam`)
and in `FIX_PROGRESS.md`. Summary: short-lived (15 min) access tokens plus a rotating, httpOnly
refresh cookie (`backend/services/auth.service.js`, `backend/repositories/refreshTokenRepository.js`,
migration `1760000001900_refresh-tokens.sql`); a single apiClient interceptor
(`frontend/src/lib/apiClient.js`) that silently refreshes and retries on any 401, and otherwise clears
the session, shows a translated "Your session has expired" toast, and returns the user to the page
they were on after login (`frontend/src/lib/sessionManager.js`); exam-taking and live-hosting pages are
never redirected mid-session; a real bug in `studentAssessmentStore.js` that could silently drop a
pending exam answer on a non-network save failure is fixed; notification polling is gated on being
logged in, pauses in a hidden tab, and treats its own 401 as "session ended" rather than an error;
expired/missing tokens log at `debug`, not `error`. 12 new backend tests
(`backend/tests/sessionExpiry.test.js`), including the literal "an access token expiring mid-exam
loses no answers" scenario. All green: `npm run lint`, `npm run i18n:check`, `npm run build`, `npm test`.

## Part 2 — slow objective extraction

### Method

Added one timing helper (`backend/helper/timing.js`) and instrumented every stage the brief asked
for: file download (`ingest.download`, link/YouTube resources), text extraction/OCR (`ingest.extract`),
chunking (`ingest.chunk`), embedding with chunk count and total time (`ingest.embed`,
`ingest.embedRemaining`), job-queue wait (`objectives.queueWait`), retrieval (`objectives.retrieval`)
and the LLM call (`objectives.llm`; per-attempt provider/latency/429s were already written to
`llm_usage_log` and to a `console.warn` in `services/ai/generateContent.js` — that was left as is).
Every one of these prints a `[timing] <stage> <ms>ms <context>` line.

Per the user's explicit choice, the benchmark ran against a disposable local database (the same
in-process PGlite used by `npm test`, never the real Neon database in `backend/.env`) with the real
Gemini/Groq keys from `.env`, so the LLM-call numbers are genuine (a handful of real, low-cost API
calls). Reusable as `npm run benchmark:extraction --workspace backend`
(`backend/scripts/benchmarkExtraction.js`): generates a synthetic 5-page and 50-page PDF with a real
text layer and runs them through the real `createAssessmentService` pipeline.

One thing the benchmark could not measure: real `pg-boss` job dispatch. Starting it against PGlite
produced repeated `ECONNRESET` on its dedicated LISTEN/NOTIFY connection and was unstable at any
concurrency — PGlite does not support LISTEN/NOTIFY properly. An isolated probe (pg-boss's own
`send`/`work` against PGlite, no app code involved) still got one real number before that instability:
**2011 ms** to pick up a job — i.e. it silently fell back to pg-boss's default 2-second poll, because
notify wasn't available. That failure mode is not a PGlite-only curiosity: `backend/.env`'s `PGHOST`
contains `-pooler` (confirmed by `grep`, value never printed) — a Neon transaction-mode pooler, which
has the same limitation (LISTEN registered on a connection the pooler may recycle mid-session). So the
same "every job waits up to ~2s for the next poll instead of being picked up instantly" is a credible,
structural cost in the current production setup, not something this benchmark could be expected to
reproduce faithfully on its own. See "Fixes" below for what addresses it.

### Findings and what was fixed

1. **Large documents embedded everything before the upload request could finish — now they embed a
   representative sample immediately and the rest in the background.**
   This was the single biggest cost for a large document. `helper/resourceIngest.js`'s
   `prepareText`/`prepareUploadedFile` ran entirely inside the HTTP request (`services/assessment.service.js`'s
   `createAssessmentService`/`updateAssessmentService`, `services/resource.service.js`'s
   `uploadResourceService`), and embedded *every* chunk before the resource was even written to the
   database — for the 50-page benchmark PDF, 194 chunks.
   Fix: a document over `EMBED_SAMPLE_LIMIT` (48) chunks now embeds only an evenly spread sample of 48
   synchronously (`sampleIndices` picks indices across the whole document, same spirit as the existing
   diversity selection in objective extraction); the rest are inserted with `embedding = NULL` (migration
   `1760000002000_extraction-speed.sql` drops the column's `NOT NULL`) and a new job,
   `resources.embed-remaining` (`backend/jobs/definitions/resources.js`), finishes them in the
   background, enqueued right after the resource's transaction commits
   (`helper/resourceIngest.js`'s `queueRemainingEmbedding`, called from both assessment creation/update
   and the standalone resource-upload path). Retrieval (`services/rag/retrieval.js`) now filters
   `WHERE embedding IS NOT NULL`, so it only ever sees chunks that are actually embedded — for a
   freshly uploaded large document that is exactly the spread-out sample, which is already enough
   material for objective extraction (it only ever looks at up to 40 candidate chunks itself). A short
   document (under the limit — true for the 5-page benchmark PDF, and for every existing test fixture)
   is completely unaffected: everything embeds up front exactly as before.
   This is "batch embedding requests instead of one call per chunk" and "a representative sample for
   large documents, the rest in the background" together — on inspection, embedding itself was already
   correctly batched (`helper/embeddingGenerator.js`: 16/batch locally, 100/batch for Gemini with
   per-batch key rotation on 429); the actual "one embed call per item" pattern found in the codebase is
   in `services/pool/bank.service.js` (question-pool generation, a different pipeline from objective
   extraction, so left alone — out of scope for "slow objective extraction").

2. **A transaction-mode Postgres pooler silently breaks pg-boss's instant job dispatch.**
   pg-boss (`backend/jobs/queue.js`) uses `LISTEN`/`NOTIFY` for near-instant pickup and only falls back
   to its ~2-second poll when that is unavailable. `backend/.env`'s `PGHOST` is a Neon pooled
   (`-pooler`) endpoint; PgBouncer-style transaction pooling recycles connections between queries, which
   is exactly what breaks a `LISTEN` registered on one of them. Fix: `connectionOptions()` now reads
   `PGBOSS_PGHOST`/`PGBOSS_PGPORT`/`PGBOSS_PGDATABASE`/`PGBOSS_PGUSER`/`PGBOSS_PGPASSWORD` first, falling
   back to the plain `PGHOST` etc. when unset (documented in `.env.example`) — so pointing pg-boss's own
   connection at Neon's direct (non-pooled) endpoint restores real `LISTEN`/`NOTIFY`, while every
   existing setup (local dev, Docker, tests — none of which have a pooler) is unaffected because the
   new variables are simply unset. This could not be verified end-to-end without connecting pg-boss to
   the real Neon database, which was out of scope for this benchmark; it is a configuration change to
   make in the real deployment, not application code.

3. **The local embedding model's one-time load cost landed on whichever request happened to be first.**
   Measured directly: chunking (which also tokenizes, via the same local model) took 3534 ms the first
   time in a fresh process and 828 ms the second time, on comparable input — almost all of that gap is
   the Xenova/multilingual-e5-small model loading into memory. The code already deliberately avoids
   loading any heavy model at server startup, to keep Render cold starts fast (`backend/index.js`'s own
   comment). Fix: `helper/embeddingGenerator.js`'s new `warmUp()` is called fire-and-forget, *after*
   `server.listen()` so it never delays becoming ready, from both `backend/index.js` and
   `backend/worker.js` (whichever process actually does the embedding, depending on
   `RUN_WORKER_IN_PROCESS`). A no-op when `EMBEDDING_PROVIDER=gemini` (no local model to load).

4. **Already fine, verified, nothing to change:**
   - Embedding batching (point 1 above).
   - "Skip embedding for prompt-only assessments": `selectExtractionChunks` already returns `[]`
     immediately when an assessment has zero linked chunks, with no embedding call at all — a
     prompt-only assessment was never paying this cost.
   - Retrieval's own cost (`searchAssessmentChunks` + `selectDiverse`): a single pgvector HNSW query
     plus an MMR pass over at most 40 candidates — 18-22 ms in the benchmark, never a real contributor.

### Progress UI

`AssessmentObjectives.jsx`'s single "Reading your material…" alert is now three stages, driven by a
new `assessments.objectives_progress` JSONB column (same migration as above) that
`extractObjectivesJob` updates as it runs: "Reading your material…" (queued/just started) →
"Analysing your material…" ("Analysing N passages…", or "Thinking about your assessment prompt…" for
a prompt-only assessment) → "Writing the objectives…" during the LLM call. New keys under
`objectives.progress.*` in `en`/`ur`/`ar`/`fa` locales (`sd` falls back to English by design — see
`frontend/scripts/i18n-check.mjs`'s `PARTIAL` list, unrelated to this change).

### Before / after (real numbers, from `npm run benchmark:extraction`)

Local PGlite database, real Gemini key, local embedding model (`EMBEDDING_PROVIDER` unset in
`backend/.env`, so this is what the deployment actually runs today — not a hypothetical Gemini-embedding
config). "After" is every number below; "before" for the one thing this fix actually changes
(embedding a large document) is computed from the same run's own measured per-chunk rate, not a second
run, to keep real API calls to a minimum as agreed.

**5-page PDF (20 chunks — under the 48-chunk sampling threshold, so this document was never
affected by fix #1; these numbers are unchanged by Part 2):**

| stage | time |
|---|---|
| extract (`pdf_text`) | 178 ms |
| chunk | 3534 ms *(cold local-model load; 828 ms once warm — see fix #3)* |
| embed (20/20 chunks) | 1676 ms |
| retrieval | 22 ms |
| LLM call (objective extraction) | 3178 ms |
| **total, upload → objectives ready** | **8731 ms** |

**50-page PDF (194 chunks — over the threshold):**

| stage | after (this fix) | before (same run's rate, extrapolated) |
|---|---|---|
| extract (`pdf_text`) | 263 ms | 263 ms |
| chunk | 828 ms | 828 ms |
| embed | 4000 ms (48/194 sampled) | ≈16,490 ms (194/194, at the same ≈85 ms/chunk) |
| retrieval | 18 ms | 18 ms |
| LLM call | 3930 ms | 3930 ms |
| **upload request is blocked for** | **≈5091 ms** | **≈21,529 ms** |
| **objectives ready** | **≈9039 ms** | **≈21,529 ms** (objectives couldn't start until all 194 embedded) |
| remaining 146 chunks embedded | 12,469 ms, **in the background** (8557 ms + 3912 ms, two batches of 100/46) | — (was not separate; blocked everything above) |

So for a 50-page document: the upload request itself returns in about a quarter of the time
(≈5.1s vs ≈21.5s), and objectives are ready in under half the time (≈9.0s vs ≈21.5s), because the
instructor and the objective-extraction job only ever need the 48-chunk sample; the other 146 chunks
finish embedding afterwards, invisibly, in time for question-pool generation (which only starts once
an instructor has reviewed and published the objectives — in practice minutes later, never a few
seconds).

job-queue wait (`objectives.queueWait`) measured 0 ms in every benchmark run, because jobs ran "inline"
(the same mode `npm test` uses) — PGlite could not host real pg-boss stably enough to measure this one
stage for real (see "Method" above); the isolated 2011 ms probe and the `PGBOSS_PGHOST` fix are the
answer for this stage instead of a benchmark number.

### Files changed (Part 2)

- `backend/helper/timing.js` (new): `logTiming`/`withTiming`.
- `backend/helper/resourceIngest.js`: `EMBED_SAMPLE_LIMIT`, `sampleIndices`, `prepareText`'s
  `sampleLargeDocuments` option, `pendingEmbedding`, `queueRemainingEmbedding`; timing on every stage.
- `backend/jobs/definitions/resources.js`: `embedRemainingChunksJob` / `resources.embed-remaining`.
- `backend/jobs/queue.js`: `PGBOSS_PGHOST` etc.
- `backend/services/resource.service.js`, `backend/services/assessment.service.js`: queue the
  background-embedding job once each resource's transaction commits.
- `backend/services/rag/retrieval.js`: `WHERE embedding IS NOT NULL`.
- `backend/services/objectives.service.js`: `objectives.queueWait`/`retrieval`/`llm` timing;
  `objectives_progress` stages.
- `backend/repositories/objectiveRepository.js`, `backend/repositories/assessmentRepository.js`: the
  above's queries; a null embedding is allowed through to `toPgVector`.
- `backend/helper/embeddingGenerator.js`, `backend/index.js`, `backend/worker.js`: `warmUp()`.
- `backend/migrations/1760000002000_extraction-speed.sql` (new).
- `backend/.env.example`: documents `PGBOSS_PGHOST` etc.
- `backend/scripts/benchmarkExtraction.js` (new) + `benchmark:extraction` npm script.
- `frontend/src/Pages/Instructor/AssessmentManagement/AssessmentObjectives.jsx` + `objectives.json`
  (`en`/`ur`/`ar`/`fa`) for the progress UI.
- Tests: `backend/tests/ingest.test.js` (sampling + background-embedding behaviour, both at the
  `prepareText` level and end to end through the real upload + retrieval path),
  `backend/tests/objectives.test.js` (progress stages; one existing assertion updated for the new
  `enqueuedAt` field on the enqueued job).

### Checks after Part 2

`npm run lint`, `npm run i18n:check`, `npm run build`, `npm test` all pass: 390 total (389 passed, 1
pre-existing skip, 0 failed) — up from 386 passed before Part 2, consistent with 4 new tests and no
regressions.

### Decisions / open issues to revisit

- `EMBED_SAMPLE_LIMIT = 48` is a judgement call (comfortably above the 40-candidate pool objective
  extraction itself draws from), not a brief requirement; revisit if a document class exists where 48
  spread-out chunks is not representative enough.
- The `PGBOSS_PGHOST` fix is unset by default and must be configured in the real deployment (pointed at
  Neon's direct/unpooled connection string) to actually take effect; it could not be verified against
  the real database in this session.
- The local-model warm-up (`warmUp()`) only helps `EMBEDDING_PROVIDER=local` (today's default); it is a
  no-op, not a regression, for a `gemini` embedding deployment.
