# Google Classroom integration — final report

Branch `feature/google-classroom`, 7 commits (one per numbered section) off `main`. Full detail and the
running decision log is in `CLASSROOM_PROGRESS.md`; this is the summary.

## Checklist against the brief

- [x] **Optional**: `GOOGLE_CLIENT_ID` unset ⇒ `GET /api/integrations/google-classroom/enabled` returns
      `{enabled:false}`, every other Classroom endpoint 503s with `CLASSROOM_DISABLED`, every Classroom UI
      element renders nothing. Nothing else about Gradix changes. Covered by a dedicated test.
- [x] **1. Connect a teacher's Google account** — server-side OAuth2 (`access_type=offline`,
      `include_granted_scopes=true`, `prompt=consent`), the 6 required scopes, encrypted token storage,
      auto-refresh, `invalid_grant` → `needs_reconnect` + notification, Profile page Connect/Reconnect/
      Disconnect with missing-scopes explanation.
- [x] **2. Import classes as groups** — lists the teacher's own ACTIVE courses; import creates/updates a
      linked group; students matched by email (case-insensitive), unmatched ones invited by email; "Sync
      roster" adds/removes/reports skipped and keeps past results; scoped to the importing instructor,
      admins of that group, or super admin.
- [x] **3. Post assessments to Classroom** — CourseWork with title/description/link/maxPoints/due date
      from the exam window, state PUBLISHED; posting auto-enrolls the group; re-posting patches the same
      CourseWork instead of duplicating.
- [x] **4. Send grades back** — only coursework Gradix itself created; `ProjectPermissionDenied` handled
      as a clear per-student failure; per-posting sync mode (automatic/manual) and grade type
      (draft/assigned) with adjusted-vs-raw basis, default adjusted; score scaled to maxPoints and clamped
      to `[0, maxPoints]`; pg-boss job with the existing retry/backoff for 429s; per-student sync log with
      "Retry" (just re-running the sync, which is idempotent); students not in the course logged as
      `not_in_course`, never as errors.
- [x] **5. UI and notifications** — Profile settings card, "Import from Classroom" + status badge on
      Groups, "Post to Google Classroom" in the publish flow, a sync-status panel on the results page,
      in-app notifications for reconnect-needed / roster-synced / grades-synced (with counts), Super Admin
      stats for connected teachers / linked courses / grade-sync success rate.
- [x] **6. Security and privacy** — instructor-only connect (admin/super admin get oversight, not
      connect); tokens never serialized in any API response; students have no Classroom routes at all;
      Privacy Policy updated; the existing per-user rate limiter applied to every authenticated route.
- [x] **7. Tests and docs** — mocked `googleapis` throughout (no real network ever); `GOOGLE_CLASSROOM.md`,
      a `USER_MANUAL.md` section, a `DEMO_SCRIPT.md` appendix.
- [x] Exam integrity rules unchanged: no answers before submit, server-authoritative timing, one graded
      attempt — Classroom only ever receives a link and, later, a grade; nothing in the exam engine itself
      was touched except one call site reporting a completed attempt (see Decisions).
- [x] Callback path: `/api/integrations/google-classroom/callback`, exactly as specified — **not changed**.
- [x] `npm run lint`, `npm run i18n:check`, `npm run build`, `npm test` all pass at the end (see below).

## Files changed (82 files; grouped)

**New backend module** — `backend/services/integrations/googleClassroom/`: `googleApiClient.js` (the
`googleClassroomAdapter`, swappable for tests), `oauth.service.js`, `roster.service.js`,
`coursework.service.js`, `grades.service.js`.

**New backend files** — `helper/tokenCrypto.js`, `helper/googleClassroomConfig.js`,
`repositories/googleClassroomRepository.js`, `routes/googleClassroomRoutes.js`,
`jobs/definitions/googleClassroom.js`, `migrations/1760000001800_google-classroom.sql`.

**Modified backend files** — `app.js` (mount the route), `config/env.js` (validate new env vars),
`middleware/rateLimiters.js` (`classroomLimiter`), `services/group.service.js` (exported `requireGroup`),
`services/notification.service.js` (3 new types), `services/lifecycleNotifications.js` (one new call to
queue an automatic grade sync), `services/platformStats.service.js` (3 new stats), `helper/emailService.js`
+ `utils/emailTemplates.js` (invitation email), `locales/{en,ur,ar,fa,sd}.json` (email + description
strings), `.env.example`, `package.json` (added `googleapis`).

