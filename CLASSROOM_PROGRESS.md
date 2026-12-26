# Google Classroom integration — progress

Branch: `feature/google-classroom`. Resume here after a context reset: read this file first.

## Status: section 1 done, starting section 2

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
  super-admin-only gate. A new `requireCourseLinkAccess` helper (mirrors `requireGroup` in
  `group.service.js`) allows the importing instructor, admins who share the group, and the super admin.
- **Grade value**: `(gradeType === 'adjusted' ? adjusted_percentage : raw_percentage) / 100 * maxPoints`,
  clamped to `[0, maxPoints]`, rounded to 2 decimals (negative marking can make percentage negative —
  Classroom rejects negative grades). Default: adjusted. Instructor chooses per coursework link.
- **Due date**: `exam_settings.windowEnd` (already stored as a UTC ISO string) converted straight to
  Classroom's `dueDate`/`dueTime` (Classroom interprets these as UTC). No course/assessment has a window
  end → no due date is sent.
- **Jobs** (pg-boss, `backend/jobs/definitions/googleClassroom.js`): `classroom.sync-roster` (stately,
  key `course-${courseLinkId}`), `classroom.sync-grades` (stately, key `coursework-${courseworkLinkId}`).
  Both notify the instructor via `notify()` on completion/failure.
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

## Section checklist

- [x] 1. Connect a teacher's Google account
- [ ] 2. Import classes as groups
- [ ] 3. Post assessments to Classroom
- [ ] 4. Send grades back
- [ ] 5. UI and notifications
- [ ] 6. Security and privacy
- [ ] 7. Tests and docs
- [ ] Final verification
