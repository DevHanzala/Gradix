# Gradix — Project Documentation

This document describes Gradix as it exists in the code today. It is written for the FYP team and for viva
preparation. Every claim below was checked against the current source code, the test suite, or the project's
own technical reports (`README.md`, `TRACEABILITY.md`, `DEPLOYMENT.md`, `USER_MANUAL.md`, `PHASE3_REPORT.md`,
`FINAL_STATUS.md`, `CLASSROOM_REPORT.md`, `DEMO_SCRIPT.md`). Where an older report's claim is now out of date
(for example, an earlier report said JWT sessions had no refresh token — that has since been built), this
document states the current, correct position and says so. Anything not fully finished is marked **Partial**
or **Not done**, never described as complete. No secret or credential value appears anywhere below — only
the *names* of environment variables.

---

## 1. Project summary

### The problem

Most classroom quiz tools (Kahoot, Quizizz/Wayground, Socrative, Google Forms quizzes) give every student
the **same questions in the same order**. In a classroom with phones, screens visible to neighbours, or a
shared device, that makes copying trivial, and a quiz offers no real evidence of what one specific student
knows. Separately, these tools are built English-first: Urdu, Arabic, Persian and Sindhi classrooms get, at
best, a translated interface, never questions that were *written* in their language, and never proper
right-to-left (RTL) layout throughout.

Gradix addresses both problems at once: it builds a **different, AI-generated question pool for every
assessment**, serves each student a set assembled so that students don't share identical papers, adapts
question difficulty to each student's performance as they answer, and does all of this **natively in
English, Urdu, Arabic and Persian** (with Sindhi as a partial fourth RTL language — see §12), with full RTL
layout, not just translated strings.

### Objectives (from the project's SRS)

The system requirements (`TRACEABILITY.md`) define eleven functional requirement groups that frame what
Gradix set out to build:

1. **FR-1** — unique, AI-generated questions per student, grounded in the instructor's own material.
2. **FR-2** — adaptive difficulty that reacts to how a student is doing during the exam.
3. **FR-3** — a genuinely multilingual, RTL-correct interface and question content.
4. **FR-4** — printable exam papers (PDF/Word) for classrooms without devices.
5. **FR-5** — negative marking, configurable per question block.
6. **FR-6** — learning pathways: per-objective results, a study plan, and unlimited practice.
7. **FR-7** — role-based access (Super Admin, Admin, Instructor, Student, live-session guest).
8. **FR-8** — minimal-input assessment creation (a prompt and/or an upload is enough to start).
9. **FR-9** — session security and exam integrity.
10. **FR-10** — a reusable resource library (uploaded files, links, public sharing).
11. **FR-11** — analytics for instructors and the platform.

### Target users

- **Instructors** (school/college/university teachers) who want to generate exams quickly from material they
  already have, without hand-writing dozens of unique questions, and who need confidence that students are
  not simply copying each other's answers.
- **Students**, including those who are more comfortable in Urdu, Arabic or Persian than in English, who need
  clear instructions, fair timing, and results they can act on (not just a score).
- **Admins and Super Admins** who manage institutional accounts, groups, plans and oversight across many
  instructors.
- **Guests** — anyone with a session code, for live classroom quizzes, with no account required.

### How Gradix differs from Wayground (Quizizz) and Socrative

