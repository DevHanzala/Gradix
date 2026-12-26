# Gradix

**Gradix is an integrity-first assessment and live-quiz platform for English, Urdu, Arabic, Persian and
Sindhi classrooms**, built so that no two students can simply copy each other's answers, every student can
sit an exam in their own language with real right-to-left layout, and every result comes with a concrete,
actionable next step rather than just a score.

An instructor uploads course material (PDF, Word, PowerPoint, text, images, web pages) and/or writes a short
prompt. From that, Gradix extracts learning objectives, writes a checked question pool **natively** in each
chosen language, gives every student their own question set, grades it (including negative marking and
adaptive difficulty), and turns the results into a study plan, unlimited practice, and a printable report —
all without the instructor writing a single question by hand, and without any two students necessarily
seeing the same paper.

For the full technical write-up — every feature's internal mechanics, the algorithms, the database schema,
the API, security measures, the tech stack rationale, test results, deployment, the SRS requirement mapping,
and known limitations — see **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)**. This README is the
practical entry point: what's built, how to run it, and how to work on it.

---

## Features completed

### Assessment creation and AI question generation
- Create an assessment from an uploaded file, a linked resource, a prompt, or any mix of the three.
- Automatic **learning-objective extraction** (Retrieval-Augmented Generation over the instructor's own
  material), with objectives editable, reorderable, weighted, and checked for coverage before publishing.
- A **question pool** generated and validated per language — not translated from English — covering multiple
  choice, true/false, short answer, **fill in the blank**, and **matching**, with optional **images** on
  questions and MCQ options.
- A blueprint engine spreads objectives and question types evenly across the exam and sizes the pool so
  students get meaningfully different full question sets, not just reordered ones.
- A full **question bank editor**: browse by objective/difficulty/language/type, edit (versioned), regenerate,
  approve, retire, or hand-write your own questions.

### Exam-taking experience
- Questions served **one at a time**, each with its own **server-side timer** — never trusts the client for
  timing or correctness.
- **Adaptive difficulty**: the next question gets harder or easier based on a recency-weighted read of the
  student's last few answers; the final score is difficulty-adjusted, alongside the raw score.
- **Negative marking**, configurable per question block; an unanswered question is always scored 0.
- Grading works correctly across English, Urdu, Arabic, Persian and (partially) Sindhi script — Unicode
  normalization, multilingual true/false recognition, rubric-based short-answer matching, and partial credit
  for matching questions.
- Answers **autosave**; a dropped connection or a page reload resumes exactly where the student left off.
- **One attempt per student per assessment**, enforced at the database level, not just in application code.

### Exam integrity and controls
- **Light proctoring** — tab/window-leave, fullscreen-exit, and copy/paste/right-click attempts are recorded
  (never a camera or microphone), with four levels: off, log only, log and warn, or log/warn and
  auto-submit after a configurable number of events. Always shown to the student with full consent before
  the exam starts.
- **Exam windows** (opening/closing time, a late-join cutoff, a displayed time zone), per-student **extra
  time** (×1.25/1.5/2/3), and per-student **option shuffling** — all enforced server-side.

### Results, study plans and practice
- Immediate results: raw and difficulty-adjusted score, accuracy, time taken, per-objective breakdown, the
  difficulty path (adaptive exams), and a weak-areas list.
- A full **review** of every question with the student's and the correct answer.
- An AI-written **study plan**, in the student's own language, pointing to the exact passages of the source
  material to revisit.
- **Unlimited practice** on weak objectives (never affects the graded score) and a downloadable **PDF
  report** combining all of the above, in the student's language.

### Printed papers
- PDF or Word export, one paper for the class or a different paper per student (labelled A, B, C…), with a
  configurable header and a combined answer key.
- Fill-in-the-blank prints as lines, matching as two columns; images are embedded.

### Live classroom sessions
- Join by a 6-digit **code or QR**, signed in or as a guest with just a nickname.
- **Teacher-paced or student-paced**, with server-side timers throughout.
- Questions drawn from an assessment's bank (same for everyone, or a different set per student) or a quick
  AI-generated set on any topic.
- **Game mode** (points for correct/fast answers, streak bonuses, a leaderboard and a final podium), **team
  races** (2–6 teams), **quick polls** (single/multiple-choice/text, optionally anonymous) and **exit
  tickets**.
- A live **teacher board** and a dedicated **projector view**; correct answers are withheld until the teacher
  (or the system, in student-paced mode) reveals them — by construction, never early.
- All state lives in Postgres; Socket.IO only pushes change notifications, so a reload, a dropped socket, or
  a full server restart loses nothing. CSV export of full results.

### Google Classroom integration *(optional — fully built)*
- Instructors connect their own Google account (server-side OAuth2, encrypted token storage, automatic
  refresh).
- **Import a Classroom course** as a matching Gradix group, with students matched by email and a roster
  **sync** that keeps the group up to date without deleting past results.
- **Post a published assessment** as Classroom coursework, with a due date taken from the exam window;
  re-posting after an edit updates the same coursework instead of duplicating it.
