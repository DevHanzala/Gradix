# Google Classroom integration — progress

Branch: `feature/google-classroom`. Resume here after a context reset: read this file first.

## Status: done. All 7 sections complete; final verification (lint/i18n/build/test, full suite) green;
CLASSROOM_REPORT.md written.

## Architecture decisions

- **New backend module**: `backend/services/integrations/googleClassroom/` — `googleApiClient.js`
  (thin wrapper around `googleapis`, exported as a swappable `googleClassroomAdapter` object so tests
  replace methods directly, same convention as `aiAdapter`/`mailer`/`linkFetcher` in `tests/helpers.js`),
  `tokenCrypto.js` (AES-256-GCM using `TOKEN_ENCRYPTION_KEY`), `oauth.service.js`, `roster.service.js`,
  `coursework.service.js`, `grades.service.js`.
- **Routes**: `backend/routes/googleClassroomRoutes.js` mounted at `/api/integrations/google-classroom`,
  using the `handle(fn)` pattern (see `groupRoutes.js`/`planRoutes.js`), not a separate controller file.
- **Feature flag**: `hasGoogleClassroomConfig()` in `config/env.js`-style helper; a public (no-auth) GET
  `/api/integrations/google-classroom/enabled` lets the frontend hide every Classroom UI element when
  `GOOGLE_CLIENT_ID` is unset. Every other endpoint 503s with `AppError("CLASSROOM_DISABLED", ...)` if
  not configured — never crashes.
- **DB** (new migration `1760000001800_google-classroom.sql`):
  - `google_connections` (user_id UNIQUE, google_email, encrypted refresh/access tokens, expiry,
    granted_scopes TEXT[], status `connected|needs_reconnect`, last_error, timestamps). Never log/return
    token columns.
  - `google_course_links` (group_id UNIQUE FK groups, google_course_id, course_name, section,
    connected_by FK users, last_synced_at).
  - `classroom_coursework_links` (assessment_id FK, course_link_id FK, google_coursework_id, state,
    max_points, due_at, sync_mode `automatic|manual` default manual, grade_type `draft|assigned`
    default `assigned` with adjusted-vs-raw choice stored too — see below).
  - `classroom_grade_sync_log` (coursework_link_id FK, student_id FK, attempt_id FK nullable, status
    `synced|pending|failed|not_in_course`, reason, synced_at) unique on (coursework_link_id, student_id).
  - No schema change to `group_memberships`: "removed" students are just deleted from it (their results
    live in `assessment_attempts`/`enrollments`, not there, so history is unaffected).
- **Group permissions**: classroom-imported groups are created directly (service inserts the row with
  `created_by = instructor.id` and adds the instructor as a member), bypassing `createGroupService`'s
  super-admin-only gate. Gradix-side access to a linked group/posting is the existing exported
  `requireGroup` from `group.service.js` (importing instructor, admins who are members of that group, or
  super admin) — not a new helper; Google-side calls always use the *connecting instructor's* tokens
  (`link.connected_by`), never the acting user's. See the section 2 decision below for why.
- **Grade value**: `(grade_basis === 'raw' ? raw_percentage : adjusted_percentage) / 100 * max_points`,
  clamped to `[0, max_points]`, rounded to 2 decimals (negative marking can make percentage negative —
  Classroom rejects negative grades). Default: adjusted. Chosen per posting (`classroom_coursework_links`).
- **Due date**: `exam_settings.windowEnd` (already stored as a UTC ISO string) converted straight to
  Classroom's `dueDate`/`dueTime` (Classroom interprets these as UTC). No course/assessment has a window
  end → no due date is sent.
- **Jobs** (pg-boss, `backend/jobs/definitions/googleClassroom.js`): only `classroom.sync-grades` is a
  background job (stately, key `coursework-${courseworkLinkId}`) — roster import/sync runs synchronously
  in the request instead (see the section 2 decision below for why). The grade job notifies the instructor
  via `notify()` once it settles (not on every retry attempt).
- **Reconnection**: a per-call wrapper catches `invalid_grant`, marks the connection `needs_reconnect`,
  logs `last_error`, and lets the caller fail gracefully (service throws a typed `AppError` the route
  layer turns into a clear message; it never crashes the request).