What Gradix already matches from their "core" feature set: live sessions joined by code or QR, guest
participation, both teacher-paced and student-paced play, a leaderboard, podium, team races, quick polls, and
exit tickets (Socrative's signature feature), a projector view, CSV result exports, and printable papers.

What Gradix has that they do not:
- Question pools **written natively** in Urdu, Arabic and Persian — not the same English questions translated.
- A **different full question set per student**, assembled from a shared pool with a uniqueness rule (§3.2).
- **Adaptive difficulty** that changes the next question based on the student's last few answers, with a
  difficulty-weighted final score.
- **Objective-based study plans and unlimited AI practice** after results, in the student's own language.
- **RTL layout throughout** the product (not just translated labels inside an LTR layout).
- A **Google Classroom integration** (roster import/sync, posting coursework, grade sync) — this was built
  after `FINAL_STATUS.md` was written, which is why that report still lists "no LMS integration" as a gap;
  it is no longer accurate (see §11 and §12).

What Wayground and Socrative still have that Gradix does not (honestly, from `FINAL_STATUS.md`'s own gap
analysis, still accurate): a public library of ready-made quizzes, more question types (ordering,
drag-and-drop, hotspot, math-equation input, audio/video answers, AI-graded open-ended answers), game
extras (power-ups, avatars, music/meme themes), SSO beyond Google sign-in, a payment/checkout flow, and —
simply — years of scale and a mobile app. Gradix has been load-tested to 400 concurrent simulated students on
a single local database connection (§9), not millions of real users.

---

## 2. Features by module

Each entry: what it does for the user, how it works internally, and its current limits.

### 2.1 Accounts, roles and session security

- **What**: sign-up/login by email+password or Google sign-in, email verification, password reset, a
  15-minute access token that renews itself silently via a rotating refresh token, so a student is never
  logged out mid-exam or mid-live-session; roles are Student → Instructor → Admin (own group) → Super Admin
  (everything).
- **How**: `backend/services/auth.service.js` issues a short-lived JWT access token plus a random refresh
  token (hashed with SHA-256 before storage in `refresh_tokens`; the raw token only ever lives in an httpOnly,
  `SameSite` cookie). `POST /api/auth/refresh` rotates it — the old hash is marked `revoked_at`/`replaced_by_hash`
  and a new one issued; if a *already-rotated* token is presented again (token reuse — a sign of a stolen
  cookie), every refresh token for that user is revoked, forcing re-login everywhere. The frontend's
  `authStore.js`/axios interceptor retries a failed request once after a silent refresh, so the student never
  sees a forced logout while an exam is open. Passwords are hashed with bcrypt (cost 12); a login with an
  unknown email still runs a dummy `bcrypt.compare` so the response time can't reveal whether the account
  exists. Role checks use `authorizeRoles(...)` in `backend/middleware/authMiddleware.js`.
- **Limits**: no SSO beyond Google (Firebase); no self-service email-change flow (`TRACEABILITY.md`'s
  FR-9.6-adjacent gap, still true today).

### 2.2 Resource library

- **What**: instructors upload PDFs, Word, PowerPoint, text files and images (scanned pages are OCR'd), or add
  a web page or YouTube link, as source material for assessments. Identical files are not stored twice.
  Resources can be marked public for other instructors to reuse.
- **How**: `backend/services/resource.service.js` + `backend/services/rag/` handle extraction (pdf-parse,
  `office-text-extractor`, `@mozilla/readability` for web pages, Tesseract or Gemini Vision for OCR),
  deduplication by content hash, chunking into `resource_chunks`, and embedding each chunk (384-dimension
  vectors, local `multilingual-e5-small` model in development, Gemini embeddings in production). Originals
  are kept in private storage (R2 in production, local disk in development) and only ever served through a
  short-lived signed link.
- **Limits**: YouTube transcripts cannot be fetched server-side any more — YouTube blocks it — so an
  instructor must paste the transcript as a text file instead (clear `TRANSCRIPT_BLOCKED` error). Duplicate
  detection is exact-hash only (a re-upload with one changed character is treated as new). Search is
  text-only, not semantic.

### 2.3 Assessment creation, objectives and publishing

- **What**: an instructor creates an assessment from a title, an optional prompt, and/or uploaded/linked
  material. Gradix extracts learning objectives in a few seconds, lets the instructor edit/reorder/weight
  them, builds a blueprint of exactly how many questions of each type test each objective, then generates a
  native-language question pool per chosen language and publishes.
- **How** (the extraction + RAG pipeline, step by step — see §3.1 for the full algorithm): material is
  chunked and embedded; a representative sample of chunks is summarized by an LLM call (Gemini, with Groq as
  a text-only fallback on quota/429) to propose learning objectives; the rest of the material finishes
  embedding in the background so the instructor isn't blocked waiting. `backend/services/objectives.service.js`
  drives this; `backend/services/blueprint.js` turns the (possibly edited) objective list plus the
  instructor's question-type blocks into an exact, ordered list of question "slots" per student, spreading
  objectives and types evenly and distributing a fixed difficulty mix (10/20/40/20/10% across difficulty
  1–5) for non-adaptive exams.
- **Limits**: an objective with zero questions in the blueprint blocks publishing unless the instructor
  explicitly confirms "publish anyway"; adaptive-difficulty thresholds are fixed constants, not tuned against
  real student performance data (`services/engine/adaptiveConfig.js`, §3.3).

### 2.4 Question pool and bank

- **What**: for each chosen language, a pool of AI-written questions is generated — enough that students
  taking the exam get meaningfully different full question sets, not just different orderings. Instructors
  can browse the bank by objective/difficulty/language/type, edit a question (which saves a new version),
  regenerate one, approve/retire questions, or write their own by hand, including images on MCQ questions and
  options.
- **How**: see §3.2 for the full algorithm (`backend/services/pool/pool.service.js`,
  `backend/services/questions/generator.js`, `backend/services/questions/validation.js`). In short: questions
  are generated per objective directly in the target language (never translated), validated for format,
  script and "does the stem leak the answer", de-duplicated by both exact-text hash and embedding similarity,
  and served to students one slot at a time with rules that stop a student repeating a question and stop two
  students ending up with an identical full set.
- **Limits**: uniqueness of the *whole* question set between two students is only strictly enforced at the
  last slot of the exam (two students can share most, but not all, of their questions — see §3.2 limits);
  under heavy simultaneous load a student can occasionally see a `POOL_EXHAUSTED` message and need to retry.

### 2.5 Exam taking (student)

- **What**: one question at a time, each with its own server-side timer; multiple choice, true/false, short
  answer, fill-in-the-blank and matching questions; answers autosave; a dropped connection or page reload
  resumes exactly where the student left off; one attempt only; results, per-objective breakdown, a
  difficulty path (for adaptive exams), a weak-area list, an AI study plan, unlimited practice, and a
  downloadable PDF report, all in the student's own language.
- **How**: `backend/services/studentAssessment.service.js` is the core engine — it never trusts the client for
  timing, correctness, or which question comes next; every one of those is computed server-side from the
  attempt's stored state. See §3.3 for adaptive difficulty and scoring, and §3.4 for how answers across five
  different scripts are graded consistently.
- **Limits**: see §3.3's noted scoring asymmetry for partial-credit matching questions under adaptive
  weighting — a real, if minor, inconsistency found while writing this document (not previously documented).

### 2.6 Printed papers

- **What**: PDF or Word export, one paper for the whole class or a different paper per student (labelled A,
  B, C…), with a header (institute, teacher, subject, date/time, notes) and a combined answer key.
  Fill-in-the-blank prints as lines to fill in; matching as two columns; images are embedded.
- **How**: `backend/services/paper/` renders PDF via Puppeteer (Chromium headless shell, to keep memory low)
  and Word via the `docx` library.
- **Limits**: Word export's exact appearance depends on fonts installed on the machine that opens it.

### 2.7 Live classroom sessions

- **What**: a teacher starts a live quiz; students and guests join by a 6-digit code or QR code; questions can
  come from an assessment's bank (same question for everyone, or a different one per student) or a quick
  AI-generated set on a topic; teacher-paced or student-paced; game mode with points/streaks/leaderboard/
  podium, team races (2–6 teams), quick polls and exit tickets; a projector view for the classroom screen.
- **How**: see §3.5. All state lives in Postgres (`live_sessions`, `live_participants`, `live_questions`,
  `live_answers`); Socket.IO (`backend/services/live/realtime.js`) only *notifies* clients that something
  changed — the client then re-reads the authoritative state over REST. A reload, a dropped socket, or a
  server restart loses nothing, because nothing important was ever held only in memory.
- **Limits**: 300 participants per session by default (lower if the instructor's plan caps it); a small
  question bank in "unique per student" mode is reused cyclically rather than running out.

### 2.8 Proctoring and exam controls

- **What**: four levels — off, record events only, record and show the student a warning, or record/warn and
  auto-submit after a configurable number of events. Recorded events: leaving the tab, leaving fullscreen,
  and copy/paste/right-click attempts. **No camera or microphone is ever used** — this is explicit, documented
  "light" proctoring, not surveillance. Also: exam windows (opening/closing time, a late-join cutoff, a
  displayed time zone), per-student extra time (×1.25/1.5/2/3), and per-student option shuffling.
- **How**: `backend/services/examControls.js` + `frontend/src/components/exam/ProctoringGuard.jsx` for
  capture, `recordAttemptEventService` in `studentAssessment.service.js` for server-side enforcement (see
  §3.6). The proctoring level is frozen onto the attempt the moment it starts, so an instructor changing the
  setting mid-exam cannot retroactively affect an attempt already running.
- **Limits**: because detection is client-reported (there is no camera), a technically determined student
  could suppress the reporting code; this is a known, accepted trade-off for a "no-camera" product, not an
  oversight.

### 2.9 Analytics

- **What**: for instructors — accuracy per objective, hardest questions, score distribution, difficulty
  reached per student, every student's full answer history, an "integrity" column (recorded events,
  whether auto-submitted) with a per-attempt timeline, CSV/Excel export. For Super Admin — platform-wide
  stats (users by role, assessments, attempts), AI usage per key against free-tier limits, and (if Google
  Classroom is enabled) connected teachers, linked courses, and grade-sync success rate.
- **How**: `backend/services/instructorAssessmentAnalytics.service.js`, `backend/services/platformStats.service.js`.
- **Limits**: no per-question discrimination index (a standard psychometric measure of how well a question
  separates strong from weak students) — listed as a gap in `FINAL_STATUS.md` and still true.

### 2.10 Google Classroom integration

- **What**: fully optional — if `GOOGLE_CLIENT_ID` is unset, every Classroom route 503s and no Classroom UI
  renders; nothing else about Gradix changes. When enabled: an instructor connects their own Google account;
  imports a Classroom course as a matching Gradix group (students matched by email, unmatched ones invited);
  "Sync roster" re-reads the Classroom roster later; a published assessment can be posted as Classroom
  coursework with a due date from the exam window; grades sync back automatically or on demand, scaled to
  the coursework's max points, from either the adjusted or raw score.
- **How**: see §3.7 for the full flow (`backend/services/integrations/googleClassroom/`). Google tokens are
  stored AES-256-GCM encrypted (`backend/helper/tokenCrypto.js`), never serialized into any API response.
- **Limits**: a posting always assigns the *whole* class (no per-student assignment); while a Google Cloud
  project's OAuth consent screen is still in "Testing" mode (the default for a new integration), Google
  itself expires the refresh token after 7 days, requiring the instructor to reconnect — a Google platform
  limit, not a Gradix bug. `render.yaml` (the one-click Render deployment Blueprint) does not yet list
  Classroom's four environment variables, so a deployer who wants this feature must add them by hand — a
  real, small gap, not previously documented.

### 2.11 Plans and usage limits

- **What**: Free / Pro / Institution tiers meter assessments created per month, enrolled students, AI
  questions generated per month, live-session size, and storage — assigned by the Super Admin to a user or a
  whole group (a user gets the better of their own plan and their group's). Limits block *new* work only; a
  running exam or live session is never interrupted by hitting a limit.
- **How**: one file, `backend/config/plans.js`, defines every limit; `backend/services/plans.service.js`
  meters and enforces them.
- **Limits**: there is no payment gateway. Plans are assigned by hand by the Super Admin; the prices in
  `plans.js` (PKR) are placeholders, not a real checkout.

### 2.12 Notifications, feedback, help and accessibility

- **What**: in-app notifications (results ready, roster synced, reconnect needed, etc.); in-app feedback and a
  public contact form reaching the Super Admin inbox; a help center and first-run tour per role; low-bandwidth
  mode, a dyslexia-friendly font, read-aloud (where the device has a voice for the exam's language),
  keyboard answering; installable as a PWA with an offline page.
- **How**: `backend/services/notification.service.js`, `frontend/src/components/help/*`,
  `frontend/src/store/preferencesStore.js`, `frontend/public/*` (manifest + service worker).
- **Limits**: Sindhi is a partially translated fifth interface language — see §12 for the two concrete,
  verified gaps (missing strings, and a database constraint that currently rejects it as a saved preference).

---

## 3. Key algorithms, step by step

### 3.1 Learning-objective extraction and RAG

1. **Ingest**: uploaded files are downloaded from private storage; text is extracted (native text for
   PDFs/Office files where possible; OCR — Tesseract locally, Gemini Vision in production — for scans).
2. **Chunk**: extracted text is split into `resource_chunks`, each tagged with a `chunking_version` (version 1
   was the original fixed-size, English-only chunking; version 2 is the current chunking).
3. **Sample-then-background embed**: for a large document, only a representative *sample* of chunks is
   embedded synchronously so objective extraction can start within seconds; the remaining chunks finish
   embedding as a background job. This was a deliberate speed fix (see the git history around "Speed up
   objective extraction") — the old behavior embedded every chunk before anything else could happen, which
   made a 50-page PDF take minutes before the instructor saw anything.
4. **Propose objectives**: the embedded sample is sent to an LLM (Gemini first; Groq as a text-only fallback
   on a 429/quota error) with a prompt asking for the material's learning objectives. The job queue
   (pg-boss, stored in Postgres) tracks progress in `assessments.objectives_progress` so the instructor's UI
   can show real steps ("Analysing N passages…") instead of one spinner.
5. **Retrieve at generation time**: later, when a specific objective needs questions, `objectiveContext()`
   (`backend/services/questions/generator.js`) retrieves the top-4 most relevant chunks by cosine similarity
   (pgvector, HNSW index, `vector_cosine_ops`) to that objective's text, unioned with the exact chunks the
   objective was originally extracted from, capped at 6 chunks total — this is the "RAG" (retrieval-augmented
   generation) step: the question-writing LLM call is grounded in real passages from the instructor's own
   material, not just the objective's short text.
6. **Fallback**: if retrieval or the original source chunks are both empty, the prompt falls back to just the
   instructor's own topic/prompt text with no grounding passages — a materially weaker mode worth knowing
   about, not previously documented elsewhere.

### 3.2 Question pool generation and per-student uniqueness

1. **Publish** locks the assessment, requires objectives to be ready, and enqueues one `pool.fill` background
   job per chosen language (`backend/services/pool/pool.service.js`). Each job is keyed so only one fill per
   assessment+language ever runs at once.
2. **Sizing**: `backend/services/blueprint.js` turns the objective list + the instructor's question-type
   blocks into exact per-student "slots" (objective, type, difficulty), spread evenly across the exam rather
   than clustered. `backend/services/pool/targets.js` then over-generates each bucket (the minimum needed by
   one student, grown until the number of *combinatorially distinct full sets* reaches at least 30 — the
   `POOL_MIN_DISTINCT_SETS` setting) before the language is marked ready to publish.
3. **Generation**: for each objective, up to 10 questions are requested per LLM call, written **natively** in
   the target language (the prompt explicitly forbids translating from English), validated for the right
   question-type shape, correct script (Latin vs. Arabic-script codepoint ratio — this one check covers
   Urdu, Arabic and Persian, since they share a script range), exactly one correct MCQ answer, and that the
   stem doesn't leak the answer verbatim.
4. **De-duplication**: a new question is rejected if its exact-text hash already exists in the pool, or if
   its embedding is ≥0.95 cosine-similar to an existing pool question — catching near-duplicates, not just
   exact repeats.
5. **Serving one student one question**: `selectPoolQuestion()` excludes any question already served to this
   attempt, then only on the *final* slot checks whether picking a candidate would make this student's
   complete question set exactly match another student's (`otherStudentSets()`). If the pool is empty for a
   bucket, one question is generated on demand (bounded to 2 concurrent generations and a 20-second timeout,
   to protect memory); failing that, the system searches nearby difficulties of the same objective/type
   before giving up with a "try again" error.
6. **Known limit, stated plainly**: two students' sets can be identical except for their very last question —
   full-set uniqueness is only strictly checked once the set is complete, by construction. The pool also
   keeps refilling itself in the background while an exam window is open (`topUpIfLow`), not only at publish
   time.

### 3.3 Adaptive difficulty and difficulty-adjusted scoring

- Every student starts at difficulty 3 of 5. After each answered question, a performance score from 0–1 is
  computed (`backend/services/engine/adaptiveConfig.js`): 0 for wrong/unanswered/timed-out; for a correct
  answer, 1 minus a small penalty for answering slowly (full marks for anything in the first half of the
  allotted time, down to 0.7 at the very last instant).
- A **recency-weighted rolling average of the last 3 performances** (weights 1, 1.5, 2 — most recent weighted
  highest) decides difficulty movement: once at least 2 values are in the window, an average ≥0.75 moves
  difficulty up one level (capped at 5), ≤0.4 moves it down one level (floored at 1). The window resets after
  every level change, so a single lucky or unlucky pair of answers can't cause two jumps in a row.
- Nothing about this state is stored directly — the whole rule is **replayed from scratch** each time from the
  student's already-graded answers in the database, matching Gradix's general "no server-side session state"
  design (safe across restarts and multiple server instances).
- **Final score**: a fully-correct answer contributes `positive_marks × difficulty_weight` to the "adjusted"
  score (weights 0.6/0.8/1.0/1.2/1.4 for difficulty 1–5), capped so the adjusted percentage never exceeds
  100%. The **raw** score (unweighted, exactly as negative marking produces it) is also kept and shown
  alongside the adjusted one.
- **A real inconsistency found while researching this document**: a matching question with partial credit
  (e.g. 3 of 4 pairs correct) earns real partial credit in the *raw* score, but because it isn't `fully`
  correct, the *adjusted* (difficulty-weighted) score treats it as contributing exactly zero — identical to a
  completely wrong answer. This looks unintentional rather than a documented design choice, and is worth a
  look before this is presented as fully correct.

### 3.4 Negative marking and Unicode-correct grading

- Each question block carries its own positive and negative marks, set by the instructor; an unanswered
  question always scores exactly 0 — never a penalty. A wrong answer loses the configured negative mark
  (stored and always applied as a magnitude, so there's no way to accidentally make it add points). A
  student's overall raw score is floored at 0, even if some individual questions scored negative.
- **Across five scripts** (English, Urdu, Arabic, Persian, and partially Sindhi), every comparison goes
  through one normalization function, `normalizeText()` (`backend/utils/grading.js`): Unicode NFC
  normalization, strips the Arabic *tatweel* elongation character, locale-aware lower-casing, strips
  punctuation, collapses whitespace. True/false recognizes words in all four main languages (e.g. `درست`,
  `صحيح`, `بله` alongside `true`/`yes`). Short answers can be graded against a plain model answer or a rubric
  of "concepts", each with several acceptable phrasings. Fill-in-the-blank accepts a list of acceptable
  answers per blank. Matching can award partial credit per correctly-paired item, or require every pair
  correct, depending on how the question was authored.
- **Noted limit**: Arabic/Urdu diacritics (harakat) are not stripped — only the tatweel elongation mark is —
  so a fully-vowelled and an unvowelled answer are treated as different strings unless both were listed as
  accepted phrasings.

### 3.5 Live sessions (Socket.IO over a stateless store)

- Every piece of session state (current question, deadline, who has answered, scores, streaks, teams, polls)
  lives in Postgres tables (`live_sessions`, `live_participants`, `live_questions`, `live_answers`,
  `live_polls`). Socket.IO's only job is to tell connected clients "something changed" so they re-fetch the
  authoritative state over REST — this is why a reload, a dropped socket, or even a full server restart loses
  nothing: on boot, the server re-arms every still-running session's timers straight from its stored
  deadline.
- Teacher-paced sessions share one `current_index`/`phase` across everyone; student-paced sessions give each
  participant their own pace with one overall end time. A question closes either when everyone has answered
  or when its deadline passes (a 750ms grace period tolerates network latency). The correct answer is
  structurally excluded from every response until the server itself decides it's time to reveal — never
  sent early by construction, not by a client-side check.
- **Scoring**: a correct answer earns `500 + up to 500 more for speed + up to 500 more for a streak`; a streak
  resets on any wrong or missed answer. Join codes are 6 digits with up to 20 retries on a collision. CSV
  exports escape leading `=`/`+`/`-`/`@` characters to block a spreadsheet formula-injection attack, and
  prepend a UTF-8 byte-order mark so Urdu/Arabic nicknames display correctly when opened in Excel.

### 3.6 Proctoring enforcement (server-authoritative)

- The browser reports four kinds of event — leaving the tab, losing window focus, leaving fullscreen, and
  copy/paste/right-click attempts (which are blocked for *every* graded exam regardless of proctoring level,
  but only *reported* to the server when proctoring is switched on).
- The server never trusts the client for the consequence: `recordAttemptEventService` re-checks that the
  attempt is still in progress and that proctoring isn't off, atomically increments a violation counter, and
  only for the strictest "auto-submit" level does it end the attempt once the instructor's configured
  threshold is reached. The proctoring level itself is frozen onto the attempt at start time, so a mid-exam
  settings change by the instructor cannot retroactively change what's already running.
- Exam windows and extra time are likewise enforced only server-side: the opening/closing time and late-join
  cutoff are checked once, at attempt start, using absolute timestamps (the displayed time zone is cosmetic,
  not part of the comparison); an attempt already running is never cut off later. A per-student extra-time
  multiplier is read from the enrollment record and applied to every question's duration when the attempt's
  plan is built — the client never supplies or can alter this number.

### 3.7 Google Classroom sync

1. **Connect**: an instructor runs a server-side OAuth2 flow (offline access, explicit scope list); tokens are
   encrypted at rest (AES-256-GCM) and refreshed automatically; an `invalid_grant` response flips the
   connection to `needs_reconnect` and notifies the instructor.
2. **Import**: the instructor's own *active* Classroom courses are listed; importing one creates or updates a
   linked Gradix group, matching students by email (case-insensitive) — an unmatched student is invited by
   email and created as a pre-verified account (the Classroom roster grant is treated as Google's own
   attestation of that address). "Sync roster" later adds/removes members to match Classroom, keeping a
   removed student's past results.
3. **Post**: a published assessment becomes Classroom "CourseWork" with a due date taken from the exam
   window; re-posting after an edit patches the same CourseWork instead of creating a duplicate.
4. **Grade sync**: per posting, the instructor chooses automatic or manual sync, draft or assigned-and-returned
   grading, and adjusted-vs-raw score as the basis; the score is scaled to the coursework's max points and
   clamped to `[0, max]`. Sync runs as a pg-boss job reusing the project's existing retry/backoff for
   Google's 429 responses — safe to re-run because syncing a grade twice is idempotent. A student not
   enrolled in the Classroom course is logged as `not_in_course`, distinct from a real error.
5. **Security**: only the connecting instructor's own tokens are ever used for Google API calls (not the
   acting admin/super-admin's — they get Gradix-side oversight instead, via group membership checks); students
   have no Classroom routes at all; disconnecting deletes the stored tokens immediately (nothing already
   posted to Classroom is affected).

---

## 4. Architecture

### Components

- **Frontend**: a single-page React 19 app (Vite build, Tailwind CSS 4, Zustand for state, react-i18next for
  the 5 languages/RTL, Zod for client-side validation), served as a static site, installable as a PWA.
- **Backend**: one Node.js/Express process that serves the REST API, runs the Socket.IO server for live
  sessions, and (by default, `RUN_WORKER_IN_PROCESS=true`) also runs the pg-boss background-job worker — all
  three in the same process to fit Render's 512 MB free tier.
- **Database**: a single PostgreSQL instance (with the `pgvector` extension) holds everything — application
  data, the job queue (pg-boss's own `pgboss` schema), and vector embeddings for retrieval. There is no
  separate cache, queue, or vector database to operate.
- **External services**: Google Gemini (+ optional Groq fallback) for every AI call; Firebase Admin for
  Google sign-in; Google reCAPTCHA v3 on auth forms; Cloudflare R2 or local disk for file storage; Brevo or
  Resend (HTTPS email APIs, because Render's free tier blocks outbound SMTP) or Gmail SMTP in development;
  optionally the Google Classroom API; optionally Sentry for error monitoring.

```mermaid
flowchart LR
    subgraph Client["Browser / installed PWA"]
        SPA["React 19 SPA<br/>Vite + Zustand + react-i18next"]
    end

    SPA -- "HTTPS REST (JWT access token)" --> API
    SPA <-- "Socket.IO (change notifications only)" --> RT

    subgraph Backend["Single Node.js process (Render Web Service)"]
        API["routes -> controllers -> services"]
        RT["realtime.js (Socket.IO)"]
        Worker["pg-boss worker (in-process)"]
        API --> Repo["repositories<br/>(parameterized SQL)"]
        RT --> Repo
        Worker --> Repo
    end

    Repo --> PG[("PostgreSQL + pgvector<br/>(Neon in production)")]
    Worker -. "job rows, LISTEN/NOTIFY" .-> PG

    API --> AI["Gemini / Groq<br/>(key-pool rotation)"]
    API --> Storage["R2 or local disk<br/>(short-lived signed links)"]
    API --> Email["Brevo / Resend / SMTP"]
    API --> FB["Firebase Admin<br/>(Google sign-in)"]
    API --> CAP["reCAPTCHA v3"]
    API -. "optional" .-> GC["Google Classroom API"]
    API -. "optional" .-> Sentry["Sentry"]
```

### Data flow (a typical exam)

1. Instructor uploads material + creates an assessment → objectives extraction job → instructor edits
   objectives → publish → per-language pool-fill jobs → pool ready → students enrolled.
2. Student starts the attempt → server builds the plan (blueprint slots × difficulty × extra time) → each
   question is served one at a time from the pool (or generated on demand) → answers autosave → server grades
   each answer immediately and recomputes adaptive difficulty for the next slot → on the last question, the
   attempt finalizes, scores are computed, and a study plan + PDF report become available.
3. A proctoring event, a tab switch, or a dropped connection never blocks this flow — each is handled (or
   recovered from) without losing the student's progress, because all of it is already in Postgres.

### Background jobs (pg-boss, resumable, run inside the API process by default)

| Job (queue name) | Purpose |
|---|---|
| `objectives.extract` | Extract learning objectives from uploaded/linked material |
| `pool.fill` | Generate and top up a language's question pool for an assessment |
| resource re-chunk / re-embed sweeps | Background-finish embedding large documents; re-embed after a model change |
| Google Classroom grade sync | Push a posting's grades back to Classroom, with 429 retry/backoff |
| maintenance (e.g. `maintenance.prune-llm-log`) | Housekeeping, e.g. trimming old `llm_usage_log` rows |

Every job handler is required to be idempotent (safe to run twice) because pg-boss can retry a job after a
crash between finishing the work and marking it done — handlers re-check state in the database rather than
assuming they're running for the first time.

---

## 5. Database

PostgreSQL with the `pgvector` extension (enabled in the very first migration). All embeddings are
384-dimensional (`vector(384)`) because both the local development model and the production Gemini embedding
model produce that size — they are not comparable to each other, which is why an `embedding_model` column
sits next to every embedding column. pg-boss manages its own `pgboss` schema automatically; none of its
tables are defined by Gradix's own migrations or queried directly by the application.

### Users / auth

- **users** — every account. `role` (student/instructor/admin/super_admin), `verified`, `provider`/`uid`
  (manual vs. OAuth), `language_preference` (5-char code), `plan`, `deleted_at` (soft delete — anonymized, not
  removed, so results survive).
- **refresh_tokens** — `token_hash` (SHA-256, never the raw token), `expires_at`, `revoked_at`,
  `replaced_by_hash` — the rotation chain that powers silent session renewal (§2.1).

### Assessments, questions and pool

- **assessments** — `status` (draft → objectives_ready → publishing → published), `blueprint` (JSONB plan),
  `adaptive`, `negative_marking`, `exam_settings` (JSONB: proctoring, window, shuffle), `languages[]`.
- **question_blocks** — the instructor's per-type configuration: `question_type`, `question_count`,
  `duration_per_question` (≥30s), `num_options`, `positive_marks`/`negative_marks`.
- **question_pool** — the generated bank: `objective_id`, `question_type`, `difficulty` (1–5), `language`,
  `question_text`/`options`/`correct_answer`, `stem_hash` (de-duplication), `embedding vector(384)`,
  `status` (active/retired), `version`/`previous_version_id` (edit history). A unique index guarantees no two
  *active* questions in the same assessment+language share a stem hash.
- **pool_language_state** — per-language readiness while a pool is filling (`filling`/`ready`/`failed`).
- **assessment_attempts** — one student's attempt: `status`, `current_question_index`, `plan` (blueprint
  snapshot), `current_difficulty`, `raw_score`/`raw_percentage`, `adjusted_score`/`adjusted_percentage`,
  `difficulty_path`, `time_multiplier`, `proctoring_level`, `violation_count`. A unique index enforces **one
  online attempt per student per assessment**.
- **generated_questions** — the exact questions served within one attempt (a snapshot, so editing the bank
  later never changes what a student already saw).
- **student_answers** — one answer per `(attempt, question)`, with `score`, `is_correct`, `time_taken_seconds`.
- **enrollments** — which students can take which assessment, plus `extra_time` (1–3×).

### Resources, chunks and objectives (RAG)

- **resources** — an uploaded file or link; `content_hash` (dedupe), `chunking_version`, `storage_key`.
- **resource_chunks** — `chunk_text`, `embedding vector(384)` (nullable — a chunk can exist before its
  background embedding finishes), with an **HNSW index** (`vector_cosine_ops`) for fast approximate nearest-
  neighbour search.
- **assessment_resources** — which resources feed which assessment.
- **learning_objectives** — `text`, `description`, `weight` (0–10), `sort_order`, `source_chunk_ids[]`.
- **learning_reports** — one per `(attempt, language)`: the AI study plan (JSONB) and the generated PDF's
  storage key.
- **practice_sessions** — ungraded practice question sets, generated fresh, never drawn from the exam pool.

### Live sessions and engagement

- **live_sessions** — `code` (6-digit; unique only among sessions not yet ended), `pacing` (teacher/student),
  `question_mode` (same/unique), `status`, `phase`, `current_index`, `question_deadline`, `ends_at`.
- **live_participants** — `user_id` (nullable — null means guest), `nickname` (unique per active session),
  `team`, `score`, `streak`.
- **live_questions** / **live_answers** — questions as served (shared row or per-participant, depending on
  mode) and each participant's answers, with `response_ms` and `points`.
- **live_polls** / **live_poll_responses** — quick polls and exit tickets; at most one open poll per session.
- **attempt_events** — proctoring signals during a *graded* attempt: `kind` restricted to exactly
  `tab_hidden`/`window_blur`/`fullscreen_exit`/`copy`/`paste`/`context_menu`.

### Google Classroom

- **google_connections** — one per instructor; encrypted tokens, `granted_scopes[]`, `status`.
- **google_course_links** — a Gradix group linked 1:1 to one Classroom course.
- **classroom_coursework_links** — a posted assessment; `max_points`, `sync_mode`, `grade_basis`, `grade_mode`.
- **classroom_grade_sync_log** — per-student sync outcome (`synced`/`pending`/`failed`/`not_in_course`).

### Plans, groups, notifications, feedback, AI usage

- **groups** / **group_memberships** — named cohorts and their members (also what a Classroom course links to).
- **notifications** — `type` + `data` (JSONB); the client renders the message from these, so the row itself
  carries no language-specific text.
- **feedback** — in-app feedback and the public contact form, `kind`, `status` (new/read/done).
- **llm_usage_log** — one row per AI call: `purpose`, `provider`, `model`, token counts, `latency_ms`,
  `key_label` (which rotating key served it — a label only, never the key itself).

### Entity-relationship diagram

```mermaid
erDiagram
    USERS ||--o{ ASSESSMENTS : creates
    USERS ||--o{ REFRESH_TOKENS : owns
    USERS ||--o{ ENROLLMENTS : "enrolled via"
    USERS ||--o{ ASSESSMENT_ATTEMPTS : attempts
    USERS ||--o{ RESOURCES : uploads
    USERS ||--o{ GROUP_MEMBERSHIPS : "member of"
    USERS ||--o| GOOGLE_CONNECTIONS : "may have"
    USERS ||--o{ NOTIFICATIONS : receives

    ASSESSMENTS ||--o{ QUESTION_BLOCKS : defines
    ASSESSMENTS ||--o{ LEARNING_OBJECTIVES : has
    ASSESSMENTS ||--o{ QUESTION_POOL : has
    ASSESSMENTS ||--o{ POOL_LANGUAGE_STATE : "fills per language"
    ASSESSMENTS ||--o{ ASSESSMENT_RESOURCES : uses
    ASSESSMENTS ||--o{ ENROLLMENTS : enrolls
    ASSESSMENTS ||--o{ ASSESSMENT_ATTEMPTS : "attempted via"
    ASSESSMENTS ||--o{ LIVE_SESSIONS : "source for"
    ASSESSMENTS ||--o| CLASSROOM_COURSEWORK_LINKS : "posted as"

    RESOURCES ||--o{ RESOURCE_CHUNKS : "chunked into"
    RESOURCES ||--o{ ASSESSMENT_RESOURCES : "linked via"

    LEARNING_OBJECTIVES ||--o{ QUESTION_POOL : "answered by"
    LEARNING_OBJECTIVES ||--o{ GENERATED_QUESTIONS : "answered by"

    QUESTION_POOL ||--o{ GENERATED_QUESTIONS : "served as"
    QUESTION_POOL ||--o| QUESTION_POOL : "revises (previous_version_id)"

    ASSESSMENT_ATTEMPTS ||--o{ GENERATED_QUESTIONS : contains
    ASSESSMENT_ATTEMPTS ||--o{ STUDENT_ANSWERS : has
    ASSESSMENT_ATTEMPTS ||--o{ ATTEMPT_EVENTS : "reports (proctoring)"
    ASSESSMENT_ATTEMPTS ||--o| LEARNING_REPORTS : "generates"
    GENERATED_QUESTIONS ||--o{ STUDENT_ANSWERS : "answered in"

    GROUPS ||--o{ GROUP_MEMBERSHIPS : has
    GROUPS ||--o| GOOGLE_COURSE_LINKS : "linked to a course"

    GOOGLE_COURSE_LINKS ||--o{ CLASSROOM_COURSEWORK_LINKS : "has postings"
    CLASSROOM_COURSEWORK_LINKS ||--o{ CLASSROOM_GRADE_SYNC_LOG : "syncs per student"

    LIVE_SESSIONS ||--o{ LIVE_PARTICIPANTS : has
    LIVE_SESSIONS ||--o{ LIVE_QUESTIONS : has
    LIVE_SESSIONS ||--o{ LIVE_POLLS : has
    LIVE_PARTICIPANTS ||--o{ LIVE_ANSWERS : submits
    LIVE_QUESTIONS ||--o{ LIVE_ANSWERS : "answered as"
    LIVE_POLLS ||--o{ LIVE_POLL_RESPONSES : has
    LIVE_PARTICIPANTS ||--o{ LIVE_POLL_RESPONSES : submits
```

---

## 6. API

Everything is mounted under `/api`. Access control uses a JWT access token (`Authorization: Bearer …`) read
by `protect`, plus `authorizeRoles(...)` for role checks; several endpoint groups also carry extra rate
limiters (`authLimiter`, `aiLimiter`, `refreshLimiter`, `classroomLimiter`, a live-join limiter).

| Group | Base path | Who can call it | What it covers |
|---|---|---|---|
| Auth | `/api/auth` | Public (signup/login/verify/reset/refresh/logout) → any logged-in user (change password, language) → staff (register a student) → admin/super admin (role/user management) | Accounts, sessions, silent refresh, roles |
| Assessments | `/api/assessments` | Instructor/Admin/Super Admin (owner-scoped); students read their own via enrollment | Create/edit/publish, objectives, pool status, question bank, exam settings, enrollment, printing, question images |
| Resources | `/api/resources` | Instructor/Admin/Super Admin | Upload/search/link resources to assessments, signed download links |
| Student assessment-taking | `/api/taking` | Student only | Start/advance/submit an attempt, save answers, report proctoring events |
| Student analytics | `/api/student-analytics` | Student only | Results, study plan, PDF report, practice |
| Instructor analytics | `/api/instructor-analytics` | Instructor (+ Super Admin for insights/export) | Per-assessment breakdowns, CSV/XLSX export |
| Groups | `/api/groups` | Instructor/Admin read own; Super Admin manages all | Cohorts and memberships |
| Admin | `/api/admin` | Super Admin only | Platform stats |
| Plans | `/api/plans` | Public price list; self for usage; Super Admin to assign | Plan limits and usage |
| Notifications | `/api/notifications` | Any logged-in user | In-app notifications |
| Feedback | `/api/feedback` | Public to submit (rate-limited); Super Admin to read/manage | In-app feedback + contact form |
| Files | `/api/files` | No login — an HMAC-signed, expiring query string instead | Serves local-disk storage only (R2 serves its own signed URLs directly) |
| Live sessions | `/api/live` | Instructor/Admin/Super Admin to run one; no login needed to join (code or a live-specific token) | Create/control a live session; join/answer/poll as a participant |
| Google Classroom | `/api/integrations/google-classroom` | `enabled`/`callback` public; everything else instructor-only (or staff via group membership for group-scoped actions) | Connect, import, post, sync grades |

**Socket.IO** (same server, `backend/services/live/realtime.js`): used only for live sessions. The socket
handshake authenticates with either a live-participant token or a login JWT. The server only ever *pushes a
notification* (`live:state`, teacher-only `live:board`, `live:removed`) telling a client to re-fetch over
REST — every actual state change still goes through the REST endpoints above, so a dropped socket never loses
data.

---

## 7. Security measures

| Measure | How it's enforced |
|---|---|
| Password storage | bcrypt, cost factor 12; a constant-time dummy comparison on an unknown email prevents timing-based account enumeration |
| Password strength | 8–128 characters, must include upper-case, lower-case and a digit, checked on every password-set path |
| Session security | Short-lived (15 min) JWT access tokens + rotating, hashed refresh tokens in an httpOnly cookie; reuse of an already-rotated refresh token revokes every session for that user (theft detection) — see §2.1 |
| Bot/abuse protection | Google reCAPTCHA v3 on auth forms, scored server-side, failing closed (503) if Google's own verification endpoint errors |
| Transport hardening | `helmet()`, `X-Powered-By` disabled, CORS locked to one configured frontend origin with credentials, 10 MB request-body cap |
| Rate limiting | Per-route limiters: auth (20/15min/IP), AI-calling routes (30/15min/user), refresh (120/15min, keyed by the refresh cookie itself so a shared IP can't exhaust another user's quota), Google Classroom (60/15min/user), live-session join (300/min/IP) |
| Role-based access | Exact-role checks on every protected route; a defensive check rejects any unexpected `roles` (plural/array) field before it could silently bypass the check |
| Tenant/ownership isolation | Resource-level checks beyond role (e.g. an assessment's `instructor_id` must match the caller, or they must be Super Admin); another institution's group reports a plain 404, never a 403 — so even membership can't be inferred from the response |
| File access | No storage path is ever handed to a client; every link is HMAC-signed (local) or S3-presigned (R2), expiring after 5 minutes (1 hour for question images), verified with a timing-safe comparison |
| Exam integrity | Correct answers are structurally excluded from the in-progress question payload by an explicit allow-list serializer — not a redaction step that could be missed; one online attempt per student per assessment is a *database*-level unique constraint, not just application logic |
| Secrets at rest | Startup fails loudly if a required environment variable is missing (one aggregated error, not a silent default); Google OAuth tokens are AES-256-GCM encrypted before storage; `.env` files are git-ignored |
| Injection hygiene | All data-carrying SQL goes through parameterized queries (`$1`, `$2`, …); the few dynamic-SQL spots interpolate only fixed, developer-controlled column names from an allow-list, never request input |
| CSV export safety | Leading `=`, `+`, `-`, `@` characters are escaped before export, to block spreadsheet formula injection when a result is opened in Excel |

---

## 8. Tech stack and why each choice was made

### Backend

| Technology | Why |
|---|---|
| Node.js + Express | One language across the stack; a mature, simple routing/middleware model |
| PostgreSQL + pgvector | One database does relational data *and* vector similarity search — no separate vector database to run or pay for |
| pg-boss | A Postgres-backed job queue — no Redis or separate queue service needed, and jobs resume automatically after a restart because their state is already in the same database |
| Socket.IO | Real-time push for live sessions, deliberately used only as a notifier (not a state store), so it can never become a single point of data loss |
| Gemini (+ Groq fallback) | Free-tier capacity across multiple keys, with Groq as a text-only backup when every Gemini key is rate-limited — keeps AI costs at zero for a pilot |
| Puppeteer (headless shell) + docx | PDF and Word export without a paid rendering service; headless *shell* specifically chosen over full Chrome to fit 512 MB of RAM |
| Tesseract.js / Gemini Vision (OCR) | Local Tesseract for development (free, no network); Gemini Vision in production, because running a local OCR model alongside everything else would not fit in 512 MB |
| bcrypt, jsonwebtoken | Industry-standard password hashing and token signing |
| Firebase Admin | Verifies Google sign-in tokens without Gradix handling Google credentials directly |
| AWS SDK (S3 client) for R2 | Cloudflare R2 is S3-API-compatible, so the existing AWS SDK works unmodified, and R2 has no egress fees (important for serving files/images repeatedly) |
| googleapis | Official Google API client, used for the optional Classroom integration |
| node-pg-migrate | Plain, ordered SQL migrations — easy to read and reason about, no ORM abstraction to fight |

### Frontend

| Technology | Why |
|---|---|
| React 19 + Vite | Fast dev server and build; current React features |
| Tailwind CSS 4 | Utility-first styling that makes RTL mirroring (a hard requirement here) far less error-prone than hand-written CSS |
| Zustand | Minimal state management — avoids Redux's boilerplate for a project this size |
| react-i18next | The standard i18n library for React; handles the 5 languages and RTL/LTR switching |
| Zod | Client-side validation that mirrors the backend's own checks, catching bad input before a network round-trip |
| socket.io-client | Matches the backend's Socket.IO server for live sessions |
| firebase (client SDK) | Google sign-in on the frontend, paired with Firebase Admin on the backend |

### Why *not* some obvious alternatives

- **No Redis**: pg-boss keeps the whole stack to one database to operate and back up.
- **No separate vector database** (e.g. Pinecone): pgvector keeps embeddings next to the data they describe,
  in the same transactional database.
- **No payment gateway**: out of scope for a pilot; plans are assigned by the Super Admin by hand.

---

## 9. Testing

### Backend automated tests

- **390 tests total, 389 passing, 1 skipped**, across **29 test files** (28 suites actually run in a normal
  `npm test`; the 29th, `tests/youtube.live.test.js`, is opt-in only — `YOUTUBE_LIVE_TEST=true` — because it
  hits the real YouTube service). This is the current, verified count; `TRACEABILITY.md`'s "334 tests" figure
  is from an earlier point in the project and is now out of date.
- Tests run against an **in-process PGlite instance** (a real Postgres engine with the pgvector extension,
  running embedded — no separate database server needed) and **fake every external service**: AI calls,
  email, file storage, and (for Google Classroom) the `googleapis` client are all mocked. No test ever makes
  a real network call.
- Coverage by area (one file per area, named for what it tests): authentication and session security
  (`auth.test.js`, `sessionExpiry.test.js`, `rbac.test.js`), AI key rotation (`aiKeys.test.js`), the exam
  engine (`exam.test.js`, `engine.test.js`, `grading.test.js`, `examControls.test.js`, `questionTypes.test.js`),
  the question pool (`pool.test.js`), objective extraction and retrieval (`objectives.test.js`,
  `learning.test.js`, `ingest.test.js`), live sessions (`live.test.js`, `engagement.test.js`), Google Classroom
  (`googleClassroomOAuth.test.js`, `…Roster.test.js`, `…Coursework.test.js`, `…Grades.test.js` — 41 tests
  across these 4 files), plans (`plans.test.js`), institutions/groups (`institutions.test.js`), file storage
  (`storage.test.js`), background jobs (`jobs.test.js`), email (`email.test.js`), feedback (`feedback.test.js`),
  production/health (`production.test.js`), translations (`i18n.test.js`), and the SRS requirement checks
  (`srs.test.js`).
- **CI**: GitHub Actions (`.github/workflows/ci.yml`) runs `npm run lint`, `npm run i18n:check`, `npm run build`
  and `npm test` on every push and pull request — no secrets or external services required.

### Translation completeness

`npm run i18n:check` currently passes with **1,435 keys across 143 files**, scanned against all five locales
(the Phase 3 report's "1,353 keys, 136 files" figure is from before the session-security and Google Classroom
work added their own strings).

### Frontend testing

**There is no automated frontend test suite** (no test files under `frontend/`, no `test` script in
`frontend/package.json`). Frontend correctness is instead verified with **Puppeteer browser-check scripts**
against the real built frontend and a demo API with faked AI (`docs/phase3-evidence/`):

| Check | Result |
|---|---|
| Live classroom, including a backend restart mid-session | 14/14 |
| Engagement (polls, exit ticket, team race, podium) in Urdu | 9/9 |
| New question types, papers, proctoring, exam window, extra time, in Urdu | 12/12 |
| Every page × 3 screen widths × 4 languages, with axe-core accessibility scanning | 336 captures: 0 axe serious/critical issues, 0 raw/untranslated keys shown, 0 console errors, RTL correct everywhere; one 4px overflow (at 360px width) was found and fixed |

### Load testing

A Node-based load-test runner (k6-equivalent, since the k6 binary couldn't be downloaded in that environment)
produced, against a **local** demo server with **one** database connection (deliberately pessimistic for the
database, optimistic for CPU):

| Run | Requests | Failures | Completion | Notes |
|---|---|---|---|---|
| 200 students, autosaving | 7,600 | 0 | 200/200 | Timer drift p99 259 ms, peak memory 130 MB |
| 200-participant live session | 2,212 | 0 | 1,000/1,000 answers | Socket push p95 110 ms, p99 128 ms |
| 400 students | 15,200 | 0 | 400/400 | Timer drift p99 401 ms, peak memory 140 MB; latency grows at this level because every query queues behind the single DB connection |

**This has not yet been repeated against the real deployment** (Render's shared CPU + Neon's connection
pooling) — that is an explicit next step in `FINAL_STATUS.md`, still outstanding.

---

## 10. Deployment

### Services used

| Piece | Service | Why |
|---|---|---|
| API | Render Web Service (free tier: 512 MB RAM, sleeps after 15 min idle, blocks SMTP) | Simple, free hosting for a pilot |
| Website | Render Static Site | Free static hosting for the built SPA |
| Database | Neon (PostgreSQL + pgvector) | Free tier, serverless Postgres with pgvector built in |
| File storage | Cloudflare R2 | Free tier, no egress fees (important since files are served repeatedly) |
| Email | Brevo (primary) or Resend | HTTPS APIs — Render's free tier blocks outbound SMTP |
| AI | Google Gemini (+ optional Groq) | Free-tier capacity, rotated across keys |
| Error monitoring | Sentry (optional) | Standard, has a free tier |
| Keep-alive | UptimeRobot (optional) | Pings `/api/health` every 5 minutes so the free API doesn't sleep before class |

Deploying both services is a one-click **Render Blueprint** (`render.yaml`) that reads every required
variable and asks for the ones marked `sync: false` at creation time.

### Environment variables (names only — no values, per this document's own rule)

**API (Render Web Service)**: `NODE_VERSION`, `NODE_ENV`, `TRUST_PROXY`, `PGHOST`, `PGPORT`, `PGDATABASE`,
`PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGPOOL_MAX`, `PGBOSS_PGHOST`/`PGBOSS_PGPORT`/`PGBOSS_PGDATABASE`/
`PGBOSS_PGUSER`/`PGBOSS_PGPASSWORD` (only needed if `PGHOST` goes through a connection pooler), `FRONTEND_URL`,
`JWT_SECRET`, `RECAPTCHA_SECRET_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`,
`EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_FROM_NAME`, `BREVO_API_KEY`, `RESEND_API_KEY`, `EMAIL_USER`,
`EMAIL_PASS`, `GEMINI_API_KEYS`, `GEMINI_CREATION_API_KEY_1`, `GROQ_API_KEY`, `GROQ_API_KEY_2`,
`STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
`R2_BUCKET`, `R2_ENDPOINT`, `STORAGE_SIGNING_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_REDIRECT_URI`, `TOKEN_ENCRYPTION_KEY`, `PUPPETEER_EXECUTABLE_PATH`, `JOBS_IN_API`/`RUN_WORKER_IN_PROCESS`,
`WORKER_CONCURRENCY`, `JOB_POOL_MAX`, `LLM_LOG_RETENTION_DAYS`, `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`,
`EMBEDDING_CACHE_DIR`, `OCR_PROVIDER`, `OCR_GEMINI_FALLBACK`, `POOL_ON_DEMAND_TIMEOUT_MS`,
`POOL_MIN_DISTINCT_SETS`, `POOL_ON_DEMAND_CONCURRENCY`, `LLM_FREE_LIMITS_JSON`, `SENTRY_DSN`,
`SUPERADMIN_NAME`/`SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` (seeding only), `SEED_PASSWORD`/
`SEED_EMAIL_DOMAIN`/`DEMO_PASSWORD`/`DEMO_EMAIL_DOMAIN` (demo data only), `YOUTUBE_LIVE_TEST`/
`YOUTUBE_LIVE_VIDEO` (opt-in test only).

**Static site (Render Static Site)**: `NODE_VERSION`, `VITE_API_URL`, `VITE_FIREBASE_API_KEY`,
`VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`,
`VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_RECAPTCHA_SITE_KEY`, `VITE_SENTRY_DSN`.

**A real, small gap worth noting**: `render.yaml` currently does *not* list the four Google Classroom
variables (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `TOKEN_ENCRYPTION_KEY`) even
though they exist in `backend/.env.example` and the feature is fully built — a deployer who wants Classroom
must add them to the Render service by hand today.

### Backups

`npm run backup --workspace backend` writes a compressed NDJSON snapshot to R2; `npm run restore` replays it
into a freshly migrated, empty database (schema-version checked). The job queue itself is never backed up —
it rebuilds automatically from the application data.

---

## 11. SRS requirement mapping

`TRACEABILITY.md` is the project's authoritative, file-level requirement map, built earlier in the project.
The table below carries its statuses forward, **correcting the entries that this session's own work has since
made out of date** — each correction is called out explicitly.

### Functional requirements

| ID | Requirement | Status | Note |
|---|---|---|---|
| FR-1 | Unique AI questions per student | **Done** (with stated gaps) | YouTube server-side transcripts still blocked (file-upload fallback); uncovered/uneven objective coverage is caught at publish time |
| FR-2 | Adaptive difficulty | **Done** (with a stated gap) | Thresholds (§3.3) are fixed constants, not tuned against real student data; a scoring asymmetry for partial-credit matching questions was found while writing this document (§3.3) |
| FR-3 | Multilingual + RTL | **Partial** | English/Urdu/Arabic/Persian are fully native; Sindhi has a genuine, verified gap — see §12 |
| FR-4 | Print generation | **Done** | DOCX appearance still depends on fonts installed on the opening machine |
| FR-5 | Negative marking | **Done** | Defined for every question type, including matching (only when nothing is right) |
| FR-6 | Learning pathways | **Done** (with a stated gap) | Study-plan quality has only been checked against a faked AI in tests, not systematically against real model output |
| FR-7 | Roles | **Done** (with a stated gap) | No self-service email-change flow |
| FR-8 | Minimal-input creation | **Done** | A prompt alone, with no upload, is enough to create an assessment |
| FR-9 | Security & session | **Done — upgraded this session** | **`TRACEABILITY.md` previously marked this "Partial: no refresh-token or revocation." That is now out of date: rotating refresh tokens with theft/reuse detection were built and tested (`sessionExpiry.test.js`) and are live in `main`.** Light (no-camera) proctoring, exam windows, extra time, and option shuffling are all built and tested |
| FR-10 | Resource library | **Partial** | Dedupe is exact-hash only; search is text-only, not semantic |
| FR-11 | Analytics | **Partial** | No per-question discrimination index |

### Non-functional requirements

| Area | Status | Note |
|---|---|---|
| Performance | **Partial** | Verified to 400 simulated concurrent students locally (§9); not yet repeated against the real Render+Neon deployment |
| Timer accuracy | **Done** | p99 drift 259 ms at 200 students, 401 ms at 400 (server-authoritative timers throughout) |
| Scalability | **Partial** | A separate background-worker mode exists (`RUN_WORKER_IN_PROCESS=false`) for when one process isn't enough, but hasn't been load-tested on its own |
| Security | **Done** | See §7 for the full inventory |
| Availability / resilience | **Done** | All session state (exam attempts and live sessions) survives a server restart, by design (§2.7, §3.5, §3.6) |
| Usability / accessibility | **Done** (with a stated gap) | 336-capture axe-core pass clean except Sindhi (§12); read-aloud depends on the device having a voice for that language |
| Localization | **Partial** | See §12's two concrete Sindhi gaps |
| Maintainability | **Done** | Layered backend (`routes → controllers/services → repositories/models`), CI on every push, 390 tests |
| Privacy | **Done** | Account deletion anonymizes rather than deletes results; Google tokens encrypted at rest; no exam answers or personal data sent to Sentry |

### Beyond the original SRS

Also fully built, going beyond the original requirement list: the entire live-classroom feature set (game
mode, team race, polls, exit tickets, projector view), plans/usage metering, the AI key pool with per-key
usage visibility, R2 storage with backup/restore, a PWA with offline support, low-bandwidth mode, read-aloud,
a dyslexia-friendly font, an onboarding tour, a help center, a landing page with plans and contact, a
Terms/Privacy policy, in-app feedback, a partial Sindhi interface, Sentry error monitoring, per-request IDs in
logs, GitHub Actions CI, a one-click Render deployment Blueprint, and — most recently — the **Google
Classroom integration** described in §2.10 and §3.7, which did not exist when `FINAL_STATUS.md` listed "no
LMS integration" as a competitive gap against Wayground/Socrative.

---

## 12. Known limitations and future work

Compiled from the project's own reports plus concrete, verified findings made while researching this
document (marked **new**):

1. **YouTube transcripts** cannot be fetched server-side — YouTube now refuses this. Instructors paste the
   transcript as a text file instead. Fixing this properly would need a different, officially-supported
   data source.
2. **Sindhi is only partially supported, in two distinct, verified ways**:
   - Roughly 770+ interface strings still fall back to English (the AI translation quota ran out while
     generating them) — a UI-completeness gap, already known.
   - **(New finding)** The `users.language_preference` database column's `CHECK` constraint only allows
     `('en', 'ur', 'ar', 'fa')` (`backend/migrations/1760000000500_i18n.sql`) even though the application's
     own language list (`backend/helper/i18n.js`) includes `'sd'`. In its current state, a user who tries to
     set their saved profile language to Sindhi would pass the application-level check and then fail at the
     database with a constraint violation. This is a small, precise fix (add `'sd'` to the constraint) but is
     a real bug, not just an incomplete translation.
3. **Adaptive difficulty thresholds** (§3.3) are fixed constants chosen by the team, not tuned against real
   student response data.
4. **(New finding)** A **matching question with partial credit** contributes its real partial credit to a
   student's raw score, but contributes exactly zero to the difficulty-adjusted score (treated the same as a
   fully wrong answer) — see §3.3. Worth deciding whether this is intended before relying on adjusted scores
   for matching-heavy exams.
5. **Proctoring has no camera or microphone by design** — it is "light" proctoring, and a technically capable
   student could suppress the client-side event reporting. This is a stated trade-off, not a bug: the product
   deliberately does not do camera-based surveillance.
6. **Load testing** has only been run locally against a single database connection, not against the real
   Render + Neon production setup — repeating it after deployment is still an open task.
7. **No automated frontend test suite** exists; frontend correctness relies on Puppeteer browser-check
   scripts and manual QA, not unit/component tests.
8. **Google Classroom**: a posting always assigns the entire class (no per-student targeting); while a
   Google Cloud project's OAuth consent screen remains in "Testing" mode, Google expires refresh tokens after
   7 days, forcing a reconnect — a Google platform limit; and **(new finding)** `render.yaml` does not yet
   list Classroom's four environment variables, so a deployer must add them manually.
9. **No payment gateway** — plans are assigned by the Super Admin by hand; listed prices are placeholders.
10. **No per-question discrimination index** or other deeper psychometric analytics.
11. **Resource deduplication is exact-hash only**; resource search is text-only, not semantic.
12. **Pool uniqueness** between two students' full question sets is only strictly checked at the final
    question slot (§3.2) — most, but not every, slot combination is guaranteed distinct earlier.
13. **The 512 MB container memory test** was planned (`Dockerfile.memtest`) but not completed in Docker on
    the machine it was tried on (the host disk filled up); memory was instead measured directly on the host
    with the same limits.
14. **A handful of moderate `npm audit` advisories** remain, in transitive dependencies of dev-only tooling
    (`node-pg-migrate`'s glob/minimatch chain, and Firebase Admin's `rimraf`) — not reachable from any
    production code path, and the available fixes would have required downgrading those tools.
15. **Compared with Wayground/Socrative** (§1): no public content library, fewer question types (no
    ordering/drag-and-drop/hotspot/math-input/audio-video/AI-graded open-ended answers), no game-mode
    extras (power-ups, avatars, music themes), no payment checkout, and far less real-world scale — these
    remain honest, acknowledged gaps rather than claims to be fixed imminently.

### Suggested next steps, roughly in order

1. Fix the Sindhi `language_preference` constraint (item 2 above) — a small, concrete, low-risk fix.
2. Decide and fix the matching-question adaptive-scoring asymmetry (item 4).
3. Deploy to Render + Neon and repeat the load test for real (item 6).
4. Add the four Google Classroom variables to `render.yaml` (item 8).
5. Finish Sindhi string translation once AI quota allows, then get a native-speaker review (as already
   planned in `FINAL_STATUS.md`).
6. Consider a frontend component/unit test layer to complement the existing Puppeteer browser checks.