- **Grade sync** back to Classroom — automatic or on demand, draft or assigned-and-returned, from either the
  raw or difficulty-adjusted score — with a per-student sync log and retry.
- Entirely optional: with no Google client configured, every related route and UI element simply disappears;
  nothing else about Gradix changes.

### Resource library
- Upload PDF, Word, PowerPoint, text and images (OCR for scans), or add a web page or a YouTube link.
- Identical files are detected and never stored twice; resources can be marked public for reuse by other
  instructors; originals are kept in private storage and only ever served through a short-lived signed link.

### Accounts, roles and session security
- Email/password or Google sign-in, email verification, password reset, reCAPTCHA v3 on auth forms.
- Four roles — **Super Admin**, **Admin** (manages their group's members), **Instructor**, **Student** —
  plus unauthenticated **guests** in live sessions.
- **Silent session renewal**: a short-lived (15-minute) access token backed by a rotating, httpOnly-cookie
  refresh token, so a student is never logged out mid-exam or mid-live-session. Refresh-token reuse (a sign
  of a stolen cookie) revokes every session for that account automatically.
- Bcrypt password hashing, strength rules, and timing-safe handling that doesn't reveal whether an email is
  registered.

### Analytics
- Per-assessment: accuracy per objective, hardest questions, score distribution, difficulty reached, every
  student's full answer history, an **integrity column** with a per-attempt proctoring timeline, and
  CSV/Excel export.
- Platform-wide (Super Admin): users by role, assessments, attempts, AI usage and quota per key, and (when
  Google Classroom is enabled) connected teachers, linked courses, and grade-sync success rate.

### Plans and usage limits
- **Free / Pro / Institution** tiers metering assessments per month, enrolled students, AI questions per
  month, live-session size and storage, assigned by the Super Admin to a user or a whole group.
- Limits only block *new* work — a running exam or live session is never interrupted.

### Accessibility, PWA and polish
- Installable as a **PWA** with an offline page; **low-bandwidth mode**; a **dyslexia-friendly font**;
  **read-aloud** (where the device has a voice for the exam's language); full keyboard answering.
- A help center and first-run tour per role; in-app feedback and a public contact form; Terms of Service and
  Privacy Policy; a landing page with plans and contact.
- In-app notifications for results-ready, roster-synced, reconnect-needed, and more.

### Multilingual and right-to-left
- Full interface and content support for **English, Urdu, Arabic and Persian**, with correct RTL layout
  throughout (not just translated labels inside an LTR layout) — emails and PDF reports follow the same
  language.
- **Sindhi** is available as a fifth interface language; it is honestly marked partial — see
  [PROJECT_DOCUMENTATION.md §12](PROJECT_DOCUMENTATION.md#12-known-limitations-and-future-work) for the exact,
  verified gaps.

---

## Repository layout

| Folder | What it is |
|---|---|
| `backend/` | REST API, Socket.IO and background jobs: Node.js + Express, PostgreSQL with pgvector, pg-boss, Gemini/Groq, Cloudflare R2 (or local disk), Brevo/Resend email, Puppeteer PDFs, the Google Classroom integration |
| `frontend/` | Single-page app (installable PWA): React 19 + Vite + Tailwind CSS 4 + Zustand + react-i18next |
| `docs/` | Phase 3 evidence (load-test scripts, browser/accessibility checks), quick-start guides (EN/UR, Markdown and PDF), translation review lists |

This is an npm workspaces monorepo: run every command below from this folder (the repository root).

## Documents

| Document | For |
|---|---|
| **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)** | **The complete technical reference**: every feature's internals, algorithms, database schema + ER diagram, API, security, tech stack rationale, test/load results, deployment, SRS mapping, known limitations |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Deploying on Render + Neon + Cloudflare R2 + Brevo, step by step |
| [USER_MANUAL.md](USER_MANUAL.md) | Every feature, role by role |
| [DEMO_SCRIPT.md](DEMO_SCRIPT.md) | A 10-minute demo, with `npm run seed:demo` |
| [TRACEABILITY.md](TRACEABILITY.md) | SRS requirements → code → tests → status |
| [GOOGLE_CLASSROOM.md](GOOGLE_CLASSROOM.md) | Setting up the optional Google Classroom integration |
| `docs/quickstart/` | One-page guides for instructors and students (English, Urdu) |
| `PHASE3_REPORT.md`, `FINAL_STATUS.md`, `CLASSROOM_REPORT.md` | Delivery reports: what was built, measured, and what's still open, by phase |

---

## Local setup

Prerequisites: **Node.js 22.13+**, **PostgreSQL 14+ with pgvector** (a Neon database works; or
`docker compose -f backend/docker-compose.yml up -d db` for a local one on port 5433), and keys for Gemini
(Groq optional), Firebase (Google sign-in), reCAPTCHA v3, and an email provider (Gmail SMTP is fine locally).

```bash
cp backend/.env.example backend/.env       # fill in every value; each variable is described in the file
cp frontend/.env.example frontend/.env
npm install
npm run migrate                            # create/update the schema (only applies what is missing)
npm run create-super-admin --workspace backend
npm run dev                                # backend + frontend
```

Open **http://localhost:5173** (API on **http://localhost:5001**, health check `/api/health`). Locally, files
go to `backend/storage/` (`STORAGE_DRIVER=local`), embeddings use the local model
(`EMBEDDING_PROVIDER=local`), and OCR uses Tesseract. Production uses R2, Gemini embeddings and Gemini OCR to
stay under 512 MB (see DEPLOYMENT.md). Google Classroom is entirely optional — leave `GOOGLE_CLIENT_ID`
empty to disable it (see GOOGLE_CLASSROOM.md to enable it).

The backend refuses to start if a required variable is missing, and names it. Never commit `.env` files.

---

## How it fits together

- **Background jobs** (objective extraction, question-pool generation and top-up, resource re-chunking and
  re-embedding, Google Classroom grade sync) are pg-boss jobs stored in Postgres, run inside the API process
  by default (`RUN_WORKER_IN_PROCESS=true`, one at a time in production). Unfinished work resumes
  automatically after a restart — nothing is lost.
- **Live sessions** keep all state in Postgres; Socket.IO only pushes change notifications, so a reload, a
  dropped connection, or a server restart loses nothing. Correct answers leave the server only at reveal.
- **Sessions never drop mid-exam**: a short-lived access token renews itself silently via a rotating refresh
  token, so a student working through a long exam or a teacher running a live session is never logged out
  from under them.
- **AI keys**: list Gemini keys in `GEMINI_API_KEYS` (comma-separated) and optionally `GROQ_API_KEY`. Calls
  rotate over the Gemini keys with free quota left; a key that returns a 429 cools down and the next one is
  tried, then Groq (text tasks only). The Super Admin dashboard shows usage per key against the free limits.
- **Files** are private and served through links that expire (5 minutes; question images 1 hour).
- **Email** goes through Brevo or Resend over HTTPS (Render's free tier blocks SMTP); Gmail SMTP for
  development.
- **Google Classroom**, when enabled, uses each connecting instructor's own tokens for every Google API call;
  Gradix-side authorization (who may manage a linked group) is checked separately.

---

## Tests and checks

```bash
npm test             # backend: Jest + Supertest (in-process PGlite with pgvector; all external services faked)
npm run lint         # ESLint (backend + frontend) and the translation check
npm run i18n:check   # translation check only
npm run build        # production build of the frontend
```

Current state: **390 tests across 29 files** (389 passing, 1 opt-in-only skipped), and **1,435 translation
keys across 143 files**, all five locales checked for completeness. GitHub Actions runs all four commands
above on every push and pull request — no secrets or external services required, since every AI, email and
storage call is faked in tests. `YOUTUBE_LIVE_TEST=true npm test -- tests/youtube.live.test.js` runs the one
opt-in test that hits the real YouTube service.

There is no automated frontend test suite; the frontend is instead verified with Puppeteer browser-check
scripts covering live sessions, engagement features, new question types, and a 336-capture
screenshot/accessibility pass across every page, 3 widths and 4 languages (see `docs/phase3-evidence/` and
[PROJECT_DOCUMENTATION.md §9](PROJECT_DOCUMENTATION.md#9-testing)).

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` / `dev:backend` / `dev:frontend` | Development servers |
| `npm run build` | Frontend production build |
| `npm run migrate` | Apply database migrations |
| `npm run seed` | Sample accounts for development |
| `npm run seed:demo` | Demo data for DEMO_SCRIPT.md (uses the real AI keys) |
| `npm run backup` / `npm run restore -- <key>` | Logical backup to storage / restore it |
| `npm run storage:migrate --workspace backend` | Move cached reports (and local files, `--copy-local`) into the configured storage |
| `npm run rechunk` | Re-process older resources |
| `npm run worker` | Optional separate job worker (with `RUN_WORKER_IN_PROCESS=false`) |

Developer tools: `node backend/scripts/translateUi.js <lang>` fills missing UI strings from English with
Gemini (listed in `docs/translation-review-<lang>.md` for native review); `node frontend/scripts/add-strings.mjs <file.json>`
merges strings.

## Troubleshooting

- **"Reading your material…" never ends**: the log must show `[jobs] running … job type(s)` at startup; after
  3 minutes the page offers **Try again**.
- **"Every AI key has reached its free daily limit"**: add keys from other Google accounts or wait for the
  reset time shown on the Super Admin dashboard. Published pools keep working.
- **Network errors in the browser**: `VITE_API_URL` must point at the API (ending in `/api`) and
  `FRONTEND_URL` must be the site's exact address (CORS).
- **"Waking up the server…"**: the free Render instance was asleep; requests retry by themselves for up to
  ~90 s.
- **Google Classroom features missing**: expected if `GOOGLE_CLIENT_ID` is unset — the integration is
  optional by design. See GOOGLE_CLASSROOM.md to enable it.