## Env vars (added to `.env.example` as this is built)

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (default documented:
`<FRONTEND or API base>/api/integrations/google-classroom/callback` — **not changed from the brief**),
`TOKEN_ENCRYPTION_KEY` (32-byte hex).

## Open issues / questions for the user

- None yet.

## What's built so far (section 1)

- Migration `1760000001800_google-classroom.sql` (all 4 tables for the whole feature, built up front
  since later sections need them; nothing in it is used yet except `google_connections`).
- `backend/helper/googleClassroomConfig.js`, `backend/helper/tokenCrypto.js` (AES-256-GCM).
- `backend/services/integrations/googleClassroom/googleApiClient.js` (the `googleClassroomAdapter`,
  every method the whole feature will need, implemented now even though only OAuth ones are called yet)
  and `oauth.service.js` (`getConnectAuthUrlService`, `handleOAuthCallbackService`,
  `getConnectionStatusService`, `disconnectService`, and `ensureAccessToken` — the refresh-with-retry
  helper sections 2-4 will import).
- `backend/repositories/googleClassroomRepository.js` (connection + course-link queries; coursework/grade
  queries will be added alongside sections 3-4).
- Routes at `/api/integrations/google-classroom`: `GET /enabled` (public), `GET /callback` (public,
  redirects to `${FRONTEND_URL}/profile?classroom=connected|error`), `GET /status`, `GET /connect`
  (instructor only), `POST /disconnect` (instructor only). Rate-limited via the new `classroomLimiter`.
  Wired into `app.js`.
- `tests/helpers.js`: `installFakes()` now also stubs `googleClassroomAdapter` with an in-memory fake
  Google backend (`fakes.classroom.*`), covering every method all 4 sections need, not just OAuth's.
  `tests/googleClassroomOAuth.test.js` (12 tests): enabled/disabled, instructor-only, consent URL
  params + signed state, callback stores an encrypted connection, bad/forged/expired state, missing
  scopes reported, access-token refresh, invalid_grant → needs_reconnect + notification + no crash,
  disconnect revokes + deletes.
- Frontend: `api/classroom.api.js`, `components/GoogleClassroomCard.jsx` (shown in `Profile.jsx` for
  instructors only, hidden entirely when the server reports the feature disabled), i18n keys in
  `profile.classroom.*` (en/ur/ar/fa — sd falls back to English) and `notifications.types.classroom_*`
  (en/ur/ar/fa). `NotificationBell.jsx` routes the reconnect notification to `/profile`.
- `.env.example` and `tests/setup/globalSetup.js` updated with the 4 new env vars.

## What's built so far (section 2)

- `roster.service.js`: `listClassroomCoursesService` (teacher's active courses + live student count
  + already-imported flag), `importCourseService` (creates/updates the linked group + runs a roster
  sync), `syncRosterService` (add/invite/remove/skip, diffed against the current Classroom roster),
  `listMyClassroomLinksService`, `getGroupClassroomLinkService`.
- **Decision**: roster import/sync runs synchronously in the request (not a pg-boss job) — class
  rosters are small and the existing `addMembersService` in `group.service.js` is synchronous too, so
  this matches the codebase's existing pattern; a `notify()` still fires on completion as section 5.2
  asks. Only grade sync (section 4) uses a background job, per the brief.
- **Decision**: the Google API calls for roster/coursework/grades always use the *connecting
  instructor's* stored tokens (`link.connected_by`), never the acting user's — an admin or super admin
  managing the group usually has no Classroom connection of their own. Gradix-side permission is
  separately enforced by `requireGroup` (now exported from `group.service.js`), which already scopes by
  group membership exactly as "importing instructor, admins of that group, or super admin" requires.
  404 (not 403) is returned to outsiders, matching the existing "another institution's group is missing"
  convention. Invited students (no prior Gradix account) are created pre-verified (`createInvitedStudent` in the
  repository) — the teacher's `classroom.profile.emails` grant is treated as Google's own attestation of
  that address, so there is no separate "verify your email" step. A 7-day reset-password token is
  generated and emailed (`sendClassroomInvitationEmail`), and the account has no password until they set
  one; they can also just "Sign in with Google" later, which auto-links by e-mail (existing
  `googleAuthService` behavior for unverified accounts — untouched here, just relied upon).
