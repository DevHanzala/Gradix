# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Gradix: an integrity-first assessment and live-quiz platform (English/Urdu/Arabic/Persian/Sindhi, RTL support).
Instructors upload material, Gradix extracts learning objectives and generates per-student question pools,
runs timed/adaptive exams and Socket.IO-based live classroom sessions, and produces results, study plans and
PDF/Word reports. Roles: Super Admin, Admin, Instructor, Student, plus live-session guests.

npm workspaces monorepo: `backend/` (Node.js + Express + PostgreSQL/pgvector + pg-boss + Socket.IO) and
`frontend/` (React 19 + Vite + Tailwind CSS 4 + Zustand + react-i18next). Full narrative docs: README.md
(architecture overview), DEPLOYMENT.md, USER_MANUAL.md, TRACEABILITY.md.

## Commands (run from repo root)

```bash
npm install                 # installs both workspaces
npm run dev                 # backend (5001) + frontend (5173) concurrently
npm run dev:backend         # backend only (nodemon)
npm run dev:frontend        # frontend only (vite)
npm run migrate             # apply DB migrations (idempotent)
npm run build               # frontend production build
npm test                    # backend: Jest + Supertest, in-process PGlite+pgvector, all external APIs faked
npm run lint                # ESLint (backend+frontend) + i18n check
npm run i18n:check           # translation completeness check only
```

Single test file: `cd backend && node scripts/runJest.js tests/exam.test.js` (or `npx jest <path>` works too).
Worker (background jobs) runs in-process by default; `npm run worker` / `npm run dev:worker` run it standalone
(`RUN_WORKER_IN_PROCESS=false`).

Env setup: copy `backend/.env.example` → `backend/.env` and `frontend/.env.example` → `frontend/.env` and fill
every value (backend refuses to start if one is missing). Needs Postgres 14+ with pgvector, Gemini/Groq keys,
Firebase, reCAPTCHA v3, an email provider.

## Architecture

**Backend layering** (`backend/`): `routes/` → `controllers/` → `services/` → `repositories/` → `models/`.
Keep business logic in services, not controllers; keep raw SQL in repositories, not services. Key service
subfolders: `services/ai/` (Gemini/Groq key rotation and provider calls), `services/engine/` (adaptive
difficulty), `services/live/` (Socket.IO live-session logic), `services/pool/` and `services/questions/`
(question-pool generation), `services/rag/` and `services/learning/` (objective extraction, embeddings),
`services/paper/` (PDF/Word export via Puppeteer/docx).

- **Background jobs**: pg-boss jobs stored in Postgres (`backend/jobs/`) — objective extraction, pool
  generation, re-chunking/re-embedding. Resumable after restart; not an external queue.
- **Live sessions**: all session state lives in Postgres; Socket.IO only broadcasts changes — a reload or
  server restart loses nothing. Correct answers are only sent to clients at reveal time, never earlier.
- **AI keys**: multiple Gemini keys rotate via `services/ai/keyPool.js` based on free-quota/429 cooldown;
  Groq is a text-only fallback. Don't hardcode a single key path.
- **Files**: private storage (R2 in prod, local disk in dev via `STORAGE_DRIVER=local`), served only through
  short-lived expiring links (5 min; question images 1 hour) — never serve storage paths directly.
- **i18n**: every user-facing string must exist in all locale files (`backend/locales/`,
  `frontend/src/locales/`) or `npm run i18n:check` / lint fails. RTL languages (ur/ar/fa/sd) need layout to
  work mirrored, not just translated.

**Frontend** (`frontend/src/`): `Pages/<Role>/` for role-scoped screens, `api/*.api.js` for HTTP calls,
`store/*.js` for Zustand state, `schemas/` for Zod validation. Match an existing `*.api.js` + `*Store.js` pair
when adding a feature rather than inventing a new data-access pattern.

## Testing notes

Backend tests use an in-process PGlite (Postgres+pgvector) instance — no real DB/network needed; all external
services (AI, email, storage) are faked. `tests/fixtures` and `tests/helpers.js` hold shared setup. A live
YouTube test is opt-in only: `YOUTUBE_LIVE_TEST=true npm test -- tests/youtube.live.test.js`.