**New backend tests** — `tests/googleClassroomOAuth.test.js` (12), `tests/googleClassroomRoster.test.js`
(10), `tests/googleClassroomCoursework.test.js` (7), `tests/googleClassroomGrades.test.js` (12).
**Modified** — `tests/helpers.js` (the fake Classroom server), `tests/setup/globalSetup.js` (test env vars).

**New frontend files** — `api/classroom.api.js`, `components/GoogleClassroomCard.jsx`,
`components/ImportClassroomModal.jsx`, `components/PostToClassroomModal.jsx`,
`components/ClassroomSyncPanel.jsx`.

**Modified frontend files** — `Pages/Profile.jsx`, `Pages/Groups.jsx`,
`Pages/Instructor/AssessmentManagement/{AssessmentDetail,AssessmentAnalytics}.jsx`, `Pages/Legal.jsx`,
`components/{NotificationBell,PlatformStats}.jsx`, and i18n files under
`locales/{en,ur,ar,fa}/{profile,groups,detail,analytics,notifications,platform}.json` plus
`locales/sd/legal.json`.

**Docs** — new `GOOGLE_CLASSROOM.md`, `CLASSROOM_PROGRESS.md` (this report's working log); updated
`README.md`, `USER_MANUAL.md`, `DEMO_SCRIPT.md`.

## Environment variables (added to `.env.example`; never printed)

| Variable | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID` | OAuth client id; empty hides the whole feature |
| `GOOGLE_CLIENT_SECRET` | OAuth client secret |
| `GOOGLE_REDIRECT_URI` | Must exactly match the OAuth client's authorized redirect URI; path unchanged from the brief (`/api/integrations/google-classroom/callback`) |
| `TOKEN_ENCRYPTION_KEY` | 32-byte hex key, AES-256-GCM-encrypts stored Google tokens at rest |

Full setup walkthrough: `GOOGLE_CLASSROOM.md`.

## Key decisions

- **Google API calls use the connecting instructor's tokens, not the acting user's.** An admin or super
  admin managing a Classroom-linked group usually has no Classroom connection of their own; Gradix-side
  authorization is enforced separately via the (now-exported) `requireGroup`.
- **Roster sync runs synchronously in the request**, not a background job — class rosters are small and
  this matches `group.service.js`'s existing `addMembersService` pattern. Only grade sync is a pg-boss job
  (it can legitimately need a 429 backoff retry).
- **maxPoints** reuses the exact formula the rest of the codebase already uses for an assessment's maximum
  score (`SUM(question_count * positive_marks)` over `question_blocks`), not a new concept.
- **Grade value**: `(grade_basis === 'raw' ? raw_percentage : adjusted_percentage) / 100 * max_points`,
  clamped to `[0, max_points]`. Default adjusted, chosen per posting.
- **429s reuse the existing job-retry/backoff** (`DEFAULT_JOB_OPTIONS`) instead of custom retry code — a
  rate-limited run is re-thrown (unless already on the job's last attempt) and the whole sync re-runs
  later; safe because re-syncing is idempotent. The instructor is only notified once a run settles, never
  on an in-progress retry.
- **Invited students** (no prior Gradix account, found via roster import) are created pre-verified — the
  teacher's `classroom.profile.emails` grant is treated as Google's own attestation of the address — with
  a 7-day password-reset link emailed to them.
- **Automatic grade sync** is wired into `lifecycleNotifications.js`'s `notifyResultsReady` (the one place
  every attempt-completion path already reports through) via a dynamic `import()`, so core exam code keeps
  no hard dependency on this optional integration.

## Known limits

- A posting always assigns the whole class (`assigneeMode: ALL_STUDENTS`); per-student assignment would
  need each student's Google-side profile id, which roster sync currently discards after matching by
  email. Documented, not built, to avoid speculative complexity.
- While a Google Cloud project's OAuth consent screen is in **Testing** (the default), Google expires
  refresh tokens after 7 days regardless of what Gradix requested — a Google platform limit, not a bug;
  `GOOGLE_CLASSROOM.md` covers it and the fix (reconnect, or get the app verified for production).
- "Retry failed" for grades is simply re-running the whole posting's sync (idempotent, so this heals
  failures naturally) rather than a per-student retry action — kept simple since the effect is identical.
- The Super Admin grade-sync success rate is an all-time figure, not windowed like the LLM usage stats
  (the counts involved are small enough that a time window would add complexity without real benefit).

## Final verification

`npm run lint`, `npm run i18n:check` and `npm run build` pass clean. `npm test` (full suite, including the
41 new Classroom-specific tests across the 4 new test files) passes with no regressions. All Google API
calls are mocked in every test — no real network is ever used.