- Routes added: `GET /courses` + `POST /courses/:googleCourseId/import` (instructor only — these browse
  the *caller's own* Google account), `GET /links` (instructor's own imports), `GET
  /groups/:groupId/link` + `POST /links/:linkId/sync` (instructor/admin/super_admin, fine-grained via
  `requireGroup`).
- Tests: `tests/googleClassroomRoster.test.js` (9 tests) — listing with counts, instructor-only
  enforcement, import creates group + matches/invites students, re-import updates instead of
  duplicating, no-visible-email is skipped not crashed, sync adds/removes while preserving an existing
  enrollment's results, a shared admin can sync (uses the instructor's tokens) while an outsider gets
  404, unknown course id, and a group-name clash is reported as 409 `CLASSROOM_GROUP_NAME_CONFLICT`.
- Frontend: `ImportClassroomModal.jsx` (course picker with live counts + already-imported state),
  `Groups.jsx` gets an instructor-only "Import from Google Classroom" button and, per selected group, a
  `ClassroomLinkStatus` badge + "Sync roster" button (visible to whoever can see that group). New
  `groups.classroom.*` i18n keys (en/ur/ar/fa; sd falls back to English, matching its existing `{}` file).

## What's built so far (section 3)

- `coursework.service.js`: `postToClassroomService` (one or more linked classes at once), which for each
  selected link enrolls the group via the existing `enrollGroupService`, then either creates a new
  CourseWork item or patches the existing one (title/description/maxPoints/due date), storing/updating
  the matching `classroom_coursework_links` row. `listClassroomPostingsService` (for the publish-flow UI)
  and `updateCourseworkSettingsService` (changes sync mode / grade basis / grade mode on an existing
  posting without touching Google).
- **Decision**: `maxPoints` is computed the same way the rest of the codebase already computes an
  assessment's maximum achievable score — `SUM(question_count * positive_marks)` over `question_blocks`
  (the same formula `studentAnalyticsRepository.js`'s `planned_marks` uses) — not a new concept.
- **Decision**: the CourseWork's description is a short fixed string with the Gradix assessment link
  (`/student/assessments/:id/take`), translated via the instructor's own language preference (new
  backend locale key `classroom.courseworkDescription`, en/ur/ar/fa/sd); the actual multilingual exam
  content lives in Gradix, Classroom is just the entry point.
- **Known limitation**: always posts to the whole class (`assigneeMode: ALL_STUDENTS`). Assigning to a
  subset of students would need each Gradix student's Google-side profile id, which roster sync currently
  discards after matching by email; deferred rather than added speculatively.
- `updateCourseworkLink` in the repository was rewritten to only touch the columns actually passed in
  (dynamic `SET`), because a naive "set every column, COALESCE if absent" version would have silently
  wiped `due_at` back to NULL on a settings-only update (caught before it shipped).
- Routes: `GET /assessments/:id/postings`, `POST /assessments/:id/post`, `PUT /postings/:id` — same
  `instructor|admin|super_admin` staff gate as roster routes, with `requireAssessmentAccess` (owner or
  super_admin only, matching the rest of assessment management) plus `requireGroup` on each selected link.
- Tests: `tests/googleClassroomCoursework.test.js` (7 tests) — maxPoints computed correctly + group
  enrolled, due date UTC conversion, re-post patches instead of duplicating, title edits propagate,
  settings default/override/update, non-owner forbidden, empty selection rejected.
- Frontend: `PostToClassroomModal.jsx` (lists already-posted classes with editable sync/grade settings,
  plus not-yet-posted linked classes to post to), wired into `AssessmentDetail.jsx` as a "Post to Google
  Classroom" action button shown once the assessment is published and Classroom is enabled. New
  `detail.classroom.*` i18n keys (en/ur/ar/fa; sd falls back to English).

## What's built so far (section 4)

- `grades.service.js`: `syncGradesJob` (the pg-boss handler — `backend/jobs/definitions/googleClassroom.js`
  registers it as `classroom.sync-grades`, stately, keyed `coursework-${courseworkLinkId}`, `retryLimit: 4`),
  `triggerGradeSyncService` (manual "Sync grades now" / "Retry" — just re-enqueues the same job; re-running
  is idempotent so it naturally heals any previously-failed rows), `getGradeSyncLogService`,
  `queueAutomaticGradeSync(assessmentId)` (enqueues every `sync_mode = 'automatic'` posting of an
  assessment).
- **Decision**: matching a Gradix student to their Classroom submission is done by email, same as roster
  sync — `courses.students.list` gives `{userId, profile.emailAddress}`, `studentSubmissions.list` gives
  submissions keyed by that same `userId`. No new column was needed to store a Google-side student id.
- **Decision**: "not in course" covers both a student who isn't on the Classroom roster at all *and* one
  who is but has no submission object yet for this CourseWork — either way there is nothing to grade, and
  neither is a failure.
- **Decision**: 429s don't get custom backoff code. The handler marks the run and, unless it's already on
  pg-boss's last configured attempt, throws — pg-boss's existing retry/backoff (inherited from
  `DEFAULT_JOB_OPTIONS`: ~15s/30s/60s/120s) retries the whole job. Re-running is idempotent (already-synced
  students are just re-patched with the same value), so this is simpler than per-call retry logic and reuses
  infrastructure every other job already has. The instructor notification only fires once the run settles
  (no retry pending), so a transient 429 never spams the notification bell.
- **Decision**: "assigned" grade mode calls `studentSubmissions.return` right after `patchGrade`, which is
  what actually makes the grade visible to the student in Classroom; "draft" only sets `draftGrade`
  (teacher-only, matching Classroom's own terminology).
- **Hook for automatic sync**: `services/lifecycleNotifications.js`'s `notifyResultsReady` (already the
  single place every attempt-completion path — explicit submit, timeout, proctoring auto-submit — reports
  through) now also calls `queueAutomaticGradeSync(attempt.assessment_id)`, via a dynamic `import()` so the
  core exam-completion path has no static/hard dependency on the optional Classroom module. Wrapped in the
  same try/catch the function already had, so a problem here can never block a student's results.
- Routes: `POST /postings/:id/sync-grades` (queues/re-queues), `GET /postings/:id/grade-log` (per-student
  status + reason) — same `requireAssessmentAccess` + `requireGroup` gate as the rest of this module.
- Tests: `tests/googleClassroomGrades.test.js` (12 tests) — adjusted score scaled to maxPoints (default),
  negative clamped to 0, raw-basis override, assigned mode sets `assignedGrade` and returns the submission
  while draft mode never returns it, a student missing from the Classroom roster is `not_in_course` not a
  failure, an unscored attempt is `pending`, `ProjectPermissionDenied` is a clear non-crashing `failed`,
  a transient 429 self-heals via the job retry, re-syncing after a permanent failure clears it (the "Retry"
  story), a non-owner is forbidden, `sync_mode: automatic` queues on attempt completion while `manual`
  does not, and one true end-to-end run through `/api/taking/...` (real exam flow, not a direct DB insert)
  confirming the `notifyResultsReady` hook actually fires.
- Frontend: `PostToClassroomModal.jsx` gained a "Sync grades now" button and an expandable per-student sync
  log (status badge + reason) on each posting. New `detail.classroom.{syncGradesButton,gradesSyncedToast,
  gradesSyncFailed,viewLog,noLogYet,logStatus.*}` i18n keys (en/ur/ar/fa). The
  `notifications.classroom_grades_synced` message now reports synced/failed counts (en/ur/ar/fa).

## What's built so far (section 5)

- Most of section 5 was already built alongside each feature as it landed (the instructor settings card
  in section 1, "Import from Classroom" + badges in section 2, "Post to Classroom" in section 3, "Sync
  grades now" + per-student log in section 4). What was added now:
  - `NotificationBell.jsx`'s `linkFor` now also routes `classroom_grades_synced` to that assessment's
    results page (`grades.service.js` now includes `assessmentId` in the notification data) and
    `classroom_roster_synced` to the groups list.
  - `ClassroomSyncPanel.jsx` (new): a read-only "Google Classroom sync" card on the assessment results
    page (`AssessmentAnalytics.jsx`) — per posting, a status-count summary (synced/failed/pending/not in
    course) and its own "Sync grades now" button. Renders nothing if the feature is disabled or the
    assessment was never posted. New `analytics.classroom.*` i18n keys (en/ur/ar/fa).
  - Super Admin dashboard: `getPlatformStatsService` now also returns `classroom: { connectedTeachers,
    linkedCourses, gradeSyncSuccessRate }` (counts over `google_connections`/`google_course_links`, success
    rate over `classroom_grade_sync_log`, all-time — not windowed like the LLM stats, since these are small
    counts). `PlatformStats.jsx` shows them as three more `StatCard`s, only once at least one exists (so an
    instance that never used Classroom shows nothing extra). New `platform.classroom*` i18n keys
    (en/ur/ar/fa).

## What's built so far (section 6)

- Already true by construction from earlier sections, re-verified here: only instructors can connect a
  Google account or import/post (`authorizeRoles("instructor")` on `/connect`, `/courses*`,
  `/assessments/:id/post`); admins and super admin get oversight only — they can see and act on a group
  they're a member of (`requireGroup`) using the *connecting instructor's* stored tokens, but cannot
  connect one themselves. No student-facing route exists anywhere in `googleClassroomRoutes.js`. No
  response anywhere serializes `encrypted_refresh_token`/`encrypted_access_token` (checked every
  `describeConnection`-style projection — they `SELECT` or return only `google_email`, `status`,
  `lastError`, `connectedAt`, `missingScopes`). `classroomLimiter` (60 req/15 min per user) already covers
  every authenticated route.
- `Legal.jsx` / `legal.json` (en/ur/ar/fa/sd): new Privacy Policy section explaining what Classroom reads
  and writes, that tokens are encrypted and never shown to anyone (including the instructor), that
  disconnecting removes them immediately, and that a student is only affected if their teacher imports
  their class (learning their name/school email from Google, same as manual enrollment would).

## What's built so far (section 7)

- `googleApiClient.js`'s `listAll` pagination helper is now exported, and `tests/helpers.js`'s fake
  `listCourses`/`listStudents` run every list through it (`fakes.classroom.pageSize`, default one big
  page) instead of returning a flat array directly — so every existing Classroom test already exercises
  the real pagination code path, and a new test in `googleClassroomRoster.test.js` sets `pageSize = 1` to
  prove a 3-student roster split across 3 pages still imports in full with no duplicates.
- `GOOGLE_CLASSROOM.md` (new): a from-scratch setup guide — Google Cloud project, enabling the Classroom
  API, the OAuth consent screen and its six scopes, test users, creating the OAuth client (redirect URI
  must match `GOOGLE_REDIRECT_URI` exactly — unchanged from the brief), the env vars and generating
  `TOKEN_ENCRYPTION_KEY`, the **7-day refresh-token limit while the consent screen is in Testing** (a
  Google limit, not a bug — reconnecting is the fix until the app is verified), what app verification for
  production needs, and a troubleshooting list.
- `USER_MANUAL.md`: new "3.11 Google Classroom" instructor section (connect, import, sync roster, post,
  grade settings, sync grades, disconnect); a line under Admins (syncing a roster without your own
  connection) and Super Admin (the new platform stats).
- `DEMO_SCRIPT.md`: an optional, untimed appendix (it needs a pre-connected real Google account, so it's
  deliberately not in the 10-minute timed table) showing import → post → sync grades.
- Test coverage across 4 Classroom-specific test files (41 tests): OAuth/connection (12), roster
  import/sync incl. pagination (10), coursework posting (7), grade sync (12) — all mocked, no real
  network, plus the pre-existing full suite stays green throughout.

## Section checklist

- [x] 1. Connect a teacher's Google account
- [x] 2. Import classes as groups
- [x] 3. Post assessments to Classroom
- [x] 4. Send grades back
- [x] 5. UI and notifications
- [x] 6. Security and privacy
- [x] 7. Tests and docs
- [x] Final verification: `npm run lint`, `npm run i18n:check`, `npm run build`, `npm test` (full suite:
      374 passed, 1 pre-existing skip, 0 failed) all green. `CLASSROOM_REPORT.md` written.
